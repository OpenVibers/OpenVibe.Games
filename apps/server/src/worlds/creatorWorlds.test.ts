import {
  createContent,
  creatorScriptsOf,
  creatorWorldPack,
  emptyMapV2,
  SCRAPLANDIA_PACK,
  type ContentRegistry,
} from '@openvibe/content'
import {
  InstanceRegistry,
  createCreatorWorldStore,
  openPgStore,
  scriptFingerprint,
  type CreatorWorld,
  type InstanceLease,
} from '@openvibe/persistence'
import { openTestDb } from '@openvibe/persistence/testing'
import { createRapierWorld, loadRapier } from '@openvibe/physics/rapier'
import { PROTOCOL_VERSION, defaultAppearance, type ServerMessage } from '@openvibe/protocol'
import { createConsoleLogger } from '@openvibe/shared'
import { sql } from 'openvibe-sdk/db'
import { expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { GameServer, type GameConnection } from '../game/gameServer.js'
import { GameWorld } from '../game/gameWorld.js'
import { InstanceHub } from '../game/instanceHub.js'
import { PlaceRouter } from '../game/placeRouter.js'
import { ServerMetrics } from '../observability/metrics.js'
import { createWorldHubStarter, worldScriptsFactory } from './startWorldHub.js'
import { CreatorWorldHost, mayJoin } from './worldHost.js'

const log = createConsoleLogger({ app: 'creator-worlds-test' }, 'error')
const KIM = 'usr_01J0000000000000000000000K'
const LEE = 'usr_01J0000000000000000000000L'

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('timed out')
}

it('decides who joins a world that is not published', () => {
  const world = { ownerSubject: KIM, status: 'draft' } as CreatorWorld
  const as = (identity: NonNullable<GameConnection['identity']>): GameConnection => ({
    identity,
    send: () => {},
    close: () => {},
  })
  const kim = as({ subject: KIM, rank: null, authIat: null })
  const lee = as({ subject: LEE, rank: null, authIat: null })
  const admin = as({ subject: LEE, rank: 'admin', authIat: null })
  const guest = as({ guestKeyHash: 'a'.repeat(64) })
  expect([kim, lee, admin, guest].map((c) => mayJoin(world, c))).toEqual([true, false, true, false])
  // On the world's team, a draft is lee's to try too (migration 0015); a hidden one is still not.
  expect(mayJoin(world, lee, true)).toBe(true)
  const hidden = { ...world, status: 'hidden' } as CreatorWorld
  expect([kim, admin].map((c) => mayJoin(hidden, c))).toEqual([false, true])
  expect(mayJoin(hidden, lee, true)).toBe(false)
  const published = { ...world, status: 'published' } as CreatorWorld
  expect(mayJoin(published, guest)).toBe(true)
})

it('lets only those a draft admits join a published world its owner narrowed to Only me or Specific people', async () => {
  const as = (identity: NonNullable<GameConnection['identity']>): GameConnection => ({
    identity,
    send: () => {},
    close: () => {},
  })
  const kim = as({ subject: KIM, rank: null, authIat: null })
  const lee = as({ subject: LEE, rank: null, authIat: null })
  const admin = as({ subject: LEE, rank: 'admin', authIat: null })
  const guest = as({ guestKeyHash: 'a'.repeat(64) })
  const published = { id: 'wonlyme0001', ownerSubject: KIM, status: 'published' } as CreatorWorld
  expect([kim, lee, admin, guest].map((c) => mayJoin(published, c, false, true))).toEqual([
    true,
    false,
    true,
    false,
  ])
  expect(mayJoin(published, lee, true, true)).toBe(true)
  // A moderator passes the routes' staff read gate (worldRoutes.ts isStaff), so joins what it reads: a narrowed world,
  // a draft and a hidden one, as an admin does.
  const moderator = as({ subject: LEE, rank: 'moderator', authIat: null })
  expect(mayJoin(published, moderator, false, true)).toBe(true)
  expect(mayJoin({ ...published, status: 'draft' }, moderator)).toBe(true)
  expect(mayJoin({ ...published, status: 'hidden' }, moderator)).toBe(true)

  // The host reads the stored audience on each join; a refused join never reads the map.
  let audience: 'public' | 'link' | 'people' | 'private' | 'down' = 'private'
  const mapReads: string[] = []
  const host = new CreatorWorldHost({
    store: {
      get: async () => published,
      isMember: async () => false,
      map: async (id: string) => {
        mapReads.push(id)
        return null
      },
    } as never,
    start: async () => null,
    log,
    maxRunning: 4,
    idleMs: 60_000,
    canViewShared: async (_id, subject) => subject === LEE && audience === 'people',
    audienceOf: async () => {
      if (audience === 'down') throw new Error('database down')
      return audience
    },
  })
  const join = async (c: GameConnection) => {
    mapReads.length = 0
    await host.open('world:wonlyme0001', c)
    return mapReads.length > 0
  }
  expect(await join(guest)).toBe(false)
  expect(await join(lee)).toBe(false)
  expect(await join(kim)).toBe(true)
  expect(await join(moderator)).toBe(true)
  audience = 'people'
  expect(await join(guest)).toBe(false)
  expect(await join(lee)).toBe(true)
  audience = 'down'
  expect(await join(guest)).toBe(false)
  audience = 'link'
  expect(await join(guest)).toBe(true)
})

it('starts a published creator world on the first join, sandboxes characters, refuses beyond the cap, stops when idle', async () => {
  const db = await openTestDb()
  const rapier = await loadRapier()
  const config = loadConfig({ GAMES_PLACE_ID: 'scraplandia' })
  // The built-in default place the router always hosts.
  const registry = new InstanceRegistry(db, 'scraplandia')
  await openPgStore(db, { placeId: 'scraplandia' }).ensurePlace()
  const claimed = await registry.claim(0, 4, 'holder', Date.now(), 30_000)
  if (!claimed) throw new Error('claim failed')
  let lease: InstanceLease = claimed
  const store = openPgStore(db, {
    placeId: 'scraplandia',
    instanceSlot: 0,
    leaseGuard: () => registry.assertHeld(lease, Date.now()),
  })
  const physics = createRapierWorld(rapier)
  const world = new GameWorld(
    createContent([], SCRAPLANDIA_PACK),
    physics,
    log,
    config.interestCell,
  )
  await world.seedOrRestore(store)
  const game = new GameServer(
    { ...config, placeId: 'scraplandia' },
    world,
    store,
    new ServerMetrics(),
    log,
  )
  await game.load()
  lease = (await registry.renew(lease, Date.now(), 30_000, 'running')) ?? lease
  const hub = new InstanceHub(
    registry,
    { lease, game, world, dispose: () => physics.dispose() },
    1,
    4,
    async () => {
      throw new Error('unexpected room creation')
    },
    log,
  )

  const worlds = createCreatorWorldStore(db)
  const contents = new Map<string, ContentRegistry>()
  const contentFor = (id: string): ContentRegistry => {
    const built = contents.get(id) ?? createContent([], creatorWorldPack(id))
    contents.set(id, built)
    return built
  }
  const map = { ...emptyMapV2(), spawn: [3, 1, 3] as [number, number, number] }
  const open = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Open',
    summary: '',
    map,
    now: 1,
  })
  await worlds.update(open.id, { status: 'published' }, 2)
  const draft = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Draft',
    summary: '',
    map,
    now: 3,
  })
  const second = await worlds.create({
    ownerSubject: LEE,
    ownerName: 'lee',
    title: 'Second',
    summary: '',
    map,
    now: 4,
  })
  await worlds.update(second.id, { status: 'published' }, 5)

  let now = 1_000_000
  const host = new CreatorWorldHost({
    store: worlds,
    start: createWorldHubStarter({
      db,
      rapier,
      config,
      metrics: new ServerMetrics(),
      log,
      contentFor,
    }),
    log,
    maxRunning: 1,
    idleMs: 60_000,
    now: () => now,
  })
  const router = new PlaceRouter(new Map([['scraplandia', hub]]), 'scraplandia', host)
  const join = (place: string, key: string, digest: string) => {
    const inbox: ServerMessage[] = []
    const closes: string[] = []
    const conn: GameConnection = {
      identity: { guestKeyHash: key.repeat(64) },
      send: (raw) => inbox.push(JSON.parse(raw) as ServerMessage),
      close: (_code, reason) => {
        closes.push(reason)
        router.onDisconnect(conn)
      },
    }
    router.onMessage(conn, {
      t: 'hello',
      v: PROTOCOL_VERSION,
      place,
      contentDigest: digest,
      slot: 0,
      name: key,
      appearance: defaultAppearance(),
    })
    return { conn, inbox, closes }
  }
  try {
    const guest = join(`world:${open.id}`, 'a', contentFor(open.id).digest)
    await until(() => guest.inbox.some((m) => m.t === 'welcome') || guest.closes.length > 0)
    expect(guest.closes).toEqual([])
    // A one-room place sends no room fields; the welcome carries the world's own def set.
    expect(guest.inbox.find((m) => m.t === 'welcome')).toMatchObject({
      contentDigest: contentFor(open.id).digest,
    })
    expect([...host.online()]).toEqual([[open.id, 1]])
    expect(router.activeRooms.map((r) => r.world.content.world.id)).toContain(`creator_${open.id}`)
    expect((await worlds.get(open.id))?.plays).toBe(1)

    // A draft is its owner's: a guest is refused. The cap of one running world refuses the second world.
    const refused = join(`world:${draft.id}`, 'b', contentFor(draft.id).digest)
    const busy = join(`world:${second.id}`, 'c', contentFor(second.id).digest)
    await until(() => refused.closes.length > 0 && busy.closes.length > 0)
    expect(refused.closes).toEqual(['world_unavailable'])
    expect(busy.closes).toEqual(['world_unavailable'])

    // Leaving saves nothing about the character; the world stops once it has been empty long enough.
    guest.conn.close(1000, 'bye')
    await Promise.all(router.activeRooms.map((room) => room.game.drain(5000)))
    expect(await db.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM characters`)).toEqual({
      n: 0,
    })
    await router.serialize(() => host.sweep())
    expect(host.online().size).toBe(1)
    now += 61_000
    await router.serialize(() => host.sweep())
    expect(host.online().size).toBe(0)
    const instance = await db.one<{ state: string }>(
      sql`SELECT state FROM game_instances WHERE place_id = ${`world:${open.id}`}`,
    )
    expect(instance.state).toBe('stopped')

    // With the slot free the second world starts; unpublishing it closes it.
    const lee = join(`world:${second.id}`, 'd', contentFor(second.id).digest)
    await until(() => lee.inbox.some((m) => m.t === 'welcome'))
    const unpublished = await worlds.update(second.id, { status: 'draft' }, 6)
    await router.serialize(() => host.changed(unpublished, second.id))
    expect(host.online().size).toBe(0)
  } finally {
    await router.shutdown()
  }
})

it("runs a world's own scripts in its room, each with only what it asked for (GAMES_CREATOR_SCRIPTS)", async () => {
  const db = await openTestDb()
  const rapier = await loadRapier()
  const config = loadConfig({ GAMES_PLACE_ID: 'scraplandia', GAMES_CREATOR_SCRIPTS: '1' })
  expect(config.creatorScripts).toBe(true)
  const worlds = createCreatorWorldStore(db)
  const world = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Scripted',
    summary: '',
    map: emptyMapV2(),
    now: 1,
  })
  await worlds.update(world.id, { status: 'published' }, 2)
  // Two scripts as a creator saves them: one greets the player (asked for players.read and player.message), one tries
  // to message without asking (the host gives it no game.message, so its hook fails and nothing reaches the player).
  await worlds.saveScripts(
    world.id,
    [
      {
        format: 'games-quickjs@1',
        id: 'greet',
        version: '1.0.0',
        entry: 'greet.js',
        hooks: ['onPlayerJoin'],
        capabilities: ['players.read', 'player.message'],
        source: `function onPlayerJoin(e) { game.message(e.player.id, 'hi ' + e.player.name + ', welcome to my world') }`,
      },
      {
        format: 'games-quickjs@1',
        id: 'sneaky',
        version: '1.0.0',
        entry: 'sneaky.js',
        hooks: ['onPlayerJoin'],
        source: `function onPlayerJoin(e) { game.message(e.player.id, 'not allowed') }`,
      },
    ],
    3,
  )
  const { scripts, issues } = creatorScriptsOf(await worlds.scripts(world.id))
  expect(issues).toEqual([])
  const content = createContent([{ mods: scripts }], creatorWorldPack(world.id))
  const start = createWorldHubStarter({
    db,
    rapier,
    config,
    metrics: new ServerMetrics(),
    log,
    contentFor: async () => content,
    scriptsFor: worldScriptsFactory(log),
  })
  const hub = await start(world as CreatorWorld, `world:${world.id}`)
  if (!hub) throw new Error('the world did not start')
  const inbox: ServerMessage[] = []
  const conn: GameConnection = {
    identity: { guestKeyHash: 'e'.repeat(64) },
    send: (raw) => inbox.push(JSON.parse(raw) as ServerMessage),
    close: () => undefined,
  }
  try {
    hub.onMessage(conn, {
      t: 'hello',
      v: PROTOCOL_VERSION,
      place: `world:${world.id}`,
      contentDigest: content.digest,
      slot: 0,
      name: 'ana',
      appearance: defaultAppearance(),
    })
    await until(() => inbox.some((m) => m.t === 'announce'))
    const said = inbox.filter((m) => m.t === 'announce').map((m) => (m as { text: string }).text)
    expect(said).toContain('hi ana, welcome to my world')
    expect(said).not.toContain('not allowed')
  } finally {
    hub.onDisconnect(conn)
    await hub.shutdown()
  }
}, 30_000)

it("ties a world's scripts to its versions: a script over its tick budget is put back with the version before it", async () => {
  const db = await openTestDb()
  const worlds = createCreatorWorldStore(db)
  const world = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Budget',
    summary: '',
    map: emptyMapV2(),
    now: 1,
  })
  expect((await worlds.update(world.id, { status: 'published' }, 2))?.version).toBe(1)
  const script = (version: string, onTick: string) => ({
    format: 'games-quickjs@1',
    id: 'counter',
    version,
    entry: 'counter.js',
    hooks: ['onTick'],
    source: `let n = 0; function onTick() { ${onTick} }`,
  })
  // Saving a published world's scripts is a version of its own: 2 counts, 3 never returns from its tick.
  expect(await worlds.saveScripts(world.id, [script('1.0.0', 'n++')], 3)).toMatchObject({
    version: 2,
  })
  expect(await worlds.saveScripts(world.id, [script('1.1.0', 'for (;;) n++')], 4)).toMatchObject({
    version: 3,
  })
  expect((await worlds.versions(world.id)).map((v) => [v.version, v.scripts])).toEqual([
    [3, [{ id: 'counter', version: '1.1.0' }]],
    [2, [{ id: 'counter', version: '1.0.0' }]],
    [1, []],
  ])

  const placeId = `world:${world.id}`
  const roomStore = openPgStore(db, { placeId })
  await roomStore.ensurePlace(world.title)
  const runStored = async () => {
    const { scripts, issues } = creatorScriptsOf(await worlds.scripts(world.id))
    expect(issues).toEqual([])
    const content = createContent([{ mods: scripts }], creatorWorldPack(world.id))
    const host = await worldScriptsFactory(log)(content, placeId, 0, roomStore)
    if (!host) throw new Error('no script host')
    await host.start()
    for (let tick = 1; tick <= 3; tick++) host.tick(tick, 1 / 30)
    const status = host.status()
    host.dispose()
    return status.map((s) => ({ id: s.id, version: s.version, state: s.state, reason: s.reason }))
  }
  // Version 3's tick spends its whole budget: the host turns the script off for this room.
  expect(await runStored()).toEqual([
    { id: 'counter', version: '1.1.0', state: 'disabled', reason: 'cpu' },
  ])

  // The owner puts version 2 back: its script comes back with its map, as the newest version.
  // The owner restores what they saw: the map revision is required (If-Match on the route).
  const seen = async () => (await worlds.get(world.id))?.revision ?? ''
  const restored = await worlds.restoreVersion(world.id, 2, await seen(), 5)
  expect(restored).toMatchObject({ scriptsChanged: true, world: { version: 4 } })
  expect((await worlds.versions(world.id))[0]?.scripts).toEqual([
    { id: 'counter', version: '1.0.0' },
  ])
  expect(await runStored()).toEqual([
    { id: 'counter', version: '1.0.0', state: 'running', reason: null },
  ])
  // Putting the same version back again changes nothing and keeps no new version.
  expect(await worlds.restoreVersion(world.id, 4, await seen(), 6)).toMatchObject({
    scriptsChanged: false,
    world: { version: 4 },
  })

  // A version kept before scripts were recorded leaves the world's scripts as they are.
  await db.exec(
    sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id} AND version = 1`,
  )
  expect((await worlds.versions(world.id)).at(-1)?.scripts).toBeNull()
  expect(await worlds.restoreVersion(world.id, 1, await seen(), 7)).toMatchObject({
    scriptsChanged: false,
  })
  expect(creatorScriptsOf(await worlds.scripts(world.id)).scripts.map((s) => s.version)).toEqual([
    '1.0.0',
  ])
}, 30_000)

it('keeps a script the sandbox turned off for its owner, with the version before it, while the world still has it', async () => {
  const db = await openTestDb()
  const worlds = createCreatorWorldStore(db)
  const world = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Stops',
    summary: '',
    map: emptyMapV2(),
    now: 1,
  })
  await worlds.update(world.id, { status: 'published' }, 2)
  const script = (onTick: string) => ({
    format: 'games-quickjs@1',
    id: 'counter',
    version: '1.0.0',
    entry: 'counter.js',
    hooks: ['onTick'],
    source: `let n = 0; function onTick() { ${onTick} }`,
  })
  // Version 2 counts; version 3 keeps the same script version but never returns from its tick.
  await worlds.saveScripts(world.id, [script('n++')], 3)
  await worlds.saveScripts(world.id, [script('for (;;) n++')], 4)
  const placeId = `world:${world.id}`
  const roomStore = openPgStore(db, { placeId })
  await roomStore.ensurePlace(world.title)
  // A room started on the scripts stored now, as main.ts starts one: the host keeps its stops in the world's store.
  const startRoom = async () => {
    const { scripts } = creatorScriptsOf(await worlds.scripts(world.id))
    const content = createContent([{ mods: scripts }], creatorWorldPack(world.id))
    const host = await worldScriptsFactory(log, worlds)(content, placeId, 0, roomStore)
    if (!host) throw new Error('no script host')
    await host.start()
    return host
  }
  const stops = () => worlds.scriptStops([world.id])
  const room = await startRoom()
  for (let tick = 1; tick <= 3; tick++) room.tick(tick, 1 / 30)
  expect(room.status().map((s) => s.reason)).toEqual(['cpu'])
  // The tick never waits on the write: it lands a moment later.
  for (let i = 0; i < 100 && !(await stops()).length; i++)
    await new Promise((r) => setTimeout(r, 10))
  expect(await stops()).toEqual([
    {
      worldId: world.id,
      scriptId: 'counter',
      scriptVersion: '1.0.0',
      reason: 'cpu',
      stoppedAt: expect.any(Number),
      restoreVersion: 2,
      scriptsRevision: expect.any(String),
    },
  ])

  // The owner puts version 2 back: the script that was turned off is gone, so the stop is no longer shown.
  const seen = (await worlds.get(world.id))?.revision ?? ''
  expect(await worlds.restoreVersion(world.id, 2, seen, 5)).toMatchObject({ scriptsChanged: true })
  expect(await stops()).toEqual([])
  // The old room still ticks until it stops and turns its script off again late: that stop is about code the world no
  // longer has, and still shows nothing.
  room.dispose()
  await worlds.recordScriptStop(
    world.id,
    {
      scriptId: 'counter',
      scriptVersion: '1.0.0',
      fingerprint: scriptFingerprint(script('for (;;) n++')),
      reason: 'cpu',
    },
    6,
  )
  expect(await stops()).toEqual([])
  // The same bad code saved again is that script again: its stop shows, with version 4 (the good one) to put back.
  await worlds.saveScripts(world.id, [script('for (;;) n++')], 7)
  expect((await stops()).map((s) => [s.scriptId, s.restoreVersion])).toEqual([['counter', 4]])

  // A draft never published keeps no version: the stop shows without one to put back.
  const draft = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Draft',
    summary: '',
    map: emptyMapV2(),
    now: 8,
  })
  await worlds.saveScripts(draft.id, [script('for (;;) n++')], 9)
  await worlds.recordScriptStop(
    draft.id,
    {
      scriptId: 'counter',
      scriptVersion: '1.0.0',
      fingerprint: scriptFingerprint(script('for (;;) n++')),
      reason: 'cpu',
    },
    10,
  )
  expect((await worlds.scriptStops([draft.id])).map((s) => s.restoreVersion)).toEqual([null])
  // A world removed meanwhile keeps no stop, and recording one for it is not an error.
  await worlds.remove(draft.id)
  await worlds.recordScriptStop(
    draft.id,
    { scriptId: 'x', scriptVersion: '1.0.0', fingerprint: 'f', reason: 'cpu' },
    11,
  )
  expect(await worlds.scriptStops([draft.id])).toEqual([])
}, 30_000)

it('keeps the stop of the script a world has now: a late one for old code never replaces it, a hook taken out is a fix', async () => {
  const db = await openTestDb()
  const worlds = createCreatorWorldStore(db)
  const world = await worlds.create({
    ownerSubject: KIM,
    ownerName: 'kim',
    title: 'Late',
    summary: '',
    map: emptyMapV2(),
    now: 1,
  })
  const script = (source: string, hooks = ['onTick', 'onPlayerJoin']) => ({
    format: 'games-quickjs@1',
    id: 'counter',
    version: '1.0.0',
    entry: 'counter.js',
    hooks,
    source,
  })
  const stop = (of: ReturnType<typeof script>, at: number) =>
    worlds.recordScriptStop(
      world.id,
      { scriptId: 'counter', scriptVersion: '1.0.0', fingerprint: scriptFingerprint(of), reason: 'cpu' },
      at,
    )
  const stoppedAt = async () => (await worlds.scriptStops([world.id])).map((s) => s.stoppedAt)
  const old = script('function onTick() { for (;;) {} } function onPlayerJoin() {}')
  const now = script('function onTick() { for (;;) { 1 } } function onPlayerJoin() {}')
  // The old code was saved over and the new code ran and was turned off; then the old room's write arrives late (a slow
  // database). It is about code the world no longer has and never replaces the stop of the code it has.
  await worlds.saveScripts(world.id, [now], 2)
  await stop(now, 20)
  await stop(old, 10)
  expect(await stoppedAt()).toEqual([20])
  // Taking out the hook that ran too long (the same source) is a fix: the stop is about another script.
  await worlds.saveScripts(world.id, [script(now.source, ['onPlayerJoin'])], 3)
  expect(await stoppedAt()).toEqual([])
  // The same hooks in another order are the same script.
  await worlds.saveScripts(world.id, [script(now.source, ['onPlayerJoin', 'onTick'])], 4)
  expect(await stoppedAt()).toEqual([20])
}, 30_000)
