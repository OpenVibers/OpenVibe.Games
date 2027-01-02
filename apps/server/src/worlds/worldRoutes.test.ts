import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { emptyMapV2, starterCreatorMap, type MapFileV2 } from '@openvibe/content'
import {
  createCreatorWorldStore,
  scriptFingerprint,
  scriptsRevision,
  type CreatorWorld,
} from '@openvibe/persistence'
import { openTestDb } from '@openvibe/persistence/testing'
import { createConsoleLogger } from '@openvibe/shared'
import { createRequire } from 'node:module'
import type { EventInput } from 'openvibe-sdk/events'
import { afterEach, describe, expect, it } from 'vitest'
import { createGamesActorLimits } from '../net/actorLimits.js'
import type { NetworkUser } from '../net/networkAuth.js'
import { cleanText, createWorldRoutes, parseIfMatch } from './worldRoutes.js'
import { createWorldSharing } from './sharing.js'
import { createWorldAudiences } from './views.js'

const { validate } = createRequire(import.meta.url)('openvibe-contracts') as {
  validate(id: string, v: unknown): { valid: boolean; errors?: unknown }
}

const KIM = 'usr_01J0000000000000000000000K'
const LEE = 'usr_01J0000000000000000000000L'
const STAFF = 'usr_01J0000000000000000000000S'
const USERS: Record<string, NetworkUser> = {
  kim: { id: '1', name: 'kim', rank: null, subjectId: KIM },
  lee: { id: '2', name: 'lee', rank: null, subjectId: LEE },
  staff: { id: '3', name: 'mod', rank: 'admin', subjectId: STAFF },
  guest: { id: '4', name: 'guest', rank: null, subjectId: null },
}

let server: Server | null = null
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
})

type TestDb = Awaited<ReturnType<typeof openTestDb>>
type TestStore = ReturnType<typeof createCreatorWorldStore>

/**
 * `sharing`: a fake, or one built on the test's own database and store (worlds/sharing.ts). The stored audiences are
 * read from that database as main.ts does (worlds/views.ts), with or without sharing.
 */
async function setup(perPerson = 2, sharingOf?: unknown, storeOf?: (s: TestStore) => TestStore) {
  const db = await openTestDb()
  const store = storeOf ? storeOf(createCreatorWorldStore(db)) : createCreatorWorldStore(db)
  const sharing: unknown =
    typeof sharingOf === 'function' ? (sharingOf as (d: TestDb, s: TestStore) => unknown)(db, store) : sharingOf
  const calls = {
    applied: [] as string[],
    changed: [] as (string | null)[],
    removed: [] as string[],
    events: [] as EventInput[],
    scripts: [] as string[],
    indexNow: [] as string[][],
    rejectFirstPublish: false,
  }
  const handler = createWorldRoutes({
    store,
    host: {
      online: () => new Map(),
      applyMap: (id) => calls.applied.push(id),
      changed: async (world: CreatorWorld | null, id: string) => {
        calls.changed.push(world ? `${id}:${world.status}` : null)
      },
      scriptsChanged: async (id) => {
        calls.scripts.push(id)
      },
      remove: async (id, within) => {
        calls.removed.push(id)
        await db.tx(async (t) => {
          await store.remove(id)
          await within?.(t)
        })
      },
    },
    resolveUser: async (token) => USERS[token] ?? null,
    limits: createGamesActorLimits({ env: {} }),
    address: () => '127.0.0.1',
    log: createConsoleLogger({ app: 'world-routes-test' }, 'error'),
    perPerson,
    ...(sharing ? { sharing: sharing as never } : {}),
    audiences: createWorldAudiences(db),
    indexNow: {
      siteUrl: 'https://openvibe.games',
      client: {
        enabled: true,
        pingSoon: (urls: string[]) => {
          expect(db.inTransaction()).toBe(false)
          calls.indexNow.push(urls)
          return urls.length
        },
      },
    },
    events: {
      db,
      sink: {
        enabled: true,
        enqueue: async (_t, event) => {
          expect(db.inTransaction()).toBe(true)
          if (calls.rejectFirstPublish && event.event_type === 'games.world.published')
            throw new Error('fixture rejects the publication transaction')
          calls.events.push(event)
        },
      },
      siteUrl: 'https://openvibe.games',
    },
  })
  server = createServer((req, res) => {
    if (!handler(req, res)) {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (
    method: string,
    path: string,
    as?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const resp = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(as ? { authorization: `Bearer ${as}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const text = await resp.text()
    return {
      status: resp.status,
      etag: resp.headers.get('etag'),
      body: (text ? JSON.parse(text) : null) as Record<string, unknown> & {
        worlds?: Record<string, unknown>[]
        issues?: string[]
      },
    }
  }
  return { call, calls, store, db }
}

/** The views ref of world `id` in a list, or 'not listed' when the list leaves it out. */
const listed = (worlds: Record<string, unknown>[] | undefined, id: string): unknown => {
  const found = worlds?.find((w) => w.id === id)
  return found ? found.views_ref : 'not listed'
}

describe('/api/worlds', () => {
  it('nominates only a committed public world and real public metadata changes', async () => {
    const { call, calls, store } = await setup()
    const made = await call('POST', '/api/worlds', 'kim', { title: 'Moon Walk' })
    expect(made.status).toBe(201)
    const id = String(made.body.id)
    const path = `/api/worlds/${id}`
    const worldUrl = `https://openvibe.games/worlds/${id}`
    const sitemap = 'https://openvibe.games/sitemap.xml'
    expect((await call('PATCH', path, 'kim', { summary: 'A draft' })).status).toBe(200)
    expect((await call('PATCH', path, 'lee', { status: 'published' })).status).toBe(404)
    expect(calls.indexNow).toEqual([])

    calls.rejectFirstPublish = true
    expect((await call('PATCH', path, 'kim', { status: 'published' })).status).toBe(500)
    expect((await store.get(id))?.status).toBe('draft')
    expect(calls.indexNow).toEqual([])

    calls.rejectFirstPublish = false
    expect((await call('PATCH', path, 'kim', { status: 'published' })).status).toBe(200)
    expect(calls.indexNow).toEqual([[worldUrl, sitemap]])
    expect((await call('PATCH', path, 'kim', { status: 'published' })).status).toBe(200)
    expect((await call('PATCH', path, 'kim', { view: 'top' })).status).toBe(200)
    expect(calls.indexNow).toHaveLength(1)

    expect((await call('PATCH', path, 'kim', { summary: 'A public description' })).status).toBe(200)
    expect(calls.indexNow).toEqual([[worldUrl, sitemap], [worldUrl, sitemap]])
    expect((await call('PATCH', path, 'staff', { status: 'hidden' })).status).toBe(200)
    expect(calls.indexNow).toHaveLength(2)
  })

  it("names a world's views ref only while it is published, in the list and in the owner's own", async () => {
    const { call } = await setup()
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    const own = async () => (await call('GET', '/api/worlds/mine', 'kim')).body.worlds?.[0]?.views_ref
    expect(await own()).toBeNull()
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    expect((await call('GET', '/api/worlds')).body.worlds?.[0]?.views_ref).toBe(`games:world:${id}`)
    expect((await call('GET', `/api/worlds/${id}`)).body.views_ref).toBe(`games:world:${id}`)
    expect(await own()).toBe(`games:world:${id}`)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })).status).toBe(200)
    expect(await own()).toBeNull()
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    expect((await call('PATCH', `/api/worlds/${id}`, 'staff', { status: 'hidden' })).status).toBe(200)
    expect(await own()).toBeNull()
  })

  it('names no views ref for a published world its owner set to Only me on the Share sheet', async () => {
    let sharing: ReturnType<typeof createWorldSharing> | null = null
    const { call, store } = await setup(2, (db: TestDb, s: TestStore) => {
      sharing = createWorldSharing({
        db,
        store: s,
        log: createConsoleLogger({ app: 'world-routes-test' }, 'error'),
        network: {
          async json(input) {
            if (input.path === '/internal/identity/resolve-batch') return { results: {} }
            return {}
          },
        },
        events: { async publish() {} },
        notify: async () => {},
      })
      return sharing
    })
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    const ref = `games:world:${id}`
    const refs = async () => ({
      // Narrowed, it is out of the public list altogether (title and owner included).
      list: listed((await call('GET', '/api/worlds')).body.worlds, id),
      guest: await (async () => {
        const got = await call('GET', `/api/worlds/${id}`)
        // Narrowed, it is not the guest's to read at all.
        return got.status === 404 ? 'not found' : got.body.views_ref
      })(),
      own: (await call('GET', '/api/worlds/mine', 'kim')).body.worlds?.[0]?.views_ref,
    })
    expect(await refs()).toEqual({ list: ref, guest: ref, own: ref })
    // The sheet narrows the audience and leaves the status: it stays published, and is nobody's to count.
    const owner = sharing!.viewer(USERS.kim ?? null)
    if (!owner) throw new Error('no owner viewer')
    await sharing!.shares.update(owner, { service: 'games', kind: 'world', id }, { audience: 'private' })
    expect((await store.get(id))?.status).toBe('published')
    expect(await refs()).toEqual({ list: 'not listed', guest: 'not found', own: null })
    // Everyone again: counted again.
    await sharing!.shares.update(owner, { service: 'games', kind: 'world', id }, { audience: 'public' })
    expect(await refs()).toEqual({ list: ref, guest: ref, own: ref })
  })

  it("names no views ref for an owner's Only me world after a restart without the platform (sharing off)", async () => {
    // No OV_OAUTH_CLIENT_SECRET: no sharing client, but the owner's share row is still in the database.
    const { call, db } = await setup()
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    const ref = `games:world:${id}`
    const refs = async () => ({
      // Narrowed, it is out of the public list altogether (title and owner included).
      list: listed((await call('GET', '/api/worlds')).body.worlds, id),
      guest: await (async () => {
        const got = await call('GET', `/api/worlds/${id}`)
        // Narrowed, it is not the guest's to read at all.
        return got.status === 404 ? 'not found' : got.body.views_ref
      })(),
      own: (await call('GET', '/api/worlds/mine', 'kim')).body.worlds?.[0]?.views_ref,
    })
    // No row yet: the status is the audience.
    expect(await refs()).toEqual({ list: ref, guest: ref, own: ref })
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'world', $1, $2::jsonb, 'private')`,
      [id, JSON.stringify({ type: 'user', id: KIM })],
    )
    expect(await refs()).toEqual({ list: 'not listed', guest: 'not found', own: null })
    await db.exec(`UPDATE shares SET audience = 'public' WHERE resource_id = $1`, [id])
    expect(await refs()).toEqual({ list: ref, guest: ref, own: ref })
  })

  it("keeps a published world its owner set to Only me (sharing off, the stored row) from everyone the row does not admit", async () => {
    const { call, db } = await setup()
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    // Everyone (no row yet): anyone reads it, its map and its versions, and may remix it.
    expect((await call('GET', `/api/worlds/${id}/map`)).status).toBe(200)
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'world', $1, $2::jsonb, 'private')`,
      [id, JSON.stringify({ type: 'user', id: KIM })],
    )
    for (const as of [undefined, 'lee', 'guest']) {
      expect((await call('GET', `/api/worlds/${id}/map`, as)).status).toBe(404)
      expect((await call('GET', `/api/worlds/${id}`, as)).status).toBe(404)
      expect((await call('GET', `/api/worlds/${id}/versions`, as)).status).toBe(404)
    }
    expect((await call('POST', `/api/worlds/${id}/remix`, 'lee')).status).toBe(404)
    // Its owner and staff still read it.
    for (const as of ['kim', 'staff']) {
      expect((await call('GET', `/api/worlds/${id}/map`, as)).status).toBe(200)
      expect((await call('GET', `/api/worlds/${id}`, as)).status).toBe(200)
    }
    // Specific people is the same for whoever is not on the list; Anyone with the link opens it again.
    await db.exec(`UPDATE shares SET audience = 'people' WHERE resource_id = $1`, [id])
    expect((await call('GET', `/api/worlds/${id}/map`)).status).toBe(404)
    await db.exec(`UPDATE shares SET audience = 'link' WHERE resource_id = $1`, [id])
    expect((await call('GET', `/api/worlds/${id}/map`)).status).toBe(200)
    expect((await call('POST', `/api/worlds/${id}/remix`, 'lee')).status).toBe(201)
  })

  it('lists a published world for a guest only while its audience is Everyone: no title or owner once narrowed', async () => {
    const { call, db } = await setup()
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Secret moon' })).body.id)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    const seen = async () => {
      const body = JSON.stringify((await call('GET', '/api/worlds')).body)
      return body.includes(id) || body.includes('Secret moon') || body.includes('"owner":"kim"')
    }
    expect(await seen()).toBe(true)
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'world', $1, $2::jsonb, 'private')`,
      [id, JSON.stringify({ type: 'user', id: KIM })],
    )
    for (const audience of ['private', 'people', 'link']) {
      await db.exec(`UPDATE shares SET audience = $2 WHERE resource_id = $1`, [id, audience])
      expect({ audience, seen: await seen() }).toEqual({ audience, seen: false })
    }
    await db.exec(`UPDATE shares SET audience = 'public' WHERE resource_id = $1`, [id])
    expect(await seen()).toBe(true)
  })

  it('lets a listed recipient remix a published world narrowed to Specific people, and nobody else on it', async () => {
    const people = new Set([LEE])
    const sharing = {
      canView: async (user: NetworkUser | null, _id: string) => !!user?.subjectId && people.has(user.subjectId),
      register: async () => {},
      syncFromStatus: async () => {},
    }
    const { call, db } = await setup(2, sharing)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(200)
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'world', $1, $2::jsonb, 'people')`,
      [id, JSON.stringify({ type: 'user', id: KIM })],
    )
    // The page's "Remix it" for someone on the list: the same gate as its map.
    expect((await call('GET', `/api/worlds/${id}/map`, 'lee')).status).toBe(200)
    const remix = await call('POST', `/api/worlds/${id}/remix`, 'lee')
    expect(remix.status).toBe(201)
    expect(remix.body).toMatchObject({ owner: 'lee', remixed_from: { id } })
    // Taken off the list, lee gets the missing answer; without an account, the sign-in one.
    expect((await call('POST', `/api/worlds/${id}/remix`, 'sam')).status).toBe(401)
    people.delete(LEE)
    expect((await call('POST', `/api/worlds/${id}/remix`, 'lee')).status).toBe(404)
    expect((await call('POST', `/api/worlds/${id}/remix`, 'guest')).status).toBe(401)
    // A draft shared with them is theirs to try, not to copy; a hidden world is nobody's to copy.
    people.add(LEE)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })).status).toBe(200)
    expect((await call('GET', `/api/worlds/${id}/map`, 'lee')).status).toBe(200)
    expect((await call('POST', `/api/worlds/${id}/remix`, 'lee')).status).toBe(404)
    // The owner still remixes their own draft.
    expect((await call('POST', `/api/worlds/${id}/remix`, 'kim')).status).toBe(201)
  })

  it('cleans titles: trimmed, control characters out, length capped', () => {
    expect(cleanText('  Moon\u0007  base ', 60)).toBe('Moon base')
    expect(cleanText('x'.repeat(61), 60)).toBeNull()
    expect(cleanText(42, 60)).toBeNull()
  })

  it('reads If-Match the way it arrives through Cloudflare (a weak ETag) or straight', () => {
    expect(parseIfMatch('W/"abc123"')).toBe('abc123')
    expect(parseIfMatch('"abc123"')).toBe('abc123')
    expect(parseIfMatch(undefined)).toBeNull()
    expect(parseIfMatch('')).toBeNull()
  })

  it('opens a draft shared with Specific people, and only to them', async () => {
    const people = new Set([LEE])
    const sharing = {
      canView: async (user: NetworkUser | null, _id: string) => !!user?.subjectId && people.has(user.subjectId),
      register: async () => {},
      syncFromStatus: async () => {},
    }
    const { call, store } = await setup(2, sharing)
    const world = await store.create({
      ownerSubject: KIM,
      ownerName: 'kim',
      title: 'Secret test world',
      summary: '',
      map: emptyMapV2(),
      now: 1,
    })
    // The draft is still not in the public list, and a stranger gets the missing answer.
    expect((await call('GET', `/api/worlds/${world.id}`, 'lee')).status).toBe(200)
    expect((await call('GET', `/api/worlds/${world.id}`, 'sam')).status).toBe(404)
    expect((await call('GET', `/api/worlds/${world.id}/map`, 'lee')).status).toBe(200)
    expect((await call('GET', `/api/worlds/${world.id}/map`, 'sam')).status).toBe(404)
    const list = await call('GET', '/api/worlds')
    expect(list.body.worlds).toEqual([])
  })

  it('keeps each published map as a numbered version anyone can list and only the owner can put back', async () => {
    const { call, calls } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon base' })).body.id)
    const first: MapFileV2 = { ...starterCreatorMap(), spawn: [1, 1, 1] }
    const second: MapFileV2 = { ...starterCreatorMap(), spawn: [2, 1, 2] }
    // A draft's saves are not versions.
    expect((await call('PUT', `/api/worlds/${id}/map`, 'kim', first)).status).toBe(200)
    expect((await call('GET', `/api/worlds/${id}/versions`, 'kim')).body).toEqual({
      version: 0,
      versions: [],
    })
    expect((await call('GET', `/api/worlds/${id}/versions`, 'lee')).status).toBe(404)
    // Publishing is version 1, a save while published is 2; publishing the same map again adds none.
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    await call('PUT', `/api/worlds/${id}/map`, 'kim', second)
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    const listed = await call('GET', `/api/worlds/${id}/versions`)
    expect(listed.body).toMatchObject({
      version: 2,
      versions: [
        { version: 2, title: 'Moon base', live: true },
        { version: 1, title: 'Moon base', live: false },
      ],
    })
    expect((await call('GET', `/api/worlds/${id}`)).body.version).toBe(2)
    // Only the owner restores, and only a kept version.
    const path = `/api/worlds/${id}/versions/1/restore`
    expect((await call('POST', path)).status).toBe(401)
    expect((await call('POST', path, 'lee')).status).toBe(404)
    const etag = String((await call('GET', `/api/worlds/${id}/map`, 'kim')).etag)
    const ifMatch = { 'if-match': etag }
    expect(
      (await call('POST', `/api/worlds/${id}/versions/9/restore`, 'kim', undefined, ifMatch)).body
        .error,
    ).toBe('version_not_found')
    expect((await call('DELETE', `/api/worlds/${id}/versions`, 'kim')).status).toBe(405)
    // The revision the owner replaces is required.
    const bare = await call('POST', path, 'kim')
    expect(bare.status).toBe(428)
    expect(bare.body.error).toBe('revision_required')
    const applied = calls.applied.length
    // Putting back the version the world has now changes nothing: same version, same ETag, no reload.
    const same = await call(
      'POST',
      `/api/worlds/${id}/versions/2/restore`,
      'kim',
      undefined,
      ifMatch,
    )
    expect(same.status).toBe(200)
    expect(same.body).toMatchObject({ version: 2 })
    expect(same.etag).toBe(etag)
    expect(calls.applied.length).toBe(applied)
    const restored = await call('POST', path, 'kim', undefined, ifMatch)
    expect(restored.status).toBe(200)
    expect(restored.body).toMatchObject({ version: 3, status: 'published' })
    expect(restored.etag).not.toBe(etag)
    // The page that restored once is stale now.
    const stale = await call('POST', path, 'kim', undefined, ifMatch)
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({
      error: 'stale_revision',
      revision: restored.etag?.replace(/"/g, ''),
    })
    // The running world gets it at once, and the put-back map is the newest version.
    expect(calls.applied.length).toBe(applied + 1)
    expect((await call('GET', `/api/worlds/${id}/map`)).body.spawn).toEqual([1, 1, 1])
    const after = (await call('GET', `/api/worlds/${id}/versions`)).body.versions as {
      version: number
      live: boolean
    }[]
    expect(after.map((v) => [v.version, v.live])).toEqual([
      [3, true],
      [2, false],
      [1, false],
    ])
  })

  it('never puts a version over an unpublished draft, with a stale or the current revision', async () => {
    const { call, calls } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Draft base' })).body.id)
    // Published on ground: a first publish of a map that would drop players in the water stays a draft.
    await call('PUT', `/api/worlds/${id}/map`, 'kim', { ...starterCreatorMap(), spawn: [5, 1, 5] })
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(
      200,
    )
    const published = String((await call('GET', `/api/worlds/${id}/map`, 'kim')).etag)
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })
    const draft = await call('PUT', `/api/worlds/${id}/map`, 'kim', {
      ...emptyMapV2(),
      spawn: [77, 1, 77],
    })
    const applied = calls.applied.length
    const path = `/api/worlds/${id}/versions/1/restore`
    const stale = await call('POST', path, 'kim', undefined, { 'if-match': published })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: 'stale_revision', revision: draft.body.revision })
    const current = await call('POST', path, 'kim', undefined, { 'if-match': String(draft.etag) })
    expect(current.status).toBe(409)
    expect(current.body.error).toBe('draft_not_kept')
    // The draft is untouched and the running world was not reloaded.
    const map = await call('GET', `/api/worlds/${id}/map`, 'kim')
    expect(map.body.spawn).toEqual([77, 1, 77])
    expect(map.etag).toBe(draft.etag)
    expect(calls.applied.length).toBe(applied)
  })

  it("puts a version's scripts back with it, and a running world restarts to run them", async () => {
    const { call, calls } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Scripted' })).body.id)
    const hello = {
      format: 'games-quickjs@1',
      id: 'hello',
      version: '1.0.0',
      entry: 'main.js',
      source: 'function onPlayerJoin(e) { game.emit("hi", {}) }',
      capabilities: ['world.emit'],
      hooks: ['onPlayerJoin'],
    }
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    // A published world's script save is its next version, and the list names each version's scripts.
    expect((await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [hello] })).status).toBe(200)
    const listed = (await call('GET', `/api/worlds/${id}/versions`)).body.versions as {
      version: number
      scripts: unknown
    }[]
    expect(listed.map((v) => [v.version, v.scripts])).toEqual([
      [2, [{ id: 'hello', version: '1.0.0' }]],
      [1, []],
    ])
    // Version 1 had none: putting it back takes the script out and restarts the world instead of reloading its map.
    const restarts = calls.scripts.length
    const applied = calls.applied.length
    const seen = String((await call('GET', `/api/worlds/${id}/map`, 'kim')).etag)
    const restored = await call('POST', `/api/worlds/${id}/versions/1/restore`, 'kim', undefined, {
      'if-match': seen,
    })
    expect(restored.body).toMatchObject({ version: 3 })
    expect(calls.scripts.slice(restarts)).toEqual([id])
    expect(calls.applied.length).toBe(applied)
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([])
    // Version 2 again: the script comes back.
    await call('POST', `/api/worlds/${id}/versions/2/restore`, 'kim', undefined, {
      'if-match': String(restored.etag),
    })
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([hello])
    expect(calls.scripts.slice(restarts)).toEqual([id, id])
  })

  it('builds a world as a team: an invite link adds editors who save its map and scripts; the owner keeps the rest', async () => {
    const { call, store } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Team base' })).body.id)

    // Not yet on the team: the draft, its map and its team are not lee's to see.
    expect((await call('GET', `/api/worlds/${id}/map`, 'lee')).status).toBe(404)
    expect((await call('GET', `/api/worlds/${id}/team`, 'lee')).status).toBe(404)
    expect((await call('POST', `/api/worlds/${id}/invite`, 'lee')).status).toBe(404)

    // The owner makes a link; anyone signed in who opens it joins (a guest cannot).
    const invite = await call('POST', `/api/worlds/${id}/invite`, 'kim')
    expect(invite.status).toBe(201)
    const token = String(invite.body.token)
    expect(invite.body.url).toBe(`/worlds?join=${token}`)
    expect((await call('POST', '/api/worlds/join', 'guest', { token })).status).toBe(401)
    expect((await call('POST', '/api/worlds/join', 'lee', { token: 'x'.repeat(32) })).status).toBe(
      404,
    )
    const joined = await call('POST', '/api/worlds/join', 'lee', { token })
    expect(joined.body).toMatchObject({ id, role: 'editor', edit_url: `/editor?world=${id}` })
    expect((await call('GET', '/api/worlds/mine', 'lee')).body.team).toMatchObject([
      { id, role: 'editor' },
    ])

    // An editor builds: the map (the revision still guards two saves at once) and the scripts.
    const map = await call('GET', `/api/worlds/${id}/map`, 'lee')
    expect(map.status).toBe(200)
    const next: MapFileV2 = { ...emptyMapV2(), spawn: [5, 1, 5] }
    expect(
      (await call('PUT', `/api/worlds/${id}/map`, 'lee', next, { 'if-match': map.etag ?? '' }))
        .status,
    ).toBe(200)
    expect(
      (await call('PUT', `/api/worlds/${id}/map`, 'kim', next, { 'if-match': map.etag ?? '' }))
        .status,
    ).toBe(409)
    expect((await call('PUT', `/api/worlds/${id}/scripts`, 'lee', { scripts: [] })).status).toBe(
      200,
    )
    // The owner keeps publishing, renaming, deleting and the team.
    expect((await call('PATCH', `/api/worlds/${id}`, 'lee', { status: 'published' })).status).toBe(
      404,
    )
    expect((await call('DELETE', `/api/worlds/${id}`, 'lee')).status).toBe(404)
    expect((await call('POST', `/api/worlds/${id}/invite`, 'lee')).status).toBe(404)
    const team = await call('GET', `/api/worlds/${id}/team`, 'kim')
    expect(team.body).toMatchObject({
      owner: 'kim',
      role: 'owner',
      members: [{ subject: LEE, name: 'lee' }],
    })
    expect(team.body.invite_expires_at).toBeTruthy()
    expect(
      (await call('GET', `/api/worlds/${id}/team`, 'lee')).body.invite_expires_at,
    ).toBeUndefined()

    // An editor leaves; the owner can remove one; a stopped link adds nobody.
    expect((await call('DELETE', `/api/worlds/${id}/team/me`, 'lee')).status).toBe(200)
    expect((await call('GET', `/api/worlds/${id}/map`, 'lee')).status).toBe(404)
    await call('POST', '/api/worlds/join', 'lee', { token })
    expect((await call('DELETE', `/api/worlds/${id}/team/${LEE}`, 'kim')).status).toBe(200)
    expect((await call('DELETE', `/api/worlds/${id}/invite`, 'kim')).status).toBe(200)
    expect((await call('POST', '/api/worlds/join', 'lee', { token })).status).toBe(404)

    // A link that ran out adds nobody; a full team (8 besides the owner) takes no one new.
    const fresh = String((await call('POST', `/api/worlds/${id}/invite`, 'kim')).body.token)
    for (let i = 0; i < 8; i++)
      await store.addMember(id, `usr_${String(i).padStart(26, '0')}`, `m${i}`, 1)
    const full = await call('POST', '/api/worlds/join', 'lee', { token: fresh })
    expect(full.status).toBe(409)
    expect(full.body.error).toBe('team_full')
    await store.setInvite(id, 'gone', 1)
    expect((await call('POST', '/api/worlds/join', 'lee', { token: fresh })).status).toBe(404)
  })

  it("keeps a world's scripts: the owner saves them through the content checks, staff read them, a save restarts it", async () => {
    const { call, calls } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Scripted' })).body.id)
    const hello = {
      format: 'games-quickjs@1',
      id: 'hello',
      version: '1.0.0',
      entry: 'main.js',
      source: 'export function onPlayerJoin(p) { emit("welcome", { id: p.id }) }',
      capabilities: ['players.read', 'world.emit'],
      hooks: ['onPlayerJoin'],
    }
    expect((await call('GET', `/api/worlds/${id}/scripts`)).status).toBe(401)
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'lee')).status).toBe(404)
    const empty = await call('GET', `/api/worlds/${id}/scripts`, 'kim')
    expect(empty.body).toMatchObject({ scripts: [], limits: { mods: 4 }, running: false })

    // The content package's checks, and the creator limits.
    const bad = await call('PUT', `/api/worlds/${id}/scripts`, 'kim', {
      scripts: [{ ...hello, hooks: ['onEverything'] }],
    })
    expect(bad.status).toBe(422)
    expect(bad.body.issues?.some((i) => i.startsWith('scripts[0].hooks'))).toBe(true)
    const twice = await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [hello, hello] })
    expect(twice.body.issues).toEqual(['scripts[1].id: hello is used twice'])
    const five = await call('PUT', `/api/worlds/${id}/scripts`, 'kim', {
      scripts: [1, 2, 3, 4, 5].map((n) => ({ ...hello, id: `s${n}` })),
    })
    expect(five.body.issues?.[0]).toMatch(/more than the 4 a creator world takes/)
    expect(
      (await call('PUT', `/api/worlds/${id}/scripts`, 'lee', { scripts: [hello] })).status,
    ).toBe(404)
    expect(calls.scripts).toEqual([])

    // A good save: stored as written (the server's `granted` never comes from the creator), the world restarts.
    const ok = await call('PUT', `/api/worlds/${id}/scripts`, 'kim', {
      scripts: [{ ...hello, granted: ['storage.kv', 'player.message'] }],
    })
    expect(ok.status).toBe(200)
    expect(ok.body.scripts).toEqual([hello])
    expect(calls.scripts).toEqual([id])
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([hello])
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'staff')).body.scripts).toEqual([hello])
    // An empty list takes them out.
    expect(
      (await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [] })).body.scripts,
    ).toEqual([])
  })

  it('refuses a scripts save that carries what it read once a version put back changed the list', async () => {
    const { call, calls } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Scripted' })).body.id)
    const hello = {
      format: 'games-quickjs@1',
      id: 'hello',
      version: '1.0.0',
      entry: 'hello.js',
      source: 'function onPlayerJoin(p) { emit("welcome", { id: p.id }) }',
      capabilities: ['players.read', 'world.emit'],
      hooks: ['onPlayerJoin'],
    }
    const used = { ...hello, id: 'welcome', entry: 'welcome.js' }
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    expect((await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [hello] })).status).toBe(200)

    // The page reads the list, and then a version put back takes the script out before it writes.
    const seen = await call('GET', `/api/worlds/${id}/scripts`, 'kim')
    const map = String((await call('GET', `/api/worlds/${id}/map`, 'kim')).etag)
    const putBack = await call('POST', `/api/worlds/${id}/versions/1/restore`, 'kim', undefined, {
      'if-match': map,
    })
    expect(putBack.status).toBe(200)
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([])

    // The write it built on the list it read is refused: the script just undone stays undone, and no world restarts.
    const restarts = calls.scripts.length
    const stale = await call(
      'PUT',
      `/api/worlds/${id}/scripts`,
      'kim',
      { scripts: [hello, used] },
      { 'if-match': String(seen.etag) },
    )
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: 'stale_scripts' })
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([])
    expect(calls.scripts.length).toBe(restarts)

    // Read again and the same save goes through on the list that is there now.
    const now = await call('GET', `/api/worlds/${id}/scripts`, 'kim')
    const ok = await call(
      'PUT',
      `/api/worlds/${id}/scripts`,
      'kim',
      { scripts: [used] },
      { 'if-match': String(now.etag) },
    )
    expect(ok.status).toBe(200)
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([used])
  })

  it('answers a scripts save with the revision of the list it stored, so the next save in the same sheet is checked against it', async () => {
    const { call } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Scripted' })).body.id)
    const hello = {
      format: 'games-quickjs@1',
      id: 'hello',
      version: '1.0.0',
      entry: 'hello.js',
      source: 'function onPlayerJoin(p) { emit("welcome", { id: p.id }) }',
      capabilities: ['players.read', 'world.emit'],
      hooks: ['onPlayerJoin'],
    }
    const seen = await call('GET', `/api/worlds/${id}/scripts`, 'kim')
    const first = await call(
      'PUT',
      `/api/worlds/${id}/scripts`,
      'kim',
      { scripts: [hello] },
      { 'if-match': String(seen.etag) },
    )
    expect(first.status).toBe(200)
    // What the save answers is what the next read answers, so a sheet that saves again is not refused for nothing.
    expect(first.etag).toBe((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).etag)
    const second = await call(
      'PUT',
      `/api/worlds/${id}/scripts`,
      'kim',
      { scripts: [{ ...hello, source: 'function onPlayerJoin(p) { emit("hi") }' }] },
      { 'if-match': String(first.etag) },
    )
    expect(second.status).toBe(200)

    // A save that still carries what it read before the first save is refused: that sheet's list has moved.
    const stale = await call(
      'PUT',
      `/api/worlds/${id}/scripts`,
      'kim',
      { scripts: [] },
      { 'if-match': String(seen.etag) },
    )
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: 'stale_scripts' })
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toHaveLength(1)
  })

  it('answers a scripts save with no revision when another save landed before it read its own list back', async () => {
    let landed = false
    const { call } = await setup(2, undefined, (base) => ({
      ...base,
      // A teammate's save lands between this one and the read that answers its revision.
      async saveScripts(id, scripts, now, ifMatch) {
        const saved = await base.saveScripts(id, scripts, now, ifMatch)
        if (saved && saved !== 'conflict' && !landed) {
          landed = true
          await base.saveScripts(id, [], now + 1)
        }
        return saved
      },
    }))
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Scripted' })).body.id)
    const hello = {
      format: 'games-quickjs@1',
      id: 'hello',
      version: '1.0.0',
      entry: 'hello.js',
      source: 'function onPlayerJoin(p) { emit("welcome", { id: p.id }) }',
      capabilities: ['players.read', 'world.emit'],
      hooks: ['onPlayerJoin'],
    }
    const seen = await call('GET', `/api/worlds/${id}/scripts`, 'kim')
    const saved = await call(
      'PUT',
      `/api/worlds/${id}/scripts`,
      'kim',
      { scripts: [hello] },
      { 'if-match': String(seen.etag) },
    )
    expect(saved.status).toBe(200)
    // The revision that is there now is the other save's, not this one's: it is not handed out as this save's.
    expect(saved.etag).toBe(null)
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([])
  })

  it('keeps a world whose players would start in the water a draft, and says how to fix it', async () => {
    const { call, calls } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Sea' })).body.id)
    const publish = () => call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    // The new world's own starter ground, then the same ground with the spawn walked off its edge.
    const wet: MapFileV2 = { ...starterCreatorMap(), spawn: [95, 1, 0] }
    expect((await call('PUT', `/api/worlds/${id}/map`, 'kim', wet)).status).toBe(200)
    const refused = await publish()
    expect(refused.status).toBe(422)
    expect(refused.body).toMatchObject({ error: 'spawn_not_on_ground' })
    expect(String(refused.body.detail)).toContain('Spawn point')
    expect((await call('GET', `/api/worlds/${id}`, 'kim')).body.status).toBe('draft')
    expect((await call('GET', '/api/worlds')).body.worlds).toEqual([])
    expect(calls.events).toEqual([])
    expect(calls.changed).toEqual([])
    // An empty map (no ground at all) is refused the same way.
    expect((await call('PUT', `/api/worlds/${id}/map`, 'kim', emptyMapV2())).status).toBe(200)
    expect((await publish()).body.error).toBe('spawn_not_on_ground')
    // The starter ground lifted 3 m with no Spawn point placed: players would start inside it and fall through.
    const lifted = starterCreatorMap()
    lifted.terrains = lifted.terrains.map((t) => ({
      ...t,
      pos: [0, 3, 0] as [number, number, number],
    }))
    expect((await call('PUT', `/api/worlds/${id}/map`, 'kim', lifted)).status).toBe(200)
    expect((await publish()).body.error).toBe('spawn_not_on_ground')
    expect((await call('GET', `/api/worlds/${id}`, 'kim')).body.status).toBe('draft')
    // Back on the ground, it publishes.
    const dry: MapFileV2 = { ...starterCreatorMap(), spawn: [10, 1, 10] }
    expect((await call('PUT', `/api/worlds/${id}/map`, 'kim', dry)).status).toBe(200)
    expect((await publish()).status).toBe(200)
    expect(calls.events.map((e) => e.event_type)).toEqual(['games.world.published'])
  })

  it("refuses a published world's save or put-back that would start players in the water; a draft saves anything", async () => {
    const { call, calls, store } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Coast' })).body.id)
    const map = (spawn: [number, number, number]): MapFileV2 => ({ ...starterCreatorMap(), spawn })
    await call('PUT', `/api/worlds/${id}/map`, 'kim', map([10, 1, 10]))
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(
      200,
    )
    // Version 2: a wet spawn the release before this check let go live (the store saved it unchecked).
    await store.saveMap(id, map([95, 1, 0]), null, Date.now())
    const dry = await call('PUT', `/api/worlds/${id}/map`, 'kim', map([12, 1, 12]))
    expect(dry.status).toBe(200)
    const live = () => call('GET', `/api/worlds/${id}/map`, 'kim')
    const applied = calls.applied.length
    // Saving it wet again, or with no ground at all, is refused and players keep the dry map.
    for (const wet of [map([95, 1, 0]), emptyMapV2()]) {
      const refused = await call('PUT', `/api/worlds/${id}/map`, 'kim', wet, {
        'if-match': String(dry.etag),
      })
      expect(refused.status).toBe(422)
      expect(refused.body).toMatchObject({ error: 'spawn_not_on_ground' })
      expect(String(refused.body.detail)).toContain('Spawn point')
    }
    // Putting version 2 back is refused the same way, and nothing changed.
    const putBack = await call('POST', `/api/worlds/${id}/versions/2/restore`, 'kim', undefined, {
      'if-match': String(dry.etag),
    })
    expect(putBack.status).toBe(422)
    expect(putBack.body).toMatchObject({
      error: 'spawn_not_on_ground',
      revision: dry.body.revision,
    })
    expect(String(putBack.body.detail)).toContain('Version 2')
    expect((await live()).etag).toBe(dry.etag)
    expect((await call('GET', `/api/worlds/${id}`, 'kim')).body.version).toBe(3)
    expect(calls.applied.length).toBe(applied)
    // Version 1 stood on ground: it goes back.
    const one = await call('POST', `/api/worlds/${id}/versions/1/restore`, 'kim', undefined, {
      'if-match': String(dry.etag),
    })
    expect(one.status).toBe(200)
    expect((await live()).body.spawn).toEqual([10, 1, 10])
    // Back to a draft, a wet map saves: nothing is live, and publishing it is refused.
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })
    expect((await call('PUT', `/api/worlds/${id}/map`, 'kim', map([95, 1, 0]))).status).toBe(200)
    expect(
      (await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).body.error,
    ).toBe('spawn_not_on_ground')
  })

  it('restore-revision-during-save: a refused put-back advertises the revision it matched, not one read before', async () => {
    let between: (() => Promise<void>) | null = null
    let forced: 'draft_not_kept' | null = null
    const { call, store } = await setup(2, undefined, (base) => ({
      ...base,
      // Another tab's save lands after the route read the world and before the store locks it.
      async restoreVersion(id, version, ifMatch, now, playable, scriptsIfMatch) {
        const run = between
        between = null
        if (run) await run()
        if (forced) return forced
        return base.restoreVersion(id, version, ifMatch, now, playable, scriptsIfMatch)
      },
    }))
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Tide' })).body.id)
    const map = (spawn: [number, number, number]): MapFileV2 => ({ ...starterCreatorMap(), spawn })
    const path = `/api/worlds/${id}/map`
    await call('PUT', path, 'kim', map([10, 1, 10]))
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(
      200,
    )
    // Version 2 is wet (saved unchecked, as before the check).
    await store.saveMap(id, map([95, 1, 0]), null, Date.now())
    const a = await call('PUT', path, 'kim', map([12, 1, 12]))
    const b = await call('PUT', path, 'kim', map([13, 1, 13]), { 'if-match': String(a.etag) })
    expect(b.status).toBe(200)
    expect(b.etag).not.toBe(a.etag)
    const restore = (version: number, revision: string) =>
      call('POST', `/api/worlds/${id}/versions/${version}/restore`, 'kim', undefined, {
        'if-match': revision,
      })
    // Left at B, a restore sent with A is stale and is told B.
    const stale = await restore(2, String(a.etag))
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ error: 'stale_revision', revision: b.body.revision })
    // The other tab saves A's map again between the route's read (B) and the store's lock: A matches, version 2 is
    // wet, and the refusal names A, the revision there now.
    between = async () => {
      const again = await call('PUT', path, 'kim', map([12, 1, 12]), { 'if-match': String(b.etag) })
      expect(again.etag).toBe(a.etag)
    }
    const wet = await restore(2, String(a.etag))
    expect(wet.status).toBe(422)
    expect(wet.body).toMatchObject({ error: 'spawn_not_on_ground', revision: a.body.revision })
    // Nothing else changed, so retrying the dry version 1 with the advertised revision goes through.
    const one = await restore(1, String(wet.body.revision))
    expect(one.status).toBe(200)
    expect((await call('GET', path, 'kim')).body.spawn).toEqual([10, 1, 10])
    // A draft that is not kept is refused after the same match, so it too names the revision sent, not one read before.
    const back = await call('GET', path, 'kim')
    const c = await call('PUT', path, 'kim', map([14, 1, 14]), { 'if-match': String(back.etag) })
    between = async () => {
      await call('PUT', path, 'kim', map([10, 1, 10]), { 'if-match': String(c.etag) })
    }
    forced = 'draft_not_kept'
    const draft = await restore(1, String(back.etag))
    expect(draft.status).toBe(409)
    expect(draft.body).toMatchObject({
      error: 'draft_not_kept',
      revision: String(back.etag).replace(/"/g, ''),
    })
  })

  it('checks the status the save writes over: a world published while its wet save was on the way is refused', async () => {
    let publishFirst = false
    const { call } = await setup(2, undefined, (base) => ({
      ...base,
      // The owner publishes in another tab after this save's request read the world as a draft.
      async saveMap(id, map, ifMatch, now, playable) {
        if (publishFirst) await base.update(id, { status: 'published' }, now)
        return base.saveMap(id, map, ifMatch, now, playable)
      },
    }))
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Race' })).body.id)
    expect((await call('GET', `/api/worlds/${id}`, 'kim')).body.status).toBe('draft')
    publishFirst = true
    const wet = await call('PUT', `/api/worlds/${id}/map`, 'kim', {
      ...starterCreatorMap(),
      spawn: [95, 1, 0],
    })
    expect(wet.status).toBe(422)
    expect(wet.body.error).toBe('spawn_not_on_ground')
    expect((await call('GET', `/api/worlds/${id}/map`, 'kim')).body.spawn).not.toEqual([95, 1, 0])
  })

  it('makes a new world on starter ground, not an empty map', async () => {
    const { call } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Fresh' })).body.id)
    const map = (await call('GET', `/api/worlds/${id}/map`, 'kim')).body as {
      terrains: { id: string }[]
    }
    expect(map.terrains.map((t) => t.id)).toEqual(['ground'])
  })

  it('lets the owner show a world from above (2D) or in first person; a remix keeps the view', async () => {
    const { call } = await setup(2)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Maze' })).body.id)
    expect((await call('GET', `/api/worlds/${id}`, 'kim')).body.view).toBe('3d')
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { view: 'side' })).body.error).toBe(
      'invalid_view',
    )
    const top = await call('PATCH', `/api/worlds/${id}`, 'kim', { view: 'top' })
    expect(top.body.view).toBe('top')
    // Staff take worlds down; they do not change how one is seen.
    expect((await call('PATCH', `/api/worlds/${id}`, 'staff', { view: '3d' })).status).toBe(403)
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    expect((await call('GET', `/api/worlds/${id}`)).body.view).toBe('top')
    const copy = await call('POST', `/api/worlds/${id}/remix`, 'lee')
    expect(copy.body.view).toBe('top')
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { view: '3d' })).body.view).toBe('3d')
  })

  it("remixes a published world into a new draft of the remixer's own, credited and counted", async () => {
    const { call } = await setup(2)
    const made = await call('POST', '/api/worlds', 'kim', {
      title: 'Moon base',
      summary: 'Low gravity vibes',
    })
    const id = String(made.body.id)
    const map = await call('GET', `/api/worlds/${id}/map`, 'kim')
    const next: MapFileV2 = { ...starterCreatorMap(), spawn: [7, 1, 7] }
    await call('PUT', `/api/worlds/${id}/map`, 'kim', next, { 'if-match': map.etag ?? '' })

    // Signed in only, and never someone else's draft.
    expect((await call('POST', `/api/worlds/${id}/remix`)).status).toBe(401)
    expect((await call('POST', `/api/worlds/${id}/remix`, 'guest')).status).toBe(401)
    expect((await call('POST', `/api/worlds/${id}/remix`, 'lee')).status).toBe(404)
    expect((await call('POST', '/api/worlds/wnothere0000/remix', 'lee')).status).toBe(404)

    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    const remix = await call('POST', `/api/worlds/${id}/remix`, 'lee')
    expect(remix.status).toBe(201)
    const rid = String(remix.body.id)
    expect(rid).not.toBe(id)
    expect(remix.body).toMatchObject({
      title: 'Moon base (remix)',
      summary: 'Low gravity vibes',
      status: 'draft',
      edit_url: `/editor?world=${rid}`,
      remixed_from: { id, title: 'Moon base', owner: 'kim', url: `/worlds/${id}` },
      remixes: 0,
    })
    // The copy is the remixer's: the same map, editable by them, not by the original's owner.
    const copy = await call('GET', `/api/worlds/${rid}/map`, 'lee')
    expect(copy.status).toBe(200)
    expect((copy.body as unknown as MapFileV2).spawn).toEqual([7, 1, 7])
    expect((await call('GET', `/api/worlds/${rid}/map`, 'kim')).status).toBe(404)
    // The original counts it, publicly.
    const listed = (await call('GET', '/api/worlds')).body.worlds ?? []
    expect(listed.find((w) => w.id === id)).toMatchObject({ remixes: 1, remixed_from: null })

    // Remixing your own world makes a copy without counting; the per-person limit still holds.
    const own = await call('POST', `/api/worlds/${id}/remix`, 'kim')
    expect(own.status).toBe(201)
    expect(
      ((await call('GET', '/api/worlds')).body.worlds ?? []).find((w) => w.id === id),
    ).toMatchObject({ remixes: 1 })
    const full = await call('POST', `/api/worlds/${id}/remix`, 'kim')
    expect(full.status).toBe(409)
    expect(full.body.error).toBe('world_limit')
  })

  it("names the source's published version in a remix's credit, and keeps it when the source moves on", async () => {
    const { call } = await setup(3)
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon base' })).body.id)
    expect(
      (await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).body.version,
    ).toBe(1)
    const first = await call('POST', `/api/worlds/${id}/remix`, 'lee')
    expect(first.body.remixed_from).toEqual({
      id,
      title: 'Moon base',
      owner: 'kim',
      url: `/worlds/${id}`,
      version: 1,
    })
    const firstId = String(first.body.id)

    // The owner saves while published: version 2. A new remix credits 2, the first one still says 1.
    const map = await call('GET', `/api/worlds/${id}/map`, 'kim')
    const next: MapFileV2 = { ...starterCreatorMap(), spawn: [5, 1, 5] }
    await call('PUT', `/api/worlds/${id}/map`, 'kim', next, { 'if-match': map.etag ?? '' })
    expect((await call('GET', `/api/worlds/${id}`)).body.version).toBe(2)
    const second = await call('POST', `/api/worlds/${id}/remix`, 'lee')
    expect(second.body.remixed_from).toMatchObject({ id, version: 2 })
    expect((await call('GET', `/api/worlds/${firstId}`, 'lee')).body.remixed_from).toMatchObject({
      id,
      version: 1,
    })

    // The owner's copy of a world taken back to a draft and changed names no version: that map was never published.
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })
    const draft = await call('GET', `/api/worlds/${id}/map`, 'kim')
    const changed: MapFileV2 = { ...next, spawn: [3, 1, 3] }
    await call('PUT', `/api/worlds/${id}/map`, 'kim', changed, { 'if-match': draft.etag ?? '' })
    const own = await call('POST', `/api/worlds/${id}/remix`, 'kim')
    expect(own.status).toBe(201)
    expect(own.body.remixed_from).toMatchObject({ id, version: null })
  })

  it('lets a signed-in person make, save, publish and delete a world; staff take one down', async () => {
    const { call, calls } = await setup()
    expect((await call('POST', '/api/worlds', undefined, { title: 'x' })).status).toBe(401)
    expect((await call('POST', '/api/worlds', 'guest', { title: 'x' })).status).toBe(401)
    expect((await call('POST', '/api/worlds', 'kim', { title: '   ' })).status).toBe(422)

    const made = await call('POST', '/api/worlds', 'kim', {
      title: 'Moon base',
      summary: 'Low gravity vibes',
    })
    expect(made.status).toBe(201)
    const id = String(made.body.id)
    expect(made.body).toMatchObject({
      status: 'draft',
      edit_url: `/editor?world=${id}`,
      play_url: `/play?world=${id}`,
    })

    // A draft is the owner's (and staff's) only.
    expect((await call('GET', '/api/worlds')).body.worlds).toEqual([])
    expect((await call('GET', `/api/worlds/${id}`)).status).toBe(404)
    expect((await call('GET', `/api/worlds/${id}`, 'lee')).status).toBe(404)
    expect((await call('GET', `/api/worlds/${id}`, 'staff')).status).toBe(200)
    const map = await call('GET', `/api/worlds/${id}/map`, 'kim')
    expect(map.status).toBe(200)
    expect(map.etag).toMatch(/^"[0-9a-f]{24}"$/)

    // Saves: creator limits, If-Match, owner only.
    const uploads: MapFileV2 = {
      ...emptyMapV2(),
      textures: [{ name: 'photo', url: '/map-assets/a.png' }],
    }
    const refused = await call('PUT', `/api/worlds/${id}/map`, 'kim', uploads)
    expect(refused.status).toBe(422)
    expect(refused.body.issues?.some((i) => i.startsWith('textures:'))).toBe(true)
    const next: MapFileV2 = { ...starterCreatorMap(), spawn: [2, 1, 2] }
    const saved = await call('PUT', `/api/worlds/${id}/map`, 'kim', next, {
      'if-match': `W/${map.etag ?? ''}`,
    })
    expect(saved.status).toBe(200)
    expect(calls.applied).toEqual([id])
    expect(
      (await call('PUT', `/api/worlds/${id}/map`, 'kim', next, { 'if-match': map.etag ?? '' }))
        .status,
    ).toBe(409)
    expect((await call('PUT', `/api/worlds/${id}/map`, 'lee', next)).status).toBe(404)
    expect((await call('PUT', `/api/worlds/${id}/map`, 'staff', next)).status).toBe(404)

    // Publishing lists it for everyone, without the owner's fields.
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'hidden' })).status).toBe(403)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(
      200,
    )
    expect(calls.changed).toEqual([`${id}:published`])
    // The first publication is an event (Quest's "Publish a creator world"); publishing again is not.
    expect(calls.events.map((e) => e.event_type)).toEqual(['games.world.published'])
    const published = calls.events[0] as EventInput & { payload: Record<string, unknown> }
    expect(published.payload).toMatchObject({
      world: id,
      owner: { type: 'user', id: KIM },
      title: 'Moon base',
      url: `https://openvibe.games/play?world=${id}`,
    })
    expect(validate('games.world.published@1', published.payload)).toMatchObject({ valid: true })
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'draft' })).status).toBe(200)
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(
      200,
    )
    expect(calls.events).toHaveLength(1)
    const listed = (await call('GET', '/api/worlds')).body.worlds ?? []
    expect(listed.map((w) => w.id)).toEqual([id])
    expect(listed[0]).toMatchObject({
      title: 'Moon base',
      owner: 'kim',
      summary: 'Low gravity vibes',
    })
    expect(listed[0]).not.toHaveProperty('status')
    expect((await call('GET', `/api/worlds/${id}/map`)).status).toBe(200)

    // Staff take it down; the owner cannot put it back, nor can staff edit its title.
    expect((await call('PATCH', `/api/worlds/${id}`, 'staff', { title: 'Mine now' })).status).toBe(
      403,
    )
    expect((await call('PATCH', `/api/worlds/${id}`, 'staff', { status: 'hidden' })).status).toBe(
      200,
    )
    expect(calls.events.at(-1)).toMatchObject({
      event_type: 'games.moderation.action',
      payload: { action: 'world.hidden', target: { type: 'world', id, owner_subject: KIM } },
    })
    expect((await call('GET', '/api/worlds')).body.worlds).toEqual([])
    expect((await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })).status).toBe(
      403,
    )
    expect((await call('GET', '/api/worlds/mine', 'staff')).body).toMatchObject({ staff: true })

    // Limits: two per person here.
    expect((await call('POST', '/api/worlds', 'kim', { title: 'Two' })).status).toBe(201)
    expect((await call('POST', '/api/worlds', 'kim', { title: 'Three' })).status).toBe(409)
    expect(((await call('GET', '/api/worlds/mine', 'kim')).body.worlds ?? []).length).toBe(2)

    expect((await call('DELETE', `/api/worlds/${id}`, 'lee')).status).toBe(404)
    expect((await call('DELETE', `/api/worlds/${id}`, 'kim')).status).toBe(204)
    expect(calls.removed).toEqual([id])
    // The owner deleting is not moderation; games staff deleting someone else's world is.
    expect(calls.events.filter((e) => e.event_type === 'games.moderation.action')).toHaveLength(1)
    const other = String((await call('POST', '/api/worlds', 'lee', { title: 'Lee world' })).body.id)
    expect((await call('DELETE', `/api/worlds/${other}`, 'staff')).status).toBe(204)
    expect(calls.events.at(-1)).toMatchObject({
      event_type: 'games.moderation.action',
      actor: { type: 'user', id: STAFF },
      payload: {
        action: 'world.deleted',
        target: { type: 'world', id: other, owner_subject: LEE },
      },
    })
    expect((await call('GET', `/api/worlds/${id}`, 'kim')).status).toBe(404)
    expect((await call('GET', '/api/worlds/not-an-id')).status).toBe(404)
  })

  it('tells the owner alone about a script the sandbox turned off, and says when it could not check', async () => {
    const { call, store } = await setup()
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    const bad = {
      format: 'games-quickjs@1',
      id: 'counter',
      version: '1.0.0',
      entry: 'counter.js',
      hooks: ['onTick'],
      source: 'function onTick() { for (;;) {} }',
    }
    expect((await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [bad] })).status).toBe(200)
    await store.recordScriptStop(
      id,
      {
        scriptId: 'counter',
        scriptVersion: '1.0.0',
        fingerprint: scriptFingerprint(bad),
        reason: 'cpu',
      },
      Date.parse('2026-12-31T10:00:00Z'),
    )
    expect((await call('GET', '/api/worlds/mine', 'kim')).body.stopped_scripts).toEqual({
      [id]: [
        {
          script: 'counter',
          version: '1.0.0',
          reason: 'cpu',
          stopped_at: '2026-12-31T10:00:00.000Z',
          restore_version: null,
          scripts_revision: scriptsRevision(await store.scripts(id)),
        },
      ],
    })
    // An editor on the world's team sees the world, not its owner's stops; nobody else sees them at all.
    const invite = await call('POST', `/api/worlds/${id}/invite`, 'kim')
    expect((await call('POST', '/api/worlds/join', 'lee', { token: invite.body.token })).status).toBe(200)
    const lee = await call('GET', '/api/worlds/mine', 'lee')
    expect(lee.body.team).toHaveLength(1)
    expect(lee.body.stopped_scripts).toEqual({})
  })

  it("refuses the card's put-back once the world's scripts were saved since the card was drawn", async () => {
    const { call, store } = await setup()
    const id = String((await call('POST', '/api/worlds', 'kim', { title: 'Moon' })).body.id)
    const script = (source: string) => ({
      format: 'games-quickjs@1',
      id: 'counter',
      version: '1.0.0',
      entry: 'counter.js',
      hooks: ['onTick'],
      source,
    })
    const good = script('function onTick() {}')
    const bad = script('function onTick() { for (;;) {} }')
    await call('PATCH', `/api/worlds/${id}`, 'kim', { status: 'published' })
    await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [good] })
    await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [bad] })
    await store.recordScriptStop(
      id,
      { scriptId: 'counter', scriptVersion: '1.0.0', fingerprint: scriptFingerprint(bad), reason: 'cpu' },
      5,
    )
    // The card, as /worlds draws it: version 2 to put back.
    const mine = await call('GET', '/api/worlds/mine', 'kim')
    const card = (mine.body.worlds as { id: string; revision: string }[]).find((w) => w.id === id)
    const stops = mine.body.stopped_scripts as Record<string, { restore_version: number; scripts_revision: string }[]>
    const seen = stops[id]?.[0]
    expect(seen?.restore_version).toBe(2)
    // The owner fixes the script in another tab; the map is the same, so its revision is too.
    const fix = script('function onTick() { let n = 1 }')
    expect((await call('PUT', `/api/worlds/${id}/scripts`, 'kim', { scripts: [fix] })).status).toBe(200)
    const headers = { 'if-match': String(card?.revision), 'if-scripts-match': String(seen?.scripts_revision) }
    const stale = await call('POST', `/api/worlds/${id}/versions/2/restore`, 'kim', undefined, headers)
    expect(stale.status).toBe(409)
    expect(stale.body.error).toBe('stale_revision')
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([fix])
    // Drawn again with the scripts the world has now, the put-back goes through.
    const again = await call('POST', `/api/worlds/${id}/versions/2/restore`, 'kim', undefined, {
      ...headers,
      'if-scripts-match': scriptsRevision(await store.scripts(id)),
    })
    expect(again.status).toBe(200)
    expect((await call('GET', `/api/worlds/${id}/scripts`, 'kim')).body.scripts).toEqual([good])
  })

  it('answers null, not none, when the stops cannot be read', async () => {
    const { call } = await setup(2, undefined, (base) => ({
      ...base,
      scriptStops: async () => {
        throw new Error('database away')
      },
    }))
    await call('POST', '/api/worlds', 'kim', { title: 'Moon' })
    const mine = await call('GET', '/api/worlds/mine', 'kim')
    expect(mine.status).toBe(200)
    expect(mine.body.worlds).toHaveLength(1)
    expect(mine.body.stopped_scripts).toBeNull()
  })
})
