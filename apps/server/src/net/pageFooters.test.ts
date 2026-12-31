import { existsSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import type { Db } from 'openvibe-sdk/db'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, test, vi } from 'vitest'
import { createAiMatchRoutes } from '../aiMatches/routes.js'
import { playMatch } from '../aiMatches/game.js'
import { EMPTY_FOOTER, GAME_FOOTER } from './footerSsr.js'
import { handleResultPage } from './resultPage.js'
import { sharedAssetsHandler } from './sharedAssets.js'

/**
 * The owner, 12-27: the page the server sends has the footer with every OpenVibe site in it. The round result page
 * and the AI-match pages are drawn by the server itself (no frame.js) and had no footer at all. Their real handlers,
 * a stand-in database, the real /shared/ files.
 */

const sharedRequire = createRequire(import.meta.url)
const SITES = (
  sharedRequire('openvibe-shared/crawlable') as {
    catalog: { sites: { id: string; url: string }[] }
  }
).catalog.sites

const ROUND = '0:1700000000000-12'
const MATCH = '0f0e0d0c-0b0a-4908-8706-050403020100'
let mode: 'ok' | 'fail' = 'ok'
let match: unknown = null

const db = {
  many: async () => {
    if (mode === 'fail') throw new Error('database down')
    return [
      {
        account_key: 'guest:aaa',
        player_name: 'Ada',
        score: 12,
        rank: 1,
        finished_at: 1,
        world_version: null,
      },
      {
        account_key: 'guest:bbb',
        player_name: 'Bo',
        score: 5,
        rank: 2,
        finished_at: 1,
        world_version: null,
      },
    ]
  },
  maybe: async () => {
    if (mode === 'fail') throw new Error('database down')
    return match
  },
} as unknown as Db

let server: Server
let port = 0

function get(path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, headers: { host: 'openvibe.games' } },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/** The page's one footer element, or '' when it has none or more than one. */
function footerOf(html: string): string {
  const open = html.indexOf('<footer id="ov-footer"')
  if (open < 0 || html.indexOf('<footer id="ov-footer"', open + 1) >= 0) return ''
  return html.slice(open, html.indexOf('</footer>', open) + '</footer>'.length)
}

beforeAll(async () => {
  const result = await playMatch(
    MATCH,
    [
      { provider: 'a', model: 'model-a' },
      { provider: 'b', model: 'model-b' },
    ] as Parameters<typeof playMatch>[1],
    1,
    async (_offer, prompt) => ({ text: prompt.split('Legal heroes:\n')[1]!.split(':')[0]! }),
  )
  match = { result, bench: { rounds: [], funRound: 'round-1', funEntries: ['e1', 'e2'] } }
  const shared = sharedAssetsHandler()
  const ai = createAiMatchRoutes(db, 'http://bench.invalid')
  server = createServer((req, res) => {
    if (shared(req, res)) return
    if (handleResultPage(req, res, { db, networkAuthUrl: null, site: 'https://openvibe.games' }))
      return
    if (ai(req, res)) return
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
})

const PAGES: [string, number, 'ok' | 'fail'][] = [
  [`/result/${encodeURIComponent(ROUND)}`, 200, 'ok'],
  [`/result/${encodeURIComponent(ROUND)}`, 503, 'fail'],
  [`/ai-matches/${MATCH}`, 200, 'ok'],
  [`/ai-matches/${MATCH}/fun`, 200, 'ok'],
  [`/ai-matches/${MATCH}/games/1`, 200, 'ok'],
  [`/ai-matches/${MATCH}/games/9`, 404, 'ok'],
  [`/ai-matches/${MATCH}`, 500, 'fail'],
]

describe('the round result and AI-match pages have the footer with every site in it', () => {
  it.each(PAGES)(
    '%s (%i): one printed footer, a link to each site, then footer.js takes it over',
    async (path, status, m) => {
      mode = m
      const r = await get(path)
      expect(r.status).toBe(status)
      const footer = footerOf(r.body)
      expect(footer).toContain('class="ovf" data-variant="full"')
      const missing = SITES.filter((s) => !footer.includes(`href="${s.url}"`)).map((s) => s.id)
      expect(missing).toEqual([])
      // Its stylesheet comes with it, content-addressed as /shared/ serves it.
      expect(r.body).toMatch(
        /<link id="ovf-css" rel="stylesheet" href="\/shared\/footer\.css\?v=[0-9a-f]{12}"><footer id="ov-footer"/,
      )
      // After the page's content, inside its body; footer.js starts on the same element with the same config.
      expect(r.body.indexOf('<footer id="ov-footer"')).toBeGreaterThan(r.body.indexOf('</main>'))
      expect(r.body.indexOf('</footer>')).toBeLessThan(r.body.indexOf('</body>'))
      expect(r.body).toContain('<script src="/shared/footer.js" defer></script>')
      expect(r.body).toContain(`var c = ${JSON.stringify(GAME_FOOTER)};`)
      expect(r.body).toContain('OpenVibeFooter.init(c)')
      mode = 'ok'
    },
  )

  it('the same page twice is the same page', async () => {
    const path = `/ai-matches/${MATCH}`
    expect((await get(path)).body).toBe((await get(path)).body)
  })

  it('a footer.ssr that throws leaves the empty element for the script, and the next page tries again', async () => {
    const footer = sharedRequire('openvibe-shared/footer') as { ssr: (c: unknown) => string }
    vi.resetModules()
    const spy = vi.spyOn(footer, 'ssr').mockImplementation(() => {
      throw new Error('broken')
    })
    try {
      const fresh = await import('./footerSsr.js')
      const failed = fresh.gameFooter()
      expect(failed.startsWith(EMPTY_FOOTER)).toBe(true)
      expect(failed).toContain('OpenVibeFooter.init(c)')
      spy.mockRestore()
      expect(footerOf(fresh.gameFooter())).toContain('data-ovf-site')
    } finally {
      spy.mockRestore()
    }
  })
})

function chromePath(): string | null {
  let bundled: string | null = null
  try {
    bundled = chromium.executablePath()
  } catch {
    bundled = null
  }
  for (const c of [process.env.CHROME_BIN, bundled, '/usr/bin/google-chrome', '/usr/bin/chromium'])
    if (c && existsSync(c)) return c
  return null
}
const chrome = chromePath()
const run = chrome ? test : test.skip

run(
  'at 390 and 1280, dark and light: the footer is on the screen, taken over, and nothing scrolls sideways',
  async () => {
    const browser = await chromium.launch({ executablePath: chrome!, args: ['--no-sandbox'] })
    try {
      for (const width of [390, 1280])
        for (const colorScheme of ['dark', 'light'] as const) {
          const ctx = await browser.newContext({
            viewport: { width, height: 844 },
            colorScheme,
            hasTouch: width === 390,
          })
          // Nothing leaves this machine: the Network's Frame and pulse are left unanswered.
          await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort())
          const page = await ctx.newPage()
          try {
            for (const path of [
              `/result/${encodeURIComponent(ROUND)}`,
              `/ai-matches/${MATCH}`,
              `/ai-matches/${MATCH}/fun`,
              `/ai-matches/${MATCH}/games/1`,
            ]) {
              await page.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: 'domcontentloaded' })
              await page.waitForFunction(
                `document.getElementById('ov-footer').hasAttribute('data-ovf-live')`,
                undefined,
                { timeout: 15_000 },
              )
              const seen = (await page.evaluate(`(() => {
                const f = document.getElementById('ov-footer')
                const r = f.getBoundingClientRect()
                return { overflow: document.documentElement.scrollWidth - innerWidth, footerWidth: Math.round(r.width), links: f.querySelectorAll('a[href]').length, count: document.querySelectorAll('#ov-footer').length }
              })()`)) as { overflow: number; footerWidth: number; links: number; count: number }
              expect({
                path,
                width,
                colorScheme,
                overflow: seen.overflow,
                count: seen.count,
                fits: seen.footerWidth > 0 && seen.footerWidth <= width,
                links: seen.links > SITES.length,
              }).toEqual({
                path,
                width,
                colorScheme,
                overflow: 0,
                count: 1,
                fits: true,
                links: true,
              })
            }
          } finally {
            await ctx.close()
          }
        }
    } finally {
      await browser.close()
    }
  },
  120_000,
)

/**
 * A visitor's browser holds the Network's Frame ranked by its own use (ov_frame_v2: Chat before Community, Play as the
 * first group), or the first fetch of it lands after the page is up. footer.js must take over the footer the server
 * printed with the printed Frame, as frame.js does on the client's pages (SERVER_FRAME): otherwise it redraws it from
 * the ranked one and the links swap under the reader.
 */
run(
  'the ranked Frame in the browser, or arriving late, does not reorder the printed footer',
  async () => {
    const order = `[...document.querySelectorAll('#ov-footer [data-ovf-site]')].map((a) => a.getAttribute('data-ovf-site'))`
    const printed = (await get(`/ai-matches/${MATCH}`)).body
    const ids = [...footerOf(printed).matchAll(/data-ovf-site="([^"]+)"/g)].map((m) => m[1]!)
    const nav = [
      ...footerOf(printed).matchAll(/<a href="(https:[^"]+)" data-ovf-site="([^"]+)"/g),
    ].map((m) => ({ id: m[2]!, url: m[1]!, name: m[2]!, group: 'play' }))
    const community = nav.findIndex((n) => n.id === 'community')
    const chat = nav.findIndex((n) => n.id === 'chat')
    expect(community).toBeGreaterThanOrEqual(0)
    expect(chat).toBeGreaterThan(community)
    ;[nav[community], nav[chat]] = [nav[chat]!, nav[community]!]
    const ranked = {
      nav,
      groups: [{ id: 'play', name: 'Play' }],
      footer: { discover: [], popular: [], legal: null, blurb: '' },
    }
    const browser = await chromium.launch({ executablePath: chrome!, args: ['--no-sandbox'] })
    try {
      for (const frame of ['warm', 'landing'] as const)
        for (const path of [`/result/${encodeURIComponent(ROUND)}`, `/ai-matches/${MATCH}`]) {
          const ctx = await browser.newContext({ viewport: { width: 1280, height: 844 } })
          try {
            let frameAsked = 0
            await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => {
              const u = new URL(r.request().url())
              if (
                frame === 'landing' &&
                u.pathname === '/api/frame' &&
                u.searchParams.has('host')
              ) {
                frameAsked++
                return r.fulfill({
                  status: 200,
                  contentType: 'application/json',
                  headers: { 'access-control-allow-origin': '*' },
                  body: JSON.stringify(ranked),
                })
              }
              return r.abort()
            })
            const page = await ctx.newPage()
            if (frame === 'warm')
              await page.addInitScript(
                `localStorage.setItem('ov_frame_v2', JSON.stringify({ at: Date.now(), host: location.hostname, data: ${JSON.stringify(ranked)} }))`,
              )
            await page.goto(`http://127.0.0.1:${port}${path}`, { waitUntil: 'load' })
            await page.waitForFunction(
              `document.getElementById('ov-footer').hasAttribute('data-ovf-live')`,
            )
            // The ranked Frame is really there (read from the browser, or fetched now), so a footer drawn from it
            // would show Chat first.
            if (frame === 'landing') await page.evaluate(`window.OpenVibeFrame.refresh()`)
            const held = await page.evaluate<string[]>(
              `JSON.parse(localStorage.getItem('ov_frame_v2') || '{"data":{"nav":[]}}').data.nav.map((n) => n.id)`,
            )
            expect(held.indexOf('chat')).toBeLessThan(held.indexOf('community'))
            if (frame === 'landing') expect(frameAsked).toBeGreaterThan(0)
            // Whatever footer.js redraws on the Frame's first answer has run by the next task.
            await page.evaluate(`new Promise((r) => setTimeout(r, 0))`)
            expect({ frame, path, order: await page.evaluate<string[]>(order) }).toEqual({
              frame,
              path,
              order: ids,
            })
          } finally {
            await ctx.close()
          }
        }
    } finally {
      await browser.close()
    }
  },
  120_000,
)
