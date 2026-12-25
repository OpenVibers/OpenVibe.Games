import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sql } from 'openvibe-sdk/db'
import { createTestDb } from 'openvibe-sdk/testing'
import { MIGRATIONS_DIR, openTestDb } from '../testing.js'
import { openPgStore } from './pgStore.js'
import { createIdentityRepository } from './platformRepositories.js'
import { WORLD_VERSIONS_KEPT, createCreatorWorldStore, mapRevision } from './creatorWorlds.js'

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
    expect(await store.restoreVersion(world.id, 1, 50)).toBeNull()
    const restored = await store.restoreVersion(world.id, 4, 51)
    expect(restored).toMatchObject({
      scriptsChanged: false,
      world: { version: WORLD_VERSIONS_KEPT + 4 },
    })
    expect((await store.map(world.id))?.map).toMatchObject({ spawn: [3, 1, 3] })

    // The export carries each version's scripts and the world's own.
    await store.saveScripts(world.id, [{ id: 'hello', version: '1.0.0' }], 52)
    const exported = (await identity.exportSubject(KIM)).creatorWorlds[0] as {
      scripts: unknown[]
      versions: { scripts: unknown }[]
    }
    expect(exported.versions).toHaveLength(WORLD_VERSIONS_KEPT)
    expect(exported.versions.at(-1)?.scripts).toEqual([{ id: 'hello', version: '1.0.0' }])
    expect(exported.scripts).toEqual([{ id: 'hello', version: '1.0.0' }])
    await identity.eraseSubjects([KIM])
    const left = await db.one<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM creator_world_versions`,
    )
    expect(left.n).toBe(0)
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
    // The release before migration 0030 kept version 1 without its scripts.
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
    expect((await store.saveScripts(world.id, bad, 5))?.version).toBe(2)
    expect((await store.versions(world.id)).map((v) => [v.version, v.scripts])).toEqual([
      [2, bad],
      [1, good],
    ])
    expect(await store.restoreVersion(world.id, 1, 6)).toMatchObject({
      scriptsChanged: true,
      world: { version: 3 },
    })
    expect(await store.scripts(world.id)).toEqual(good)

    // Putting back a version kept without its scripts leaves them alone, and still records the live version's.
    await db.exec(
      sql`UPDATE creator_world_versions SET scripts = NULL WHERE world_id = ${world.id}`,
    )
    expect(await store.restoreVersion(world.id, 2, 7)).toMatchObject({
      scriptsChanged: false,
      world: { version: 3 },
    })
    expect((await store.versions(world.id)).map((v) => [v.version, v.scripts])).toEqual([
      [3, good],
      [2, null],
      [1, null],
    ])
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
})
