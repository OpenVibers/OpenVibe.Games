import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { request, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConsoleLogger } from '@openvibe/shared'
import type { CreatorWorld, CreatorWorldStore } from '@openvibe/persistence'
import type { Db } from 'openvibe-sdk/db'
import { chromium, type Route } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest'
import { createAiMatchRoutes } from '../aiMatches/routes.js'
import { ServerMetrics } from '../observability/metrics.js'
import type { SteamCatalog } from '../steam/steamCatalog.js'
import { createSteamRoutes } from '../steam/steamPage.js'
import { createWorldPage } from '../worlds/worldPage.js'
import { createHttpServer } from './httpServer.js'
import { LOOK_BOOT, LOOK_BOOT_TAG, lookBootTag, withLookBoot } from './lookBoot.js'
import { handleResultPage } from './resultPage.js'
import { sharedAssetsHandler } from './sharedAssets.js'
import { sessionHandoffHtml } from './sso.js'

/**
 * The visitor's colours at the first paint (the owner, 12-25: openvibe.games flashed the fallback blue when he came from
 * another site). Every page the server sends carries first-paint assets (legacy look-boot on an older pin) once, first in <head> (or, in a head Shared draws itself, where Shared puts them); and a real Chrome
 * whose scripts are all held back paints, on the second visit, the colours the first visit finished with.
 */

const log = createConsoleLogger({ app: 'test' }, 'error')
const clientDir = join(dirname(fileURLToPath(import.meta.url)), '../../../client')
const WORLD_ID = 'wk3j9x0a2bq'
const MATCH_ID = '00000000-0000-4000-8000-000000000000'

const world: CreatorWorld = {
  id: WORLD_ID,
  ownerSubject: 'usr_01J0000000000000000000000K',
  ownerName: 'kim',
  title: 'Moon base',
  summary: '',
  status: 'published',
  revision: 'r',
  plays: 1,
  createdAt: 1,
  updatedAt: 2,
  publishedAt: 2,
  remixedFrom: null,
  remixes: 0,
  view: '3d',
  version: 0,
} as CreatorWorld

let dir: string
let server: Server
let port = 0

interface Reply {
  status: number
  type: string
  body: string
}

function send(
  path: string,
  opts: { host?: string | undefined; method?: string; cookie?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: opts.method ?? 'GET',
        headers: {
          host: opts.host ?? 'openvibe.games',
          accept: 'text/html',
          ...(opts.cookie ? { cookie: opts.cookie } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            type: String(res.headers['content-type'] ?? ''),
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/**
 * Where the look boot sits: once in the page, and the first thing in the <head> the page opens with (or right after the
 * doctype). Only the page's opening counts: a "<head>" further on is a visitor's text, not the page's head.
 */
function bootPlace(html: string): { count: number; first: boolean } {
  const tag = lookBootTag()
  const modern = tag !== LOOK_BOOT_TAG
  const head =
    /^\s*<!doctype html>\s*(?:<html(?:\s[^>]*)?>\s*)?<head(?:\s[^>]*)?>/i.exec(html) ??
    /^\s*<!doctype html>/i.exec(html)
  if (!modern) {
    return {
      count: html.split(LOOK_BOOT).length - 1,
      first: !!head && html.slice(head[0].length).startsWith(LOOK_BOOT_TAG),
    }
  }
  const end = html.indexOf('</head>')
  const opening = head ? html.slice(head[0].length, end < 0 ? undefined : end) : ''
  const seasons = [
    ...opening.matchAll(/<link\b[^>]*href="\/shared\/theme-season\.css\?v=[^"]+"[^>]*>/g),
  ]
  const firsts = [
    ...opening.matchAll(/<script\b[^>]*src="\/shared\/theme-first\.js\?v=[^"]+"[^>]*>/g),
  ]
  const styles = /<style\b|<link\b[^>]*rel="stylesheet"/i.exec(opening)
  // A head Shared draws itself (shell.page, legal.js from 4.576) carries shell.firstPaint() after the page's own
  // critical CSS and stylesheets, where docs/first-paint.md puts it (the season sheet sits on html:root, so it beats a
  // site's :root; every head stylesheet holds the first paint). There it counts as first when no script file the
  // parser waits on comes before it.
  const own = sharedFirstPaint()
  const at = own ? opening.indexOf(own) : -1
  const blocking = [
    ...opening.slice(0, Math.max(at, 0)).matchAll(/<script\b[^>]*\ssrc=[^>]*>/gi),
  ].filter((m) => !/\s(?:defer|async)\b|type="module"/i.test(m[0]))
  const sharedHead = at >= 0 && seasons[0]?.index === at && blocking.length === 0
  const first =
    seasons.length === 1 &&
    firsts.length === 1 &&
    (styles?.index === seasons[0]!.index || sharedHead) &&
    seasons[0]!.index! < firsts[0]!.index! &&
    !/\b(?:defer|async)\b/.test(firsts[0]![0])
  return { count: seasons.length === firsts.length ? firsts.length : -1, first }
}

/** Shared's own first-paint block, as its shell and legal pages put it in their heads (null before 4.575). */
function sharedFirstPaint(): string | null {
  const shell = createRequire(import.meta.url)('openvibe-shared/shell') as {
    firstPaint?: () => string
  }
  return typeof shell.firstPaint === 'function' ? shell.firstPaint() : null
}

// A return address that reads "<head>" (the review, 12-25: the boot went into the Continue link and sent the visitor
// to a broken URL), and one whose own text holds an entity, which the link must keep as it is.
const TRICKY_NEXT = ['/worlds?q=<head>', '/worlds?q=<head lang="x">&amp;', '/worlds?q=a&quot;b']

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ovg-look-'))
  // The client's real pages, as the build copies them (Vite adds its own tags inside <head>, after the server's).
  for (const f of readdirSync(clientDir).filter((n) => n.endsWith('.html')))
    copyFileSync(join(clientDir, f), join(dir, f))
  const db = { maybe: async () => null, many: async () => [] } as unknown as Db
  const steam = createSteamRoutes({
    catalog: {
      lists: async () => ({ top: [], sale: [], new: [], observed_at: null }),
    } as unknown as SteamCatalog,
    siteUrl: 'https://openvibe.games',
  })
  const worldPage = createWorldPage({
    store: {
      get: async (id: string) => (id === WORLD_ID ? world : null),
    } as unknown as CreatorWorldStore,
    siteUrl: 'https://openvibe.games',
  })
  const aiMatches = createAiMatchRoutes(db, 'http://127.0.0.1:1')
  const shared = sharedAssetsHandler()
  server = createHttpServer(
    dir,
    new ServerMetrics(),
    log,
    undefined,
    { networkAuthUrl: null },
    undefined,
    undefined,
    {
      clientId: 'games',
      clientSecret: 'secret',
      baseUrl: 'http://127.0.0.1:1',
      selfUrl: 'https://openvibe.games',
      playUrl: 'https://play.openvibe.games',
    },
    {
      // main.ts's routes, in front of the HTTP layer as there.
      handle: (req, res) =>
        shared(req, res) ||
        steam(req, res) ||
        worldPage(req, res) ||
        aiMatches(req, res) ||
        handleResultPage(req, res, { db, networkAuthUrl: null, site: 'https://openvibe.games' }),
    },
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('every page the server sends paints the look first', () => {
  it.each([
    ['/', undefined],
    ['/index.html', undefined],
    ['/play', undefined],
    ['/', 'play.openvibe.games'],
    ['/editor', undefined],
    ['/worlds', undefined],
    ['/achievements', undefined],
    ['/leaderboards', undefined],
    ['/developers', undefined],
    ['/play/vibe-heroes', undefined],
    ['/no-such-page', undefined],
    ['/terms', undefined],
    ['/privacy', undefined],
    ['/dmca', undefined],
    ['/updates', undefined],
    ['/steam', undefined],
    [`/worlds/${WORLD_ID}`, undefined],
    ['/result/no-such-round', undefined],
    [`/ai-matches/${MATCH_ID}`, undefined],
    ['/auth/logout', undefined],
  ])('%s (%s) has it once, first in <head>', async (path, host) => {
    const r = await send(path, { host })
    expect(r.type).toContain('text/html')
    expect(bootPlace(r.body)).toEqual({ count: 1, first: true })
  })

  it('the sign-in failure page too', async () => {
    const r = await send('/auth/callback?code=c&state=not-the-state', {
      cookie: 'ov_oauth_retry=1',
    })
    expect(r.status).toBe(400)
    expect(bootPlace(r.body)).toEqual({ count: 1, first: true })
  })

  it('the sign-in hand-off page', () => {
    expect(bootPlace(sessionHandoffHtml('t', 'account', '/play'))).toEqual({
      count: 1,
      first: true,
    })
  })

  it('the sign-out hand-off keeps a destination that reads "<head>" in its Continue link', async () => {
    const r = await send(`/auth/logout?next=${encodeURIComponent('/worlds?q=<head>')}`)
    expect(r.status).toBe(200)
    expect(bootPlace(r.body)).toEqual({ count: 1, first: true })
    expect(r.body).toContain('<noscript><a href="/worlds?q=&lt;head&gt;">Continue</a></noscript>')
    expect(r.body).toContain('location.replace("/worlds?q=\\u003chead>")')
    expect(sessionHandoffHtml('t', 'account', '/worlds?q=a&quot;b')).toContain(
      '<a href="/worlds?q=a&amp;quot;b">Continue</a>',
    )
  })

  it('a page that opens without <head> gets it after the doctype, never in a "<head>" further on', () => {
    const page = '<!doctype html><title>t</title><a href="/w?q=<head>">Go</a>'
    expect(withLookBoot(page)).toBe(
      `<!doctype html>${lookBootTag()}<title>t</title><a href="/w?q=<head>">Go</a>`,
    )
    expect(withLookBoot(withLookBoot(page))).toBe(withLookBoot(page))
  })

  it('every client page the build ships is one of the pages above', () => {
    const covered = [
      'index',
      'play',
      'editor',
      'worlds',
      'achievements',
      'leaderboards',
      'developers',
      'casual',
    ]
    const shipped = readdirSync(clientDir)
      .filter((n) => n.endsWith('.html'))
      .map((n) => n.slice(0, -5))
      .sort()
    expect(shipped).toEqual(covered.sort())
  })

  it("Shared's own head counts only with no blocking script file before its first-paint files", () => {
    const own = sharedFirstPaint()
    expect(own).toContain('/shared/theme-season.css?v=')
    const page = (before: string) =>
      withLookBoot(
        `<!doctype html><html><head><style>html{background:#0a0f1c}</style>${before}${own}</head></html>`,
      )
    expect(bootPlace(page(''))).toEqual({ count: 1, first: true })
    expect(bootPlace(page('<link rel="stylesheet" href="/site.css">'))).toEqual({
      count: 1,
      first: true,
    })
    expect(bootPlace(page('<script src="/site.js" defer></script>'))).toEqual({
      count: 1,
      first: true,
    })
    expect(bootPlace(page('<script src="/site.js"></script>'))).toEqual({ count: 1, first: false })
    // A season sheet of its own ahead of Shared's block is a second one, not a first.
    expect(
      bootPlace(page(`<link rel="stylesheet" href="/shared/theme-season.css?v=x">`)).count,
    ).toBe(-1)
  })

  it('a page that has it already keeps one', () => {
    const once = withLookBoot(
      '<!doctype html><html><head><title>x</title></head><body></body></html>',
    )
    expect(withLookBoot(once)).toBe(once)
    expect(
      withLookBoot('<!doctype html><html><head lang="en"><header></header></head></html>'),
    ).toContain(`<head lang="en">${lookBootTag()}<header>`)
  })
})

function chromePath(): string | null {
  let bundled: string | null = null
  try {
    bundled = chromium.executablePath()
  } catch {
    bundled = null
  }
  for (const c of [
    process.env.CHROME_BIN,
    bundled,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
  ]) {
    if (c && existsSync(c)) return c
  }
  return null
}
const chrome = chromePath()
const run = chrome ? test : test.skip

// Run in the page (as text: this package's TypeScript has no DOM types).
interface Look {
  accent: string
  bg: string
}
const READ_LOOK = `(() => {
  const s = getComputedStyle(document.documentElement)
  return { accent: s.getPropertyValue('--accent').trim(), bg: s.getPropertyValue('--bg-primary').trim() }
})()`
const LOADER_RAN = `'OpenVibeThemeLoader' in window`

run(
  'signing out with JavaScript off, Continue goes to the destination asked for',
  async () => {
    const browser = await chromium.launch({ executablePath: chrome!, args: ['--no-sandbox'] })
    try {
      const base = `http://127.0.0.1:${port}`
      const ctx = await browser.newContext({ javaScriptEnabled: false })
      await ctx.route(
        (u) => u.origin !== base,
        (r) => r.abort(),
      )
      const page = await ctx.newPage()
      for (const next of TRICKY_NEXT) {
        await page.goto(`${base}/auth/logout?next=${encodeURIComponent(next)}`, {
          waitUntil: 'load',
        })
        const link = page.getByRole('link', { name: 'Continue' })
        expect({ next, href: await link.getAttribute('href') }).toEqual({ next, href: next })
        await Promise.all([page.waitForURL((u) => u.pathname === '/worlds'), link.click()])
        expect({ next, at: page.url() }).toEqual({ next, at: new URL(next, base).href })
      }
      await ctx.close()
    } finally {
      await browser.close()
    }
  },
  60_000,
)

run(
  'a second visit, every script held back, paints the colours the first visit finished with',
  async () => {
    const browser = await chromium.launch({ executablePath: chrome!, args: ['--no-sandbox'] })
    try {
      const base = `http://127.0.0.1:${port}`
      // A dark and a light theme, both far from the pages' fallback blue (#3b82f6 on #0a0f1c).
      for (const theme of ['sunset', 'paper']) {
        const ctx = await browser.newContext()
        await ctx.addCookies([{ name: 'ov_theme_id', value: theme, url: base }])
        // Nothing leaves this machine (the Network's theme sync, fonts, analytics).
        await ctx.route(
          (u) => u.origin !== base,
          (r) => r.abort(),
        )
        const page = await ctx.newPage()
        for (const path of ['/', '/play', '/no-such-page']) {
          await page.unrouteAll({ behavior: 'ignoreErrors' })
          await page.goto(base + path, { waitUntil: 'load' })
          await page.waitForFunction(`!!localStorage.getItem('ov_paint') && ${LOADER_RAN}`)
          const finished = await page.evaluate<Look>(READ_LOOK)
          expect(finished.accent).not.toBe('#3b82f6')
          expect(finished.bg).not.toBe('')

          // The second visit: hold deferred files, not the first-paint script on a newer Shared release.
          const held: Route[] = []
          await page.route('**/*', (r) =>
            r.request().resourceType() === 'script' &&
            !r.request().url().includes('/shared/theme-first.js')
              ? void held.push(r)
              : r.fallback(),
          )
          await page.goto(base + path, { waitUntil: 'commit' })
          await page.waitForFunction(`document.readyState !== 'loading'`)
          expect(held.length).toBeGreaterThan(0)
          expect(await page.evaluate<boolean>(LOADER_RAN)).toBe(false)
          expect({ theme, path, ...(await page.evaluate<Look>(READ_LOOK)) }).toEqual({
            theme,
            path,
            ...finished,
          })
        }
        await ctx.close()
      }
    } finally {
      await browser.close()
    }
  },
  90_000,
)
