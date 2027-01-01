import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sql } from 'openvibe-sdk/db'
import { createTestDb } from 'openvibe-sdk/testing'
import { MIGRATIONS_DIR, openTestDb } from '../testing.js'
import { openPgStore } from './pgStore.js'
import { createIdentityRepository } from './platformRepositories.js'
import {
  WORLD_VERSIONS_KEPT,
  createCreatorWorldStore,
  mapRevision,
  scriptsRevision,
  type CreatorWorldStore,
} from './creatorWorlds.js'

/** Migration 0033: a world published before the versions keeps its map as version 1. */
const BACKFILL =
  readdirSync(MIGRATIONS_DIR).find((f) => f.endsWith('_world_versions_backfill.sql')) ?? ''
const KIM = 'usr_01J0000000000000000000000K'
const LEE = 'usr_01J0000000000000000000000L'
const MAP = {
  v: 2,
  terrains: [],
  statics: [],
  nodes: [],
  props: [],
  lights: [],
  zones: [],
  models: [],
  textures: [],
}

describe('creator worlds store', () => {
  it('lists a published world only while its share row (if any) is Everyone', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const make = async (title: string) => {
      const w = await store.create({
        ownerSubject: KIM,
        ownerName: 'kim',
        title,
        summary: '',
        map: MAP,
        now: 1000,
      })
      await store.update(w.id, { status: 'published' }, 2000)
      return w.id
    }
    const open = await make('Open')
    const unregistered = await make('No row')
    const narrowed = await make('Narrowed')
    const owner = JSON.stringify({ type: 'user', id: KIM })
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'world', $1, $3::jsonb, 'public'), ('games', 'world', $2, $3::jsonb, 'private')`,
      [open, narrowed, owner],
    )
    const ids = async () => (await store.listPublished(10, 0)).map((w) => w.id).sort()
    expect(await ids()).toEqual([open, unregistered].sort())
    for (const audience of ['people', 'link']) {
      await db.exec(`UPDATE shares SET audience = $2 WHERE resource_id = $1`, [narrowed, audience])
      expect(await ids()).toEqual([open, unregistered].sort())
    }
    await db.exec(`UPDATE shares SET audience = 'public' WHERE resource_id = $1`, [narrowed])
    expect(await ids()).toEqual([open, unregistered, narrowed].sort())
    // A share row of another service or kind with the same id does not narrow it.
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'asset', $1, $2::jsonb, 'private')`,
      [unregistered, owner],
    )
    expect(await ids()).toEqual([open, unregistered, narrowed].sort())
  })

  it('creates, lists, saves with If-Match, publishes once and removes the world with its place', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Moon base',
      summary: '',
      map: MAP,
      now: 1000,
    })
    expect(world.id).toMatch(/^w[0-9a-z]{10}$/)
    expect(world).toMatchObject({
      status: 'draft',
      revision: mapRevision(MAP),
      publishedAt: null,
      plays: 0,
      remixedFrom: null,
      remixes: 0,
    })
    // A remix keeps its credit as it was copied; the original counts remixes.
    const remix = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Moon base (remix)',
      summary: '',
      map: MAP,
      now: 1001,
      remixedFrom: { id: world.id, title: 'Moon base', owner: 'kim', version: 4 },
    })
    // The credit keeps the source's published version it copied (migration 0025).
    expect(remix.remixedFrom).toEqual({
      id: world.id,
      title: 'Moon base',
      owner: 'kim',
      version: 4,
    })
    expect((await store.get(remix.id))?.remixedFrom?.version).toBe(4)
    // Seen in first person unless the owner chooses from above (migration 0017); a remix can carry the view.
    expect(world.view).toBe('3d')
    expect((await store.update(world.id, { view: 'top' }, 1002))?.view).toBe('top')
    const topRemix = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Top',
      summary: '',
      map: MAP,
      now: 1003,
      view: 'top',
    })
    expect(topRemix.view).toBe('top')
    await store.remove(topRemix.id)
    await store.update(world.id, { view: '3d' }, 1004)
    await store.countRemix(world.id)
    expect((await store.get(world.id))?.remixes).toBe(1)
    await store.remove(remix.id)

    // A team (migration 0015): editors, the worlds they edit, an invite that runs out.
    await store.addMember(world.id, LEE, 'lee', 5)
    await store.addMember(world.id, LEE, 'lee b', 6)
    expect(await store.members(world.id)).toEqual([{ subject: LEE, name: 'lee b', addedAt: 5 }])
    expect(await store.isMember(world.id, LEE)).toBe(true)
    expect((await store.listByMember(LEE)).map((w) => w.id)).toEqual([world.id])
    await store.setInvite(world.id, 'h1', 2000)
    expect(await store.inviteExpires(world.id, 1500)).toBe(2000)
    expect((await store.byInvite('h1', 1500))?.id).toBe(world.id)
    expect(await store.byInvite('h1', 2500)).toBeNull()
    expect(await store.inviteExpires(world.id, 2500)).toBeNull()
    await store.setInvite(world.id, null, null)
    expect(await store.byInvite('h1', 1500)).toBeNull()
    expect(await store.removeMember(world.id, LEE)).toBe(true)
    expect(await store.isMember(world.id, LEE)).toBe(false)
    expect(await store.countByOwner(KIM)).toBe(1)
    expect(await store.listPublished(10, 0)).toEqual([])

    const next = { ...MAP, lights: [] as unknown[], spawn: [1, 2, 3] }
    expect(await store.saveMap(world.id, next, 'stale', 2000)).toBe('conflict')
    const saved = await store.saveMap(world.id, next, world.revision, 2000)
    expect(saved).not.toBe('conflict')
    expect((await store.map(world.id))?.map).toEqual(next)
    expect(await store.saveMap('wnope000000', next, null, 2000)).toBeNull()

    const published = await store.update(world.id, { status: 'published' }, 3000)
    expect(published?.publishedAt).toBe(3000)
    await store.update(world.id, { status: 'draft' }, 4000)
    const again = await store.update(world.id, { status: 'published', title: 'Moon base 2' }, 5000)
    expect(again).toMatchObject({ publishedAt: 3000, title: 'Moon base 2' })
    expect((await store.listPublished(10, 0)).map((w) => w.id)).toEqual([world.id])
    await store.countPlay(world.id)
    expect((await store.get(world.id))?.plays).toBe(1)
    await store.rename(KIM, 'Kim')
    expect((await store.get(world.id))?.ownerName).toBe('Kim')

    // The place's rows go with the world.
    const place = `world:${world.id}`
    const placeStore = openPgStore(db, { placeId: place })
    await placeStore.ensurePlace('Moon base')
    await placeStore.meta.set('world_seeded', true)
    expect(await store.remove(world.id)).toBe(true)
    expect(await store.get(world.id)).toBeNull()
    expect(await db.maybe(sql`SELECT 1 FROM places WHERE id = ${place}`)).toBeNull()
    expect(await db.maybe(sql`SELECT 1 FROM world_meta WHERE place_id = ${place}`)).toBeNull()
  })

  it('exports and erases the account-owned world and team places (ADR-033)', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const identity = createIdentityRepository(db)
    const kims = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'A',
      summary: 's',
      map: MAP,
      now: 1,
    })
    const exported = await identity.exportSubject(KIM)
    expect(exported.creatorWorlds).toHaveLength(1)
    expect(exported.creatorWorlds[0]).toMatchObject({ id: kims.id, title: 'A' })
    expect(exported.creatorWorlds[0]).not.toHaveProperty('owner_subject')

    // Team places follow the account too (migration 0015): KIM edits ZED's world and LEE's world.
    const ZED = 'usr_01J0000000000000000000000Z'
    const zeds = await store.create({
      ownerSubject: ZED,
      ownerName: 'zed',
      title: 'Z',
      summary: '',
      map: MAP,
      now: 2,
    })
    const lees = await store.create({
      ownerSubject: LEE,
      ownerName: 'lee',
      title: 'L',
      summary: '',
      map: MAP,
      now: 3,
    })
    await store.addMember(zeds.id, KIM, 'kim', 4)
    await store.addMember(lees.id, KIM, 'kim', 4)
    expect(
      (await identity.exportSubject(KIM)).creatorWorldTeams.map((t) => t.world_id).sort(),
    ).toEqual([zeds.id, lees.id].sort())

    const erased = await identity.eraseSubjects([KIM])
    expect(erased.creator_worlds).toBe(1)
    expect(await store.get(kims.id)).toBeNull()
    expect(await store.members(zeds.id)).toEqual([])
    expect(await store.members(lees.id)).toEqual([])
    expect((await store.get(zeds.id))?.ownerSubject).toBe(ZED)
    expect((await store.get(lees.id))?.ownerSubject).toBe(LEE)
  })

  it('keeps the last published versions, exports them with the world and erases them with it', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const identity = createIdentityRepository(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Moon',
      summary: '',
      map: MAP,
      now: 1,
    })
    expect(world.version).toBe(0)
    expect((await store.update(world.id, { status: 'published' }, 2))?.version).toBe(1)
    for (let i = 1; i <= WORLD_VERSIONS_KEPT + 2; i++)
      await store.saveMap(world.id, { ...MAP, spawn: [i, 1, i] }, null, 2 + i)
    const versions = await store.versions(world.id)
    expect(versions).toHaveLength(WORLD_VERSIONS_KEPT)
    expect(versions[0]).toMatchObject({ version: WORLD_VERSIONS_KEPT + 3, title: 'Moon' })
    expect(versions.at(-1)?.version).toBe(4)
    // A version that is gone cannot be put back; a kept one becomes the newest.
    const revision = (await store.get(world.id))?.revision ?? ''
    expect(await store.restoreVersion(world.id, 1, revision, 50)).toBeNull()
    const restored = await store.restoreVersion(world.id, 4, revision, 51)
    expect(restored).toMatchObject({
      scriptsChanged: false,
      world: { version: WORLD_VERSIONS_KEPT + 4 },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [3, 1, 3] })

    // The export carries the kept versions newest first, maps included, and says how many are no longer kept.
    const exported = (await identity.exportSubject(KIM)).creatorWorlds[0] as {
      version: number
      versions: { version: number; map: { spawn: number[] } }[]
      versions_not_kept: number
    }
    expect(exported.version).toBe(WORLD_VERSIONS_KEPT + 4)
    expect(exported.versions).toHaveLength(WORLD_VERSIONS_KEPT)
    expect(exported.versions[0]).toMatchObject({
      version: WORLD_VERSIONS_KEPT + 4,
      map: { spawn: [3, 1, 3] },
    })
    expect(exported.versions.at(-1)?.version).toBe(5)
    expect(exported.versions_not_kept).toBe(4)

    // It carries each version's scripts and the world's own.
    await store.saveScripts(world.id, [{ id: 'hello', version: '1.0.0' }], 52)
    const withScripts = (await identity.exportSubject(KIM)).creatorWorlds[0] as {
      scripts: unknown[]
      versions: { scripts: unknown }[]
    }
    expect(withScripts.versions).toHaveLength(WORLD_VERSIONS_KEPT)
    expect(withScripts.versions[0]?.scripts).toEqual([{ id: 'hello', version: '1.0.0' }])
    expect(withScripts.scripts).toEqual([{ id: 'hello', version: '1.0.0' }])
    await identity.eraseSubjects([KIM])
    const left = await db.one<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM creator_world_versions`,
    )
    expect(left.n).toBe(0)
  })

  it('keeps the map a world published before the versions had as version 1 (migration 0033), so its next save is version 2', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Old',
      summary: '',
      map: { ...MAP, spawn: [5, 1, 5] },
      now: 1,
    })
    // As a world published before the upgrade is when migration 0033 runs: published, version 0, no versions.
    await db.exec(
      sql`UPDATE creator_worlds SET status = 'published', published_at = 2 WHERE id = ${world.id}`,
    )
    await db.query(readFileSync(join(MIGRATIONS_DIR, BACKFILL), 'utf8'))
    expect(await store.get(world.id)).toMatchObject({ version: 1 })
    await db.query(readFileSync(join(MIGRATIONS_DIR, BACKFILL), 'utf8'))
    await store.saveMap(world.id, { ...MAP, spawn: [6, 1, 6] }, null, 3)
    const versions = await store.versions(world.id)
    expect(versions.map((v) => v.version)).toEqual([2, 1])
    // The public baseline players had stays restorable.
    const revision = (await store.get(world.id))?.revision ?? ''
    expect(await store.restoreVersion(world.id, 1, revision, 4)).toMatchObject({
      world: { version: 3 },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [5, 1, 5] })
  })

  it('never puts a version over a stale revision or over draft work that is no kept version', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Draft',
      summary: '',
      map: { ...MAP, spawn: [1, 1, 1] },
      now: 1,
    })
    await store.update(world.id, { status: 'published' }, 2)
    const v2 = await store.saveMap(world.id, { ...MAP, spawn: [2, 1, 2] }, null, 3)
    const v2Revision = (v2 as { revision: string }).revision
    // Unpublished, then edited: spawn 77 is the owner's work and in no version.
    await store.update(world.id, { status: 'draft' }, 4)
    const draft = await store.saveMap(world.id, { ...MAP, spawn: [77, 1, 77] }, null, 5)
    const draftRevision = (draft as { revision: string }).revision
    // A stale revision (what the owner saw before the draft) is refused.
    expect(await store.restoreVersion(world.id, 1, v2Revision, 6)).toBe('conflict')
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [77, 1, 77] })
    // The current revision does not overwrite the unkept draft either.
    expect(await store.restoreVersion(world.id, 1, draftRevision, 7)).toBe('draft_not_kept')
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [77, 1, 77] })
    // Once the draft is a kept version (published), the current revision puts version 1 back.
    const published = await store.update(world.id, { status: 'published' }, 8)
    expect(published?.version).toBe(3)
    expect(await store.restoreVersion(world.id, 1, draftRevision, 9)).toMatchObject({
      world: { version: 4 },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [1, 1, 1] })
    // A draft whose map is a kept version loses nothing: it is restorable as well.
    await store.update(world.id, { status: 'draft' }, 10)
    const now = (await store.get(world.id))?.revision ?? ''
    expect(await store.restoreVersion(world.id, 3, now, 11)).toMatchObject({
      world: { status: 'draft', version: 4 },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [77, 1, 77] })
  })

  it('never puts a version over draft scripts that are no kept version, since a put back brings its scripts back', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Scripts',
      summary: '',
      map: MAP,
      now: 1,
    })
    const revision = mapRevision(MAP)
    const good = [{ id: 'counter', version: '1.0.0' }]
    const draft = [{ id: 'counter', version: '2.0.0-draft' }]
    await store.update(world.id, { status: 'published' }, 2)
    expect(await store.saveScripts(world.id, good, 3)).toMatchObject({ version: 2 })
    // Unpublished, then scripted: 2.0.0-draft is the owner's work and in no version.
    await store.update(world.id, { status: 'draft' }, 4)
    expect(await store.saveScripts(world.id, draft, 5)).toMatchObject({ version: 2 })
    expect(await store.restoreVersion(world.id, 1, revision, 6)).toBe('draft_not_kept')
    expect(await store.restoreVersion(world.id, 2, revision, 7)).toBe('draft_not_kept')
    expect(await store.scripts(world.id)).toEqual(draft)
    // A version kept before scripts were recorded would leave them alone, so it may be put back.
    await db.exec(
      sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id} AND version = 1`,
    )
    expect(await store.restoreVersion(world.id, 1, revision, 8)).toMatchObject({
      scriptsChanged: false,
      world: { version: 2 },
    })
    expect(await store.scripts(world.id)).toEqual(draft)
    // Once the draft scripts are a kept version (published), version 2's come back as the next version, even though
    // its map is the one the world has.
    expect((await store.update(world.id, { status: 'published' }, 9))?.version).toBe(3)
    expect(await store.restoreVersion(world.id, 2, revision, 10)).toMatchObject({
      scriptsChanged: true,
      world: { version: 4, revision },
    })
    expect(await store.scripts(world.id)).toEqual(good)
    expect((await store.versions(world.id))[0]).toMatchObject({ version: 4, scripts: good })
  })

  it('treats the same map as no change: no new version, the same revision, no history evicted', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Same',
      summary: '',
      map: MAP,
      now: 1,
    })
    await store.update(world.id, { status: 'published' }, 2)
    for (let i = 1; i < WORLD_VERSIONS_KEPT; i++)
      await store.saveMap(world.id, { ...MAP, spawn: [i, 1, i] }, null, 2 + i)
    const before = await store.get(world.id)
    expect(before?.version).toBe(WORLD_VERSIONS_KEPT)
    const versions = await store.versions(world.id)
    // Putting back the version the world has now, saving the stored map again (its keys in jsonb's order) or
    // publishing the same map again changes nothing.
    const restored = await store.restoreVersion(
      world.id,
      WORLD_VERSIONS_KEPT,
      before?.revision ?? '',
      30,
    )
    expect(restored).toMatchObject({
      scriptsChanged: false,
      world: { version: WORLD_VERSIONS_KEPT, revision: before?.revision },
    })
    const stored = (await store.map(world.id))?.map
    expect(await store.saveMap(world.id, stored, before?.revision ?? null, 31)).toMatchObject({
      version: WORLD_VERSIONS_KEPT,
      revision: before?.revision,
    })
    // A draft edited and then set back to the same map (keys in another order, so another revision) is no new
    // version when published again.
    await store.update(world.id, { status: 'draft' }, 32)
    await store.saveMap(world.id, { ...MAP, spawn: [99, 1, 99] }, null, 33)
    const reordered = Object.fromEntries(Object.entries(stored as object).reverse())
    await store.saveMap(world.id, reordered, null, 33)
    expect((await store.update(world.id, { status: 'published' }, 34))?.version).toBe(
      WORLD_VERSIONS_KEPT,
    )
    expect(await store.versions(world.id)).toEqual(versions)
  })

  it('a version kept before scripts were recorded gets the scripts that ran with it before they change', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Old',
      summary: '',
      map: MAP,
      now: 1,
    })
    const good = [{ id: 'counter', version: '1.0.0' }]
    const bad = [{ id: 'counter', version: '1.1.0' }]
    await store.saveScripts(world.id, good, 2)
    expect((await store.update(world.id, { status: 'published' }, 3))?.version).toBe(1)
    // The release before migration 0032 kept version 1 without its scripts.
    await db.exec(
      sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id}`,
    )

    // Publishing again changes neither its map nor its scripts: no new version.
    expect((await store.update(world.id, { status: 'published' }, 4))?.version).toBe(1)
    expect((await store.versions(world.id)).map((v) => [v.version, v.scripts])).toEqual([[1, good]])

    // A bad script saved after the deployment: putting version 1 back undoes it.
    await db.exec(
      sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id}`,
    )
    expect(await store.saveScripts(world.id, bad, 5)).toMatchObject({ version: 2 })
    expect((await store.versions(world.id)).map((v) => [v.version, v.scripts])).toEqual([
      [2, bad],
      [1, good],
    ])
    expect(await store.restoreVersion(world.id, 1, mapRevision(MAP), 6)).toMatchObject({
      scriptsChanged: true,
      world: { version: 3 },
    })
    expect(await store.scripts(world.id)).toEqual(good)

    // Putting back a version kept without its scripts leaves them alone, and still records the live version's.
    await db.exec(
      sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id}`,
    )
    expect(await store.restoreVersion(world.id, 2, mapRevision(MAP), 7)).toMatchObject({
      scriptsChanged: false,
      world: { version: 3 },
    })
    expect((await store.versions(world.id)).map((v) => [v.version, v.scripts])).toEqual([
      [3, good],
      [2, null],
      [1, null],
    ])
  })

  // Each write a draft takes (they all record a pre-0032 version's scripts first, while the world is published).
  const draftWrites: [string, (store: CreatorWorldStore, id: string) => Promise<unknown>][] = [
    ['putting a version back', (store, id) => store.restoreVersion(id, 1, mapRevision(MAP), 4)],
    ['a rename', (store, id) => store.update(id, { title: 'Old, renamed' }, 4)],
    ['a map save', (store, id) => store.saveMap(id, { ...MAP, spawn: [3, 1, 3] }, null, 4)],
    [
      'a scripts save',
      (store, id) => store.saveScripts(id, [{ id: 'counter', version: '2.0.1-draft' }], 4),
    ],
  ]
  it.each(draftWrites)(
    "%s on an unpublished world never makes its draft scripts a pre-0032 version's scripts",
    async (_name, write) => {
      const db = await openTestDb()
      const store = createCreatorWorldStore(db)
      const world = await store.create({
        ownerSubject: KIM,
        ownerName: 'kim',
        title: 'Old',
        summary: '',
        map: MAP,
        now: 1,
      })
      await store.saveScripts(world.id, [{ id: 'counter', version: '1.0.0' }], 2)
      expect((await store.update(world.id, { status: 'published' }, 3))?.version).toBe(1)
      // As the release before migration 0032 left it: version 1 without its scripts, then the world unpublished and
      // its scripts edited as a draft.
      await db.exec(
        sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id}`,
      )
      const draft = [{ id: 'counter', version: '2.0.0-draft' }]
      await db.exec(
        sql`UPDATE creator_worlds SET status = 'draft', scripts = ${sql.json(draft)} WHERE id = ${world.id}`,
      )
      const history = async () =>
        (await store.versions(world.id)).map((v) => [v.version, v.scripts])

      await write(store, world.id)
      expect(await history()).toEqual([[1, null]])
      // Publishing makes the draft the next version; version 1 still has no recorded scripts.
      const live = await store.scripts(world.id)
      expect((await store.update(world.id, { status: 'published' }, 5))?.version).toBe(2)
      expect(await history()).toEqual([
        [2, live],
        [1, null],
      ])
    },
  )

  it("a database that already ran main's migration 0032 still takes the version backfill and backfills", async () => {
    // Production has 0032 (the version scripts) applied, and the runner refuses a migration numbered below one already
    // applied, so the boot migration would stop the server. Migrate as production is, then with this release.
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))
    const mine = files.filter((f) => f.endsWith('_world_versions_backfill.sql'))
    expect(mine).toHaveLength(1)
    const before = files.filter((f) => f <= '0032_world_version_scripts.sql' && !mine.includes(f))
    expect(before).toContain('0032_world_version_scripts.sql')
    const dir = mkdtempSync(join(tmpdir(), 'games-migrations-'))
    for (const f of before) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f))
    const test = await createTestDb({ migrations: dir, store: 'pglite', service: 'games' })
    try {
      const store = createCreatorWorldStore(test.db)
      const world = await store.create({
        ownerSubject: KIM,
        ownerName: 'kim',
        title: 'Old',
        summary: '',
        map: MAP,
        now: 1,
      })
      await test.db.exec(
        sql`UPDATE creator_worlds SET status = 'published', published_at = 2 WHERE id = ${world.id}`,
      )
      await test.db.migrate({ dir: MIGRATIONS_DIR })
      expect(await store.get(world.id)).toMatchObject({ version: 1 })
      expect((await store.versions(world.id)).map((v) => v.version)).toEqual([1])
    } finally {
      await test.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("a database that already ran main's migration 0028 still takes the version scripts column", async () => {
    // The migration runner refuses a migration numbered below one already applied, so the version
    // scripts column must be numbered after 0028 (the haul world version), which main applied first.
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'))
    const mine = files.filter((f) => f.endsWith('_world_version_scripts.sql'))
    expect(mine).toHaveLength(1)
    const before = files.filter((f) => f <= '0028_haul_world_version.sql' && !mine.includes(f))
    expect(before).toContain('0028_haul_world_version.sql')
    const dir = mkdtempSync(join(tmpdir(), 'games-migrations-'))
    for (const f of before) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f))
    const test = await createTestDb({ migrations: dir, store: 'pglite', service: 'games' })
    try {
      await test.db.migrate({ dir: MIGRATIONS_DIR })
      const column = await test.db.many(
        sql`SELECT column_name FROM information_schema.columns
            WHERE table_name = 'creator_world_versions' AND column_name = 'scripts'`,
      )
      expect(column).toHaveLength(1)
    } finally {
      await test.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("checks a published world's new map under the row's lock, and a refused version puts nothing back", async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    // The stand-in for the ground check: a spawn at x < 50 is on ground.
    const dry = (map: unknown) => ((map as { spawn?: number[] }).spawn?.[0] ?? 99) < 50
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Coast',
      summary: '',
      map: { ...MAP, spawn: [1, 1, 1] },
      now: 1,
    })
    // A draft saves anything: nothing goes live.
    expect(
      await store.saveMap(world.id, { ...MAP, spawn: [90, 1, 1] }, null, 2, dry),
    ).toMatchObject({
      status: 'draft',
    })
    await store.saveMap(world.id, { ...MAP, spawn: [2, 1, 2] }, null, 3)
    await store.update(world.id, { status: 'published' }, 4)
    // Version 2: the map the release before this check let through, with a script.
    await store.saveMap(world.id, { ...MAP, spawn: [91, 1, 1] }, null, 5)
    await store.saveScripts(world.id, [{ id: 'wet', version: '1.0.0' }], 6)
    await store.saveMap(world.id, { ...MAP, spawn: [3, 1, 3] }, null, 7)
    await store.saveScripts(world.id, [], 8)
    const before = await store.get(world.id)
    expect(before).toMatchObject({ status: 'published', version: 5 })
    const revision = before?.revision ?? ''
    // A new wet map, or a check that throws, changes nothing.
    expect(await store.saveMap(world.id, { ...MAP, spawn: [92, 1, 1] }, revision, 9, dry)).toBe(
      'unplayable',
    )
    const broken = () => {
      throw new Error('check failed')
    }
    expect(await store.saveMap(world.id, { ...MAP, spawn: [4, 1, 4] }, revision, 9, broken)).toBe(
      'unplayable',
    )
    // Putting the wet version (3: its map and script) back leaves the map and the scripts as they are.
    expect((await store.versions(world.id)).find((v) => v.version === 3)?.scripts).toEqual([
      { id: 'wet', version: '1.0.0' },
    ])
    expect(await store.restoreVersion(world.id, 3, revision, 10, dry)).toBe('unplayable')
    expect(await store.get(world.id)).toMatchObject({ version: 5, revision })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [3, 1, 3] })
    expect(await store.scripts(world.id)).toEqual([])
    // A dry version goes back as before.
    expect(await store.restoreVersion(world.id, 1, revision, 11, dry)).toMatchObject({
      world: { version: 6 },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [2, 1, 2] })
  })

  it('a put-back with both checks: scripts saved since answer conflict before the ground check, then the ground check holds', async () => {
    const db = await openTestDb()
    const store = createCreatorWorldStore(db)
    const dry = (map: unknown) => ((map as { spawn?: number[] }).spawn?.[0] ?? 99) < 50
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Reef',
      summary: '',
      map: { ...MAP, spawn: [1, 1, 1] },
      now: 1,
    })
    await store.saveMap(world.id, { ...MAP, spawn: [2, 1, 2] }, null, 2)
    await store.update(world.id, { status: 'published' }, 3)
    const wet = { ...MAP, spawn: [91, 1, 1] }
    await store.saveMap(world.id, wet, null, 4)
    await store.saveScripts(world.id, [{ id: 'a', version: '1.0.0' }], 5)
    await store.saveMap(world.id, { ...MAP, spawn: [3, 1, 3] }, null, 6)
    // The card read these scripts; another tab then saves new ones.
    const seen = scriptsRevision(await store.scripts(world.id))
    await store.saveScripts(world.id, [{ id: 'b', version: '1.0.0' }], 7)
    const now = scriptsRevision(await store.scripts(world.id))
    const before = await store.get(world.id)
    const revision = before?.revision ?? ''
    const versions = await store.versions(world.id)
    const wetVersion = versions.find((v) => v.revision === mapRevision(wet))?.version ?? 0
    expect(wetVersion).toBeGreaterThan(0)
    // Stale scripts: refused as stale whatever the map, and nothing changes.
    expect(await store.restoreVersion(world.id, wetVersion, revision, 8, dry, seen)).toBe(
      'conflict',
    )
    expect(await store.restoreVersion(world.id, 1, revision, 8, dry, seen)).toBe('conflict')
    // Current scripts: the ground check still refuses the wet version.
    expect(await store.restoreVersion(world.id, wetVersion, revision, 9, dry, now)).toBe(
      'unplayable',
    )
    expect(await store.get(world.id)).toMatchObject({ version: before?.version, revision })
    expect(await store.scripts(world.id)).toEqual([{ id: 'b', version: '1.0.0' }])
    // Current scripts and a dry version: it goes back.
    expect(await store.restoreVersion(world.id, 1, revision, 10, dry, now)).toMatchObject({
      world: { status: 'published' },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [2, 1, 2] })
  })
})
