// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'leaderboards.ts'), 'utf8')
const html = readFileSync(join(here, '../../leaderboards.html'), 'utf8')

test('the leaderboard intro follows the selected period', () => {
  expect(source).toContain('const boardSummary = t.summary')
  expect(source).toContain("replace(/\\bweek['’]s\\b/i, 'all-time')")
})

const TITLES = {
  titles: [
    {
      id: 'salvage-rush',
      name: 'Salvage Rush',
      boards: [{ id: 'best', name: 'Best round', kind: 'best' }],
    },
    {
      id: 'vibe-heroes',
      name: 'Vibe Heroes',
      boards: [{ id: 'stage', name: 'Furthest stage', kind: 'best' }],
    },
  ],
}
const WINTER = { id: 'winter-2027', first: '2027-01-01', last: '2027-03-31' }
const board = (name: string, extra: Record<string, unknown> = {}) => ({
  title: 'salvage-rush',
  board: 'best',
  kind: 'best',
  period: 'all',
  page: 1,
  pages: 1,
  total: 1,
  entries: [{ rank: 1, name, score: 9, signed_in: true }],
  ...extra,
})
const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  )
const never = () => new Promise<Response>(() => {})

/** Opens the real page at `search` with a fetch that answers by path; returns every URL it was asked for. */
async function open(search: string, answer: (url: URL) => Promise<Response>) {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'https://openvibe.games')
      calls.push(url.pathname + url.search)
      if (url.pathname === '/api/v1/play/titles') return json(TITLES)
      return answer(url)
    }),
  )
  history.replaceState(null, '', `/leaderboards${search}`)
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!
  vi.resetModules()
  await import('./leaderboards.js')
  await settle()
  return calls
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const $ = (id: string) => document.getElementById(id)!
const sideButton = (side: string) =>
  $('season-tabs').querySelector<HTMLButtonElement>(`button[data-side="${side}"]`)!
const rows = () => [...$('entries').querySelectorAll('.name')].map((n) => n.firstChild?.textContent)

describe('the season tabs', () => {
  afterEach(() => vi.unstubAllGlobals())

  test('stay hidden without a season, and the board reads as before', async () => {
    const calls = await open('?game=salvage-rush', (url) =>
      url.pathname === '/api/v1/play/season' ? json({ season: null }) : json(board('Kim')),
    )
    expect($('season-tabs').hidden).toBe(true)
    expect($('period-tabs').hidden).toBe(false)
    expect(calls).toContain('/api/v1/play/titles/salvage-rush/boards/best?period=all&page=1')
    expect(calls.some((c) => c.includes('season='))).toBe(false)
    expect(rows()).toEqual(['Kim'])
  })

  test('show how many players each side counts, and a pick reads that side under the season the board names', async () => {
    const calls = await open('?game=salvage-rush', (url) => {
      if (url.pathname === '/api/v1/play/season')
        return json({ season: WINTER, counts: { in: 3, out: 1 } })
      if (url.searchParams.get('season') === 'in')
        return json(
          board('Lee', {
            side: 'in',
            season: { id: 'spring-2027', first: '2027-04-01', last: '2027-06-30' },
          }),
        )
      return json(board('Kim'))
    })
    expect($('season-tabs').hidden).toBe(false)
    expect(sideButton('in').textContent).toBe('This season · 3 players')
    expect(sideButton('out').textContent).toBe('Outside the season · 1 player')
    sideButton('in').click()
    await settle()
    expect(calls).toContain('/api/v1/play/titles/salvage-rush/boards/best?season=in&page=1')
    expect(location.search).toBe('?game=salvage-rush&board=best&season=in')
    expect(sideButton('in').getAttribute('aria-pressed')).toBe('true')
    expect(sideButton('').getAttribute('aria-pressed')).toBe('false')
    expect($('period-tabs').hidden).toBe(true)
    expect(rows()).toEqual(['Lee'])
    // The intro names the season the rows were counted for, not the one read separately.
    expect($('lede').textContent).toBe(
      'Season spring-2027, 2027-04-01 to 2027-06-30 (UTC). Only scores from this season.',
    )
  })

  test('never hold up the board while the season is still being read', async () => {
    await open('?game=salvage-rush', (url) =>
      url.pathname === '/api/v1/play/season' ? never() : json(board('Kim')),
    )
    expect(rows()).toEqual(['Kim'])
    expect($('status').textContent).toBe('')
    expect($('season-tabs').getAttribute('aria-busy')).toBe('true')
  })

  test('keep a season link on its side when the season cannot be read, and never show every score instead', async () => {
    const calls = await open('?game=salvage-rush&season=in', () =>
      json({ error: 'play_unavailable' }, 503),
    )
    expect($('season-tabs').hidden).toBe(false)
    expect(calls.filter((c) => c.includes('/boards/'))).toEqual([
      '/api/v1/play/titles/salvage-rush/boards/best?season=in&page=1',
    ])
    expect($('status').textContent).toBe(
      'The season board is unavailable right now. Try again in a minute.',
    )
    expect(location.search).toContain('season=in')
    expect(rows()).toEqual([])
  })

  test('never draw the unsplit board under a season tab when the server ignores ?season= (the previous release)', async () => {
    let seasonBoards = true
    await open('?game=salvage-rush', (url) => {
      if (url.pathname === '/api/v1/play/season')
        return json({ season: WINTER, counts: { in: 3, out: 1 } })
      // The previous release has no season boards: it answers every score, without a side or a season.
      if (url.searchParams.get('season') && seasonBoards)
        return json(board('Lee', { side: url.searchParams.get('season'), season: WINTER }))
      return json(board('Kim'))
    })
    sideButton('in').click()
    await settle()
    expect(rows()).toEqual(['Lee'])
    // The server is rolled back while the page stays open; the next read of a side gets every score.
    seasonBoards = false
    sideButton('out').click()
    await settle()
    expect(rows()).toEqual([])
    expect($('status').textContent).toBe(
      'The season board is unavailable right now. Try again in a minute.',
    )
    expect($('lede').textContent).toBe('Only scores from outside the season.')
  })

  test('drop a late season answer for the game the person already left', async () => {
    let answerRush!: (r: Response) => void
    await open('?game=salvage-rush', (url) => {
      if (url.pathname !== '/api/v1/play/season') return json(board('Kim'))
      if (url.searchParams.get('title') === 'salvage-rush')
        return new Promise<Response>((r) => (answerRush = r))
      return json({ season: WINTER, counts: null })
    })
    ;[...$('game-tabs').querySelectorAll('button')]
      .find((b) => b.textContent === 'Vibe Heroes')!
      .click()
    await settle()
    answerRush(
      new Response(JSON.stringify({ season: WINTER, counts: { in: 3, out: 1 } }), { status: 200 }),
    )
    await settle()
    expect($('season-tabs').hidden).toBe(true)
    expect(sideButton('in').textContent).toBe('This season')
  })
})
