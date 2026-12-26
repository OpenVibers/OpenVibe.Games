// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'

/**
 * /worlds draws its cards in the browser from /api/worlds: a published world's card carries the ref the server names
 * (`views_ref`) and one count place in its stats line; your own list shows the number on the count alone, so your own
 * looks are no views; a draft carries neither.
 */
const here = dirname(fileURLToPath(import.meta.url))
const html = readFileSync(join(here, '../../worlds.html'), 'utf8')

const base = {
  summary: '',
  owner: 'kim',
  plays: 3,
  online: 0,
  published_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
}
const PUBLIC = {
  ...base,
  id: 'wpublic0001',
  title: 'Moon',
  play_url: '/play?world=wpublic0001',
  views_ref: 'games:world:wpublic0001',
}
const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
  )

async function open(mine: unknown[] | null) {
  if (mine) localStorage.setItem('ovg_sso', 'token')
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'https://openvibe.games')
      if (url.pathname === '/api/worlds/mine')
        return json({ worlds: mine, team: [], max: 5, staff: false })
      if (url.pathname === '/api/worlds') return json({ worlds: [PUBLIC], more: false })
      return json({ assets: [], more: false })
    }),
  )
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!
  vi.resetModules()
  await import('./worlds.js')
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}
const cards = (id: string) => [...document.getElementById(id)!.querySelectorAll('article.card')]

describe('views on the creator worlds list', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  test("a published world's card carries its ref and one count place in its stats line", async () => {
    await open(null)
    const [card] = cards('published')
    expect(card?.getAttribute('data-ov-view')).toBe('games:world:wpublic0001')
    const places = card!.querySelectorAll('[data-ov-view-count]')
    expect(places).toHaveLength(1)
    expect(places[0]!.parentElement?.className).toBe('stats')
    expect(places[0]!.getAttribute('data-ov-view-count')).toBe('')
  })

  test('your own published world shows its count without counting your looks; a draft says nothing', async () => {
    await open([
      { ...PUBLIC, status: 'published', edit_url: '/editor?world=wpublic0001' },
      {
        ...base,
        id: 'wdraft00001',
        title: 'Draft',
        status: 'draft',
        play_url: '/play?world=wdraft00001',
        views_ref: null,
      },
      // An answer that names a ref for a draft (an older or a wrong server) is not believed.
      {
        ...base,
        id: 'wdraft00002',
        title: 'Odd',
        status: 'draft',
        play_url: '/play?world=wdraft00002',
        views_ref: 'games:world:wdraft00002',
      },
    ])
    const [own, draft, odd] = cards('mine')
    expect(own?.hasAttribute('data-ov-view')).toBe(false)
    expect(
      own?.querySelector('.stats [data-ov-view-count]')?.getAttribute('data-ov-view-count'),
    ).toBe('games:world:wpublic0001')
    for (const card of [draft, odd]) {
      expect(card?.hasAttribute('data-ov-view')).toBe(false)
      expect(card?.querySelector('[data-ov-view-count]')).toBeNull()
    }
  })
})
