import { WORLD_VERSIONS_KEPT, createCreatorWorldStore } from '@openvibe/persistence'
import { openTestStore } from '@openvibe/persistence/testing'
import { createConsoleLogger } from '@openvibe/shared'
import { createRequire } from 'node:module'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createAccountData, creatorWorldsFile, type AccountEvent } from './accountData.js'
import { PgSurfRecords, ghostOfRun } from './surfRuns.js'

/**
 * Account export and deletion in Games (roadmap WS-B task 7, ADR-033):
 *   - the export part holds the subject's characters without the sign-in token;
 *   - a deletion closes the sessions first, then erases the characters of the subject and its merged-in aliases;
 *   - Games confirms with counts; a failed confirmation is retried without erasing again; a redelivery sends nothing
 *     twice; foreign or malformed events are ignored.
 */
const req = createRequire(import.meta.url)
const { validate } = req('openvibe-contracts') as {
  validate(id: string, v: unknown): { valid: boolean; errors?: unknown }
}
const log = createConsoleLogger({ app: 'test' }, 'error')
const DANA = 'usr_01J8Z3Q4R5S6T7V8W9X0Y1Z2A3'
const OLD = 'usr_01J8Z3Q4R5S6T7V8W9X0Y1Z2B4'
const OTTO = 'usr_01J8Z3Q4R5S6T7V8W9X0Y1Z2C5'
const char = (id: string, token: string) => ({
  id,
  token,
  name: `char-${id}`,
  pos: [0, 1, 0] as [number, number, number],
  yaw: 0,
  inventory: { size: 24, hotbar: 6, slots: [] },
  skills: { mining: 3 },
  friends: [],
  appearance: null,
  charSlot: 0,
  armor: null,
  reputation: {},
  unlocks: [],
  activeJob: null,
  stats: null,
  updatedAt: 1,
})
const ev = (type: string, payload: Record<string, unknown>, source = 'network'): AccountEvent => ({
  event_id: 'evt_01J8Z3Q4R5S6T7V8W9X0Y1Z2D6',
  event_type: type,
  source,
  payload,
})

describe('account export and deletion (ADR-033)', () => {
  it('exports, then closes sessions, erases and confirms once', async () => {
    const store = await openTestStore()
    await store.players.upsertMany([char('d0', DANA), char('d1', OLD), char('o0', OTTO)])
    const sent: {
      path: string
      body: {
        files?: { name: string; content: unknown }[]
        erased?: Record<string, number>
        retained?: Record<string, number>
      }
    }[] = []
    let failNext = false
    const closed: string[][] = []
    const data = createAccountData({
      db: store.db,
      identity: store.identity,
      send: async (path, body) => {
        if (failNext) {
          failNext = false
          return { ok: false, status: 503 }
        }
        sent.push({ path, body: body as (typeof sent)[number]['body'] })
        return { ok: true, status: 200 }
      },
      closeSessions: async (subjects) => {
        closed.push(subjects)
      },
      log,
    })
    const exp = ev('network.account.export_requested', {
      export_id: 'exp_01J8Z3Q4R5S6T7V8W9X0Y1Z2E7',
      subject: DANA,
    })
    expect(await data.apply({ ...exp, source: 'live' })).toBe('ignored:source')
    expect(
      await data.apply(
        ev('network.account.export_requested', { export_id: 'nope', subject: DANA }),
      ),
    ).toBe('ignored:payload')
    expect(await data.apply(exp)).toBe('exported')
    const part = sent[0]!.body
    expect(
      validate('network.account-export-part@1', { subject: DANA, files: part.files }).valid,
    ).toBe(true)
    const chars = part.files![0]!.content as Record<string, unknown>[]
    expect(chars.map((c) => c.id)).toEqual(['d0'])
    expect(chars[0]).not.toHaveProperty('token')
    expect(await data.apply(exp)).toBe('unchanged')
    expect(sent.length).toBe(1)

    const del = ev('network.account.deleted', {
      deletion_id: 'del_01J8Z3Q4R5S6T7V8W9X0Y1Z2F8',
      subject: DANA,
      aliases: [OLD],
    })
    failNext = true
    await expect(data.apply(del)).rejects.toThrow(/confirmation refused: 503/)
    expect(closed).toEqual([[DANA, OLD]])
    const dana = await store.players.listByToken(DANA)
    const old = await store.players.listByToken(OLD)
    expect(dana.length + old.length).toBe(0)
    expect((await store.players.listByToken(OTTO)).map((p) => p.id)).toEqual(['o0'])
    expect(await data.apply(del)).toBe('confirmed')
    expect(closed.length).toBe(1)
    const conf = sent[1]!
    expect(conf.path).toBe(
      '/internal/account-deletions/del_01J8Z3Q4R5S6T7V8W9X0Y1Z2F8/confirmations',
    )
    expect(validate('network.account-deletion-confirmation@1', conf.body).valid).toBe(true)
    expect(conf.body.erased).toEqual({
      characters: 2,
      identity_rows: 0,
      surf_runs: 0,
      casual_saves: 0,
      creator_worlds: 0,
      creator_assets: 0,
    })
    expect(conf.body.retained).toEqual({ structures_unowned: 0 })
    expect(await data.apply(del)).toBe('unchanged')
    expect(sent.length).toBe(2)
    await store.close()
  })

  it('exports the creator worlds with their kept versions and says what is not kept', async () => {
    const store = await openTestStore()
    const worlds = createCreatorWorldStore(store.db)
    const map = { v: 2, terrains: [], statics: [], nodes: [], props: [], lights: [], zones: [] }
    const world = await worlds.create({
      ownerSubject: DANA,
      ownerName: 'dana',
      title: 'Moon',
      summary: '',
      map,
      now: 1,
    })
    await worlds.update(world.id, { status: 'published' }, 2)
    for (let i = 1; i <= WORLD_VERSIONS_KEPT + 1; i++)
      await worlds.saveMap(world.id, { ...map, spawn: [i, 1, i] }, null, 2 + i)
    const sent: { subject: string; files: { name: string; content: unknown }[] }[] = []
    const data = createAccountData({
      db: store.db,
      identity: store.identity,
      send: async (_path, body) => {
        sent.push(body as (typeof sent)[number])
        return { ok: true, status: 200 }
      },
      closeSessions: async () => undefined,
      log,
    })
    expect(
      await data.apply(
        ev('network.account.export_requested', {
          export_id: 'exp_01J8Z3Q4R5S6T7V8W9X0Y1Z2G9',
          subject: DANA,
        }),
      ),
    ).toBe('exported')
    const part = sent[0]!
    expect(validate('network.account-export-part@1', part).valid).toBe(true)
    const file = part.files.find((f) => f.name === 'creator-worlds.json')
    const [exported] = file?.content as {
      id: string
      map: { spawn: number[] }
      versions: { version: number; map: { spawn: number[] } }[]
      versions_not_kept: number
    }[]
    expect(exported?.id).toBe(world.id)
    expect(exported?.map.spawn).toEqual([WORLD_VERSIONS_KEPT + 1, 1, WORLD_VERSIONS_KEPT + 1])
    expect(exported?.versions).toHaveLength(WORLD_VERSIONS_KEPT)
    expect(exported?.versions[0]).toMatchObject({
      version: WORLD_VERSIONS_KEPT + 2,
      map: { spawn: [WORLD_VERSIONS_KEPT + 1, 1, WORLD_VERSIONS_KEPT + 1] },
    })
    // Versions 1 and 2 are no longer kept: the part says the file is incomplete and why.
    expect(exported?.versions_not_kept).toBe(2)
    expect(part).toMatchObject({ truncated: ['creator-worlds.json'] })
    expect((part as { note?: string }).note).toMatch(/last 10 published versions; 2 earlier/)
    await store.close()
  })

  it('keeps the creator worlds file within the part budget, newest maps first, and marks what it left out', () => {
    const big = (n: number) => ({ spawn: [n, 1, n], pad: 'x'.repeat(1000) })
    const worlds = [
      {
        id: 'w1',
        map: big(9),
        versions: [
          { version: 2, map: big(2) },
          { version: 1, map: big(1) },
        ],
        versions_not_kept: 0,
      },
      { id: 'w2', map: big(8), versions: [{ version: 1, map: big(3) }], versions_not_kept: 0 },
    ]
    const all = creatorWorldsFile(worlds, 1_000_000)
    expect(all).toMatchObject({ truncated: false, leftOut: 0, notKept: 0 })
    expect(JSON.stringify(all.content)).toBe(JSON.stringify(worlds))
    // Room for the rows, both current maps and the newest version of each world.
    const rowsOnly = creatorWorldsFile(
      worlds.map((w) => ({
        ...w,
        map: null,
        versions: w.versions.map((v) => ({ ...v, map: null })),
      })),
      1_000_000,
    )
    const budget = JSON.stringify(rowsOnly.content).length + 4 * 1100
    const cut = creatorWorldsFile(worlds, budget)
    expect(cut).toMatchObject({ truncated: true, leftOut: 1 })
    expect(JSON.stringify(cut.content).length).toBeLessThanOrEqual(budget)
    const [w1, w2] = cut.content as {
      map: unknown
      versions: { map: unknown; map_left_out?: boolean }[]
    }[]
    expect([w1?.map, w2?.map]).toEqual([big(9), big(8)])
    expect(w1?.versions.map((v) => v.map)).toEqual([big(2), null])
    expect(w1?.versions[1]?.map_left_out).toBe(true)
    expect(w2?.versions[0]?.map).toEqual(big(3))
  })
})

describe('surf runs and the account (ADR-033)', () => {
  const MAP = 'surf_lagoon'
  const surfRun = (accountKey: string, playerName: string, timeMs: number, createdAt: number) => ({
    id: `run-${playerName}-${createdAt}`,
    mapId: MAP,
    accountKey,
    playerName,
    timeMs,
    splits: [timeMs],
    track: Array.from({ length: 4 }, (_, i) => ({ tick: 100 + i, x: i, y: 1, z: 0, yaw: 0 })),
    tickRate: 30,
    startedTick: 100,
    finishedTick: 103,
    startFrac: 0,
    finishFrac: 0,
    fails: 0,
    createdAt,
    runtime: 'openvibe-browser',
    mapDigest: null,
  })

  it("puts the person's surf runs in their export and takes them, and their world record, off the boards with the account", async () => {
    const store = await openTestStore()
    const surf = new PgSurfRecords(store.db)
    await surf.record(surfRun(DANA, 'Dana', 11_000, 1))
    await surf.record(surfRun(DANA, 'Dana', 12_000, 2))
    await surf.record(surfRun(OLD, 'Dana old', 13_000, 3))
    await surf.record(surfRun(OTTO, 'Otto', 15_000, 4))
    const sent: { path: string; body: Record<string, unknown> }[] = []
    const data = createAccountData({
      db: store.db,
      identity: store.identity,
      send: async (path, body) => {
        sent.push({ path, body: body as Record<string, unknown> })
        return { ok: true, status: 200 }
      },
      closeSessions: async () => undefined,
      log,
    })

    expect(
      await data.apply(
        ev('network.account.export_requested', {
          export_id: 'exp_01J8Z3Q4R5S6T7V8W9X0Y1Z2H0',
          subject: DANA,
        }),
      ),
    ).toBe('exported')
    expect(validate('network.account-export-part@1', sent[0]!.body).valid).toBe(true)
    const files = sent[0]!.body.files as { name: string; content: unknown }[]
    const runs = files.find((f) => f.name === 'surf-runs.json')?.content as Record<
      string,
      unknown
    >[]
    // Only this person's runs, oldest first, with their ghost and without the account key.
    expect(runs.map((r) => [r.player_name, r.time_ms, r.is_pb])).toEqual([
      ['Dana', 11_000, true],
      ['Dana', 12_000, false],
    ])
    expect(runs[0]).toMatchObject({ map_id: MAP, runtime: 'openvibe-browser', splits: [11_000] })
    expect(runs[0]).not.toHaveProperty('account_key')
    const ghost = ghostOfRun({
      track: gunzipSync(Buffer.from(String(runs[0]!.track_gzip_base64), 'base64')),
    })
    expect(ghost.samples).toHaveLength(4)

    expect(
      await data.apply(
        ev('network.account.deleted', {
          deletion_id: 'del_01J8Z3Q4R5S6T7V8W9X0Y1Z2J1',
          subject: DANA,
          aliases: [OLD],
        }),
      ),
    ).toBe('erased')
    expect((sent[1]!.body.erased as Record<string, number>).surf_runs).toBe(3)
    // The board and the world record are Otto's now; his run stays as it was.
    expect((await surf.topRuns(MAP)).map((r) => r.name)).toEqual(['Otto'])
    expect((await surf.maps()).find((m) => m.id === MAP)).toMatchObject({
      records: 1,
      wrMs: 15_000,
      wrHolder: 'Otto',
    })
    expect(await surf.pbMs(MAP, OTTO)).toBe(15_000)
    expect(await surf.pbMs(MAP, DANA)).toBeNull()
    expect(await surf.ghostBytes(MAP, 'pb', DANA)).toBeNull()
    await store.close()
  })
})
