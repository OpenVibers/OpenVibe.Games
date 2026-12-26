import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import type { CreatorWorld, CreatorWorldStore } from '@openvibe/persistence'
import {
  createPortalHome,
  gatherHome,
  renderHome,
  type HomeData,
  type HomeSources,
} from './portalHome.js'
import { createWorldPage, worldPageHtml } from '../worlds/worldPage.js'
import type { WorldSharing } from '../worlds/sharing.js'
import { createWorldAudiences, everyonesWorlds, worldViewRef } from '../worlds/views.js'
import { openTestDb } from '@openvibe/persistence/testing'

/**
 * Views on everything (the owner, 12-25: "add the views feature to everything else … so we can see how many
 * engagement"): every game card and every creator world's card and page carries its one ref and the place for its count,
 * through openvibe-shared's ov-views.js. A world that is not everyone's (a draft, one taken down) carries neither.
 */
const client = fileURLToPath(new URL('../../../client/', import.meta.url))
const portal = readFileSync(`${client}index.html`, 'utf8')
const openScript = readFileSync(`${client}public/views-open.js`, 'utf8')
const shell = createRequire(import.meta.url)('openvibe-shared/shell') as {
  page(o: Record<string, unknown>): string
}

const world = (
  id: string,
  status: CreatorWorld['status'],
  extra: Partial<CreatorWorld> = {},
): CreatorWorld => ({
  id,
  ownerSubject: 'usr_01J0000000000000000000000K',
  ownerName: 'kim',
  title: `World ${id}`,
  summary: 'A floating island',
  status,
  revision: 'r1',
  plays: 12,
  createdAt: 1,
  updatedAt: 2,
  publishedAt: status === 'published' ? 2 : null,
  remixedFrom: null,
  remixes: 0,
  view: '3d',
  version: 1,
  ...extra,
})

/** Each home game card's markup, from its opening tag to the next card or the end of the grid. */
function gameCards(html: string): string[] {
  const grid = /<section class="games"[\s\S]*?<\/section>/.exec(html)?.[0] ?? ''
  return grid
    .split(/(?=<div class="game-card)/)
    .filter((c) => c.startsWith('<div class="game-card'))
}
/** The elements that carry a count place (an attribute in a tag, not the stylesheet's selector for it). */
const countPlaces = (html: string): number =>
  (html.match(/<[a-z][^<>]*\sdata-ov-view-count[\s=>]/g) ?? []).length

describe('the home page game cards', () => {
  it('name each game once and keep one place for its views beside the badge', () => {
    const byRef = new Map<string, string>()
    for (const card of gameCards(portal)) {
      const ref = /^<div class="game-card[^"]*"(?: data-ov-view="([^"]+)")?>/.exec(card)?.[1]
      if (ref) byRef.set(ref, card)
    }
    expect([...byRef.keys()]).toEqual([
      'games:game:scraplandia',
      'games:game:salvage-rush',
      'games:game:vibe-heroes',
    ])
    for (const card of byRef.values()) {
      expect(countPlaces(card)).toBe(1)
      expect(card).toMatch(
        /<div class="game-meta"><span class="badge live">[^<]+<\/span><span data-ov-view-count><\/span><\/div>/,
      )
    }
  })

  it('leave the doors that are not one game (creator worlds, Steam lists) without a ref or a count', () => {
    const doors = gameCards(portal).filter((c) => !c.includes('data-ov-view='))
    expect(doors.map((c) => /<h3>([^<]+)<\/h3>/.exec(c)?.[1])).toEqual([
      'Creator worlds',
      'On Steam right now',
    ])
    for (const card of doors) expect(countPlaces(card)).toBe(0)
  })
})

describe("a creator world's views ref", () => {
  it('is games:world:<id> for a published world and none for a draft, a taken-down world or a bad id', () => {
    expect(worldViewRef(world('wk3j9x0a2bq', 'published'), 'public')).toBe(
      'games:world:wk3j9x0a2bq',
    )
    expect(worldViewRef(world('wk3j9x0a2bq', 'draft'), 'public')).toBeNull()
    expect(worldViewRef(world('wk3j9x0a2bq', 'hidden'), 'public')).toBeNull()
    expect(worldViewRef(world('w"><script>', 'published'), 'public')).toBeNull()
  })

  it('is none for a published world whose owner narrowed its Share sheet, or whose audience is not known', () => {
    for (const audience of ['private', 'people', 'link', null] as const)
      expect(worldViewRef(world('wk3j9x0a2bq', 'published'), audience)).toBeNull()
  })

  it("names only the published worlds the share rows still give to everyone, and none when they can't be read", async () => {
    const worlds = [
      world('wpublic0001', 'published'),
      world('wonlyme0001', 'published'),
      world('wdraft00001', 'draft'),
    ]
    const asked: string[][] = []
    const sharing = {
      publicIds: async (ws: readonly Pick<CreatorWorld, 'id' | 'status'>[]) => {
        asked.push(ws.map((w) => w.id))
        return new Set(['wpublic0001'])
      },
    }
    expect([...(await everyonesWorlds(worlds, sharing))]).toEqual(['wpublic0001'])
    expect(asked).toEqual([['wpublic0001', 'wonlyme0001']])
    const down = { publicIds: async () => Promise.reject(new Error('database down')) }
    expect([...(await everyonesWorlds(worlds, down))]).toEqual([])
    // No reader, no known audiences: nothing is counted (a published status alone never makes a world public).
    expect([...(await everyonesWorlds(worlds, null))]).toEqual([])
    expect([...(await everyonesWorlds(worlds))]).toEqual([])
  })
})

describe('the home page world cards', () => {
  const data = (worlds: CreatorWorld[], everyone = worlds.map((w) => w.id)): HomeData => ({
    online: { scraplandia: 0, salvageRush: 0, worlds: 0 },
    titles: [],
    boards: { haulWeek: [], haulAll: [], rushWeek: [], rushAll: [] },
    heroes: [],
    worlds,
    everyone: new Set(everyone),
    steam: null,
  })
  const cards = (html: string) => html.match(/<li class="world-card"[\s\S]*?<\/li>/g) ?? []

  it("carry a published world's ref and its count at the end of the meta line, by the author and the time", () => {
    // Three hours after it was published ("3 hours ago"; ten seconds would read "just now").
    const [card] = cards(
      renderHome(data([world('wpublic0001', 'published')]), 3 * 3_600_000).sections,
    )
    expect(card).toContain('<li class="world-card" data-ov-view="games:world:wpublic0001">')
    expect(card).toMatch(
      /<span class="world-meta">by kim · 12 visits · [^<]+ ago <span data-ov-view-count><\/span><\/span>/,
    )
    expect(countPlaces(card ?? '')).toBe(1)
  })

  it('give a world that is not published neither', () => {
    const [card] = cards(renderHome(data([world('wdraft00001', 'draft')]), 10_000).sections)
    expect(card).toBeDefined()
    expect(card).not.toContain('data-ov-view')
  })

  it('give a published world its owner set to Only me neither, nor any card when the audiences are not known', () => {
    const both = [world('wpublic0001', 'published'), world('wonlyme0001', 'published')]
    const [open, narrowed] = cards(renderHome(data(both, ['wpublic0001']), 10_000).sections)
    expect(open).toContain('data-ov-view="games:world:wpublic0001"')
    expect(narrowed).toContain('/worlds/wonlyme0001')
    expect(narrowed).not.toContain('data-ov-view')
    const unknown = { ...data(both) }
    delete unknown.everyone
    for (const card of cards(renderHome(unknown, 10_000).sections))
      expect(card).not.toContain('data-ov-view')
  })

  it('are gathered with the share audiences of the worlds read, and a failed read counts none', async () => {
    const both = [world('wpublic0001', 'published'), world('wonlyme0001', 'published')]
    const src = (everyone: HomeSources['everyone']): HomeSources => ({
      online: () => ({ scraplandia: 0, salvageRush: 0, worlds: 0 }),
      titles: async () => [],
      board: async () => [],
      heroes: async () => [],
      worlds: async () => both,
      ...(everyone ? { everyone } : {}),
      steam: async () => ({ top: [], sale: [], new: [], observed_at: null }) as never,
    })
    const read = await gatherHome(
      src(async (ws) => new Set(ws.filter((w) => w.id === 'wpublic0001').map((w) => w.id))),
    )
    expect([...(read.everyone ?? [])]).toEqual(['wpublic0001'])
    expect([
      ...((await gatherHome(src(async () => Promise.reject(new Error('down'))))).everyone ?? []),
    ]).toEqual([])
    expect([...((await gatherHome(src(undefined))).everyone ?? [])]).toEqual([])
  })
})

describe('the home page cache', () => {
  const homeSrc = (worlds: CreatorWorld[], everyone: () => string[] | 'down'): HomeSources => ({
    online: () => ({ scraplandia: 0, salvageRush: 0, worlds: 0 }),
    titles: async () => [],
    board: async () => [],
    heroes: async () => [],
    worlds: async () => worlds,
    everyone: async (ws) => {
      const ids = everyone()
      if (ids === 'down') throw new Error('database down')
      return new Set(ws.map((w) => w.id).filter((id) => ids.includes(id)))
    },
    steam: async () => ({ top: [], sale: [], new: [], observed_at: null }) as never,
  })
  const REF = 'data-ov-view="games:world:wpublic0001"'

  it("drops a card's ref the moment its owner sets Only me, in the fresh copy and the old one served while it rebuilds", async () => {
    let now = 1_000_000
    let everyone: string[] | 'down' = ['wpublic0001']
    const home = createPortalHome(
      homeSrc([world('wpublic0001', 'published')], () => everyone),
      {
        now: () => now,
      },
    )
    expect((await home()).sections).toContain(REF)
    // Only me, one second later: the cached build is a few seconds old and still fresh.
    everyone = []
    now += 1_000
    const soon = (await home()).sections
    expect(soon).toContain('/worlds/wpublic0001')
    expect(soon).not.toContain(REF)
    // Ten minutes later the first request gets the old build while a new one runs: it carries no ref either.
    now += 600_000
    expect((await home()).sections).not.toContain(REF)
    // Everyone again: counted again; a read that fails names none.
    everyone = ['wpublic0001']
    expect((await home()).sections).toContain(REF)
    everyone = 'down'
    expect((await home()).sections).not.toContain(REF)
  })
})

describe("a creator world's page", () => {
  it('counts a published world as opened and shows its views with the visits', () => {
    const html = worldPageHtml(
      world('wpublic0001', 'published'),
      'https://openvibe.games',
      shell,
      undefined,
      {
        audience: 'public',
      },
    )
    expect(html).toContain(
      '<main id="main" class="world" data-ov-view-open="games:world:wpublic0001">',
    )
    expect(html).toContain(
      '<p class="stats">12 visits · version 1 <span data-ov-view-count="games:world:wpublic0001"></span></p>',
    )
    expect(html).toMatch(
      /<script src="\/shared\/ov-views\.js\?v=[0-9a-f]+" defer><\/script>\n<script src="\/views-open\.js" defer><\/script>/,
    )
    expect(countPlaces(html)).toBe(1)
  })

  it('says nothing and opens nothing for a draft its owner shared to test', () => {
    const html = worldPageHtml(
      world('wdraft00001', 'draft'),
      'https://openvibe.games',
      shell,
      undefined,
      { draft: true },
    )
    expect(html).toContain('<main id="main" class="world">')
    expect(html).not.toContain('data-ov-view')
    expect(html).not.toContain('ov-views.js')
    expect(html).not.toContain('views-open.js')
  })

  it('opens nothing for a published world whose audience is not Everyone, or is not given', () => {
    for (const options of [{ audience: 'private' as const }, { audience: 'people' as const }, {}]) {
      const html = worldPageHtml(
        world('wonlyme0001', 'published'),
        'https://openvibe.games',
        shell,
        undefined,
        options,
      )
      expect(html).not.toContain('data-ov-view')
      expect(html).not.toContain('views-open.js')
    }
  })
})

describe('GET /worlds/<id>', () => {
  let server: Server | null = null
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = null
  })

  const worlds = new Map([
    ['wpublic0001', world('wpublic0001', 'published')],
    ['wonlyme0001', world('wonlyme0001', 'published')],
    ['wpeople0001', world('wpeople0001', 'published')],
    ['wbylink0001', world('wbylink0001', 'published')],
  ])
  const store = {
    get: async (wid: string) => worlds.get(wid) ?? null,
  } as unknown as CreatorWorldStore

  /** Serves the page once with `opts` (createWorldPage's) and returns what the visitor got. */
  async function serve(
    id: string,
    opts: Partial<Parameters<typeof createWorldPage>[0]>,
  ): Promise<{ status: number; cache: string | null; html: string }> {
    const handler = createWorldPage({ store, siteUrl: 'https://openvibe.games', ...opts })
    server = createServer((req, res) => {
      if (!handler(req, res)) {
        res.writeHead(404)
        res.end()
      }
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    const resp = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/worlds/${id}`,
    )
    const out = {
      status: resp.status,
      cache: resp.headers.get('cache-control'),
      html: await resp.text(),
    }
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = null
    return out
  }

  /** Share rows: these worlds' audiences (or a read that fails), and who is signed in and on the list. */
  function sharing(
    audiences: Record<string, 'public' | 'link' | 'people' | 'private'> | 'down',
    viewer: { listed: boolean } | null = null,
  ): WorldSharing {
    return {
      audienceOf: async (w: Pick<CreatorWorld, 'id'> | null) => {
        if (audiences === 'down') throw new Error('database down')
        return (w && audiences[w.id]) ?? 'private'
      },
      publicIds: async () => {
        throw new Error('the page reads one audience')
      },
      viewerFromRequest: async () =>
        viewer
          ? { subject: { type: 'user', id: 'usr_01J0000000000000000000000K' }, staff: false }
          : null,
      canView: async () => !!viewer?.listed,
    } as unknown as WorldSharing
  }
  const rows = {
    wpublic0001: 'public',
    wonlyme0001: 'private',
    wpeople0001: 'people',
    wbylink0001: 'link',
  } as const

  it("opens a world that is everyone's for a signed-out visitor, and lets no cache keep a copy", async () => {
    const got = await serve('wpublic0001', { sharing: sharing(rows) })
    expect(got.status).toBe(200)
    expect(got.html).toContain('data-ov-view-open="games:world:wpublic0001"')
    // A cache asks again every time, so an Only me set a second later is not replayed for a minute.
    expect(got.cache).toBe('no-cache')
  })

  it('gives a signed-out visitor, or one not on its list, the 404 for a published world set to Only me or Specific people', async () => {
    for (const id of ['wonlyme0001', 'wpeople0001']) {
      for (const viewer of [null, { listed: false }]) {
        const got = await serve(id, { sharing: sharing(rows, viewer) })
        expect(got.status).toBe(404)
        expect(got.html).not.toContain('data-ov-view')
        expect(got.html).not.toContain(`World ${id}`)
      }
    }
  })

  it('shows such a world to its owner or the people on its list, uncounted, out of Search and never stored', async () => {
    for (const id of ['wonlyme0001', 'wpeople0001']) {
      const got = await serve(id, { sharing: sharing(rows, { listed: true }) })
      expect(got.status).toBe(200)
      expect(got.cache).toBe('private, no-store')
      expect(got.html).toContain(`World ${id}`)
      expect(got.html).toContain('noindex')
      expect(got.html).not.toContain('data-ov-view')
      expect(got.html).not.toContain('views-open.js')
    }
  })

  it('opens a world shared by link for anyone, without counting it', async () => {
    const got = await serve('wbylink0001', { sharing: sharing(rows) })
    expect(got.status).toBe(200)
    expect(got.html).not.toContain('data-ov-view')
    expect(got.html).not.toContain('ov-views.js')
  })

  it('serves nothing when the audience cannot be read', async () => {
    const got = await serve('wpublic0001', { sharing: sharing('down') })
    expect(got.status).toBe(503)
    expect(got.html).not.toContain('data-ov-view')
  })

  it("keeps the owner's stored Only me after a restart without the platform (no sharing client)", async () => {
    const db = await openTestDb()
    await db.exec(
      `INSERT INTO shares (service, kind, resource_id, owner_subject, audience)
       VALUES ('games', 'world', 'wonlyme0001', $1::jsonb, 'private')
       ON CONFLICT (service, kind, resource_id) DO UPDATE SET audience = 'private'`,
      [JSON.stringify({ type: 'user', id: 'usr_01J0000000000000000000000K' })],
    )
    const audiences = createWorldAudiences(db)
    expect(await audiences.audienceOf(worlds.get('wonlyme0001') ?? null)).toBe('private')
    expect([...(await everyonesWorlds([...worlds.values()], audiences))]).not.toContain(
      'wonlyme0001',
    )
    const narrowed = await serve('wonlyme0001', { audiences })
    expect(narrowed.status).toBe(404)
    expect(narrowed.html).not.toContain('data-ov-view')
    // A world with no row keeps its status as its audience.
    const open = await serve('wpublic0001', { audiences })
    expect(open.status).toBe(200)
    expect(open.html).toContain('data-ov-view-open="games:world:wpublic0001"')
  })
})

describe('views-open.js', () => {
  /** Runs the file in a page holding `mark` (or none) beside an OpenVibeViews that records each open. */
  function run(mark: string | null, times = 1, views: unknown = undefined) {
    const opened: unknown[] = []
    const win: Record<string, unknown> = {
      OpenVibeViews: views ?? { open: (ref: unknown) => opened.push(ref) },
    }
    const doc = {
      querySelector: (sel: string) =>
        sel === '[data-ov-view-open]' && mark !== null
          ? { getAttribute: (name: string) => (name === 'data-ov-view-open' ? mark : null) }
          : null,
    }
    for (let i = 0; i < times; i++) runInNewContext(openScript, { window: win, document: doc })
    return opened
  }

  it("opens the page's own item once, even when the file runs twice", () => {
    expect(run('games:world:wpublic0001', 2)).toEqual([
      { service: 'games', kind: 'world', id: 'wpublic0001' },
    ])
  })

  it('sends nothing without a mark, for a malformed one, or before ov-views.js is there', () => {
    expect(run(null)).toEqual([])
    expect(run('games:world:')).toEqual([])
    expect(run('games:world:a b')).toEqual([])
    expect(run('Games:world:wpublic0001')).toEqual([])
    expect(() => run('games:world:wpublic0001', 1, {})).not.toThrow()
  })
})
