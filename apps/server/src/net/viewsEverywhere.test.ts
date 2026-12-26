import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import type { CreatorWorld } from '@openvibe/persistence'
import { renderHome, type HomeData } from './portalHome.js'
import { worldPageHtml } from '../worlds/worldPage.js'
import { worldViewRef } from '../worlds/views.js'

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
const countPlaces = (html: string): number => (html.match(/data-ov-view-count/g) ?? []).length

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
    expect(worldViewRef(world('wk3j9x0a2bq', 'published'))).toBe('games:world:wk3j9x0a2bq')
    expect(worldViewRef(world('wk3j9x0a2bq', 'draft'))).toBeNull()
    expect(worldViewRef(world('wk3j9x0a2bq', 'hidden'))).toBeNull()
    expect(worldViewRef(world('w"><script>', 'published'))).toBeNull()
  })
})

describe('the home page world cards', () => {
  const data = (worlds: CreatorWorld[]): HomeData => ({
    online: { scraplandia: 0, salvageRush: 0, worlds: 0 },
    titles: [],
    boards: { haulWeek: [], haulAll: [], rushWeek: [], rushAll: [] },
    heroes: [],
    worlds,
    steam: null,
  })
  const cards = (html: string) => html.match(/<li class="world-card"[\s\S]*?<\/li>/g) ?? []

  it("carry a published world's ref and its count at the end of the meta line, by the author and the time", () => {
    const [card] = cards(renderHome(data([world('wpublic0001', 'published')]), 10_000).sections)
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
})

describe("a creator world's page", () => {
  it('counts a published world as opened and shows its views with the visits', () => {
    const html = worldPageHtml(world('wpublic0001', 'published'), 'https://openvibe.games', shell)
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
