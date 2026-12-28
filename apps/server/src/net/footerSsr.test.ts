import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConsoleLogger } from '@openvibe/shared'
import { chromium, type Route } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest'
import { ServerMetrics } from '../observability/metrics.js'
import { EMPTY_FOOTER, useFrameScript, withServerFooter } from './footerSsr.js'
import { createHttpServer } from './httpServer.js'
import { sharedAssetsHandler } from './sharedAssets.js'

/**
 * The owner, 12-27: the page the server sends has the footer with every OpenVibe site in it, the same for people and
 * crawlers, and the script takes it over without moving anything. The client's real pages and its real frame.js, as
 * the build copies them, served by the real HTTP layer.
 */

const log = createConsoleLogger({ app: 'test' }, 'error')
const clientDir = join(dirname(fileURLToPath(import.meta.url)), '../../../client')
// The network's sites, as openvibe-shared lists them for a page without the network (crawl-sites.json).
const SITES = (
  createRequire(import.meta.url)('openvibe-shared/crawlable') as {
    catalog: { sites: { id: string; url: string }[] }
  }
).catalog.sites

let dir: string
let server: Server
let port = 0

function send(
  path: string,
  host = 'openvibe.games',
  etag?: string,
): Promise<{ status: number; body: string; etag: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        headers: { host, accept: 'text/html', ...(etag ? { 'if-none-match': etag } : {}) },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            etag: String(res.headers.etag ?? ''),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/** The page's footer element, or '' (one element only). */
function footerOf(html: string): string {
  const open = html.indexOf('<footer id="ov-footer"')
  if (open < 0 || html.indexOf('<footer id="ov-footer"', open + 1) >= 0) return ''
  return html.slice(open, html.indexOf('</footer>', open) + '</footer>'.length)
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ovg-footer-'))
  for (const f of readdirSync(clientDir).filter((n) => n.endsWith('.html')))
    copyFileSync(join(clientDir, f), join(dir, f))
  copyFileSync(join(clientDir, 'public', 'frame.js'), join(dir, 'frame.js'))
  // The game shell's stylesheet, at the address its page names (the build bundles it): the footer sits under the game.
  mkdirSync(join(dir, 'src', 'ui'), { recursive: true })
  copyFileSync(join(clientDir, 'src', 'ui', 'styles.css'), join(dir, 'src', 'ui', 'styles.css'))
  const shared = sharedAssetsHandler()
  server = createHttpServer(
    dir,
    new ServerMetrics(),
    log,
    undefined,
    { networkAuthUrl: null },
    undefined,
    undefined,
    null,
    {
      handle: (req, res) => shared(req, res),
    },
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  port = (server.address() as AddressInfo).port
})

afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('the page the server sends has the footer with every site in it', () => {
  it.each([
    ['/', 'openvibe.games', 'full'],
    ['/play', 'openvibe.games', 'compact'],
    ['/', 'play.openvibe.games', 'compact'],
    ['/play/vibe-heroes', 'openvibe.games', 'compact'],
    ['/editor', 'openvibe.games', 'compact'],
    ['/worlds', 'openvibe.games', 'full'],
    ['/achievements', 'openvibe.games', 'full'],
    ['/leaderboards', 'openvibe.games', 'full'],
    ['/developers', 'openvibe.games', 'full'],
    ['/no-such-page', 'openvibe.games', 'full'],
  ])(
    '%s on %s: one footer, %s, a link to each site, no script needed',
    async (path, host, variant) => {
      const r = await send(path, host)
      expect(r.body).not.toContain(EMPTY_FOOTER)
      const footer = footerOf(r.body)
      expect(footer).toContain(`class="ovf" data-variant="${variant}"`)
      expect(SITES.length).toBeGreaterThan(30)
      const missing = SITES.filter((s) => !footer.includes(`href="${s.url}"`)).map((s) => s.id)
      expect(missing).toEqual([])
      // The site's own column, as frame.js gives it on that host.
      expect(footer).toContain(
        host.startsWith('play.')
          ? 'href="/?game=salvage-rush"'
          : 'href="https://play.openvibe.games/?game=salvage-rush"',
      )
      // Its stylesheet first, at the hash /shared/ keeps for a year.
      expect(r.body).toMatch(
        /<link id="ovf-css" rel="stylesheet" href="\/shared\/footer\.css\?v=[0-9a-f]{12}"><footer id="ov-footer"/,
      )
    },
  )

  it("the sign-in link keeps the page's query, escaped, and never its session", async () => {
    const r = await send('/play?game=salvage-rush&ov_token=stale&x=%22%3E%3Cimg%20src%3Dx%3E')
    const footer = footerOf(r.body)
    expect(footer).toContain(
      'href="/auth/login?next=%2Fplay%3Fgame%3Dsalvage-rush%26x%3D%2522%253E%253Cimg%2Bsrc%253Dx%253E"',
    )
    expect(footer).toContain('href="/auth/logout?next=%2Fplay%3Fgame%3Dsalvage-rush"')
    expect(footer).not.toMatch(/stale|<img src=x/)
  })

  it('the same page asked for twice is the same page, and its tag answers 304', async () => {
    const first = await send('/play/vibe-heroes?src=ad')
    const again = await send('/play/vibe-heroes?src=ad')
    expect(again.body).toBe(first.body)
    for (const path of ['/', '/play', '/worlds']) {
      const page = await send(path)
      expect(page.etag).toMatch(/^W\//)
      expect((await send(path, 'openvibe.games', page.etag)).status).toBe(304)
    }
  })

  it('a frame.js that fails or is missing leaves the page as it was, and the script fills the footer in', () => {
    const page = `<!doctype html><html><head><script>window.__ovgFrame = { page: 'portal' }</script></head><body>${EMPTY_FOOTER}</body></html>`
    const place = { host: 'openvibe.games', url: '/' }
    try {
      for (const code of ['throw new Error("broken build")', 'while (true) {}', 'void 0']) {
        const broken = join(dir, `broken-${code.length}.js`)
        writeFileSync(broken, code)
        useFrameScript(broken)
        expect(withServerFooter(page, place)).toBe(page)
      }
      useFrameScript(join(dir, 'missing.js'))
      expect(withServerFooter(page, place)).toBe(page)
    } finally {
      useFrameScript(join(dir, 'frame.js'))
    }
    expect(withServerFooter(page, place)).not.toContain(EMPTY_FOOTER)
  })

  it('the game alone in another site (the embed) is sent as it was: its page hides the footer', async () => {
    for (const path of ['/surf/embed?map=surf_lagoon', '/play?embed=1']) {
      const r = await send(path)
      expect(r.status).toBe(200)
      expect(r.body).toContain(EMPTY_FOOTER)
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

// Run in the page (as text: this package's TypeScript has no DOM types). Every layout shift the browser counts (what
// CLS adds up) that moved the footer or something in it.
const WATCH_SHIFTS = `window.__shifts = []
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    const nodes = e.sources.map((s) => s.node).filter(Boolean)
    const inFooter = nodes.filter((n) => (n.closest ? n : n.parentElement) && (n.closest ? n : n.parentElement).closest('#ov-footer'))
    if (inFooter.length) window.__shifts.push({ at: e.startTime, value: e.value, what: inFooter.map((n) => n.nodeName + (n.className ? '.' + String(n.className).split(' ')[0] : '')) })
  }
}).observe({ type: 'layout-shift', buffered: true })`
// The footer's box, its own margin (footer.js's floor sets it on a short page), and every link it shows, measured from the footer's own
// top. The report link's address names the page once the script runs; where it sits is what counts.
const MEASURE = `(() => {
  const f = document.getElementById('ov-footer')
  const box = f.getBoundingClientRect()
  // Shown, not only laid out: Chrome lays out what a closed <details> holds (More from OpenVibe) without showing it.
  const shown = (el) => el.checkVisibility()
  const folds = Array.from(f.querySelectorAll('details.ovf-fold')).filter(shown)
  const links = Array.from(f.querySelectorAll('a')).filter(shown)
    .map((a) => { const r = a.getBoundingClientRect(); return [a.getAttribute('href').replace(/^(https:\\/\\/openvibe\\.help\\/tickets\\/new)\\?.*$/, '$1'), Math.round(r.left), Math.round(r.top - box.top), Math.round(r.height)] })
  return {
    live: f.hasAttribute('data-ovf-live'),
    margin: getComputedStyle(f).marginTop,
    width: Math.round(box.width),
    height: Math.round(box.height),
    fold: folds.length ? Math.round(folds[0].getBoundingClientRect().top - box.top) : null,
    links,
    now: performance.now(),
  }
})()`
interface Measured {
  live: boolean
  margin: string
  width: number
  height: number
  fold: number | null
  links: [string, number, number, number][]
  now: number
}
interface Shift {
  at: number
  value: number
  what: string[]
}

run(
  'footer.js takes the footer over at 390 and 1280 without moving anything',
  async () => {
    const browser = await chromium.launch({ executablePath: chrome!, args: ['--no-sandbox'] })
    try {
      const base = `http://127.0.0.1:${port}`
      for (const width of [390, 1280]) {
        for (const path of ['/', '/play/vibe-heroes', '/play']) {
          const ctx = await browser.newContext({ viewport: { width, height: 844 } })
          // Nothing leaves this machine, and nothing out there answers (the Frame's data, the network's pulse): their
          // own redraws are openvibe-shared's, whoever printed the footer; what is measured is the takeover.
          await ctx.route(
            (u) => u.origin !== base,
            () => undefined,
          )
          const page = await ctx.newPage()
          await page.addInitScript(WATCH_SHIFTS)
          // footer.js is held back until the server's footer is on the screen, then let through.
          const held: Route[] = []
          await page.route('**/shared/footer.js*', (r) => void held.push(r))
          await page.goto(base + path, { waitUntil: 'commit' })
          await page.waitForFunction(
            `document.readyState !== 'loading' && !!document.querySelector('#ov-footer a')`,
          )
          // The marks are drawn by openvibe-shared's ov-mark.js, which the navbar brings (frame.js starts the navbar
          // with the footer): drawn here first, so what is measured is the takeover alone.
          await page.addScriptTag({ url: '/shared/ov-mark.js' })
          await page.waitForFunction(
            `!document.querySelector('#ov-footer .ov-mark:not([data-ov])')`,
          )
          await page.waitForTimeout(300)
          const before = await page.evaluate<Measured>(MEASURE)
          expect(held.length).toBe(1)
          expect(before.live).toBe(false)
          expect(before.links.length).toBeGreaterThan(5)
          for (const r of held) await r.continue()
          await page.waitForFunction(
            `document.getElementById('ov-footer').hasAttribute('data-ovf-live')`,
          )
          await page.waitForTimeout(300)
          const after = await page.evaluate<Measured>(MEASURE)
          const shifts = (await page.evaluate<Shift[]>('window.__shifts')).filter(
            (s) => s.at >= before.now,
          )
          const kept = (m: Measured) => ({
            width,
            path,
            margin: m.margin,
            width_: m.width,
            // On a phone footer.js folds the network's columns (openvibe-shared's design: the server writes them open,
            // so nothing is hidden without a script); everything above the first fold stays where it was.
            ...(width < 560 && before.fold !== null
              ? { links: m.links.filter((l) => l[2] < before.fold!) }
              : { height: m.height, links: m.links }),
          })
          expect({ width, path, shifts }).toEqual({ width, path, shifts: [] })
          // A link may land a sub-pixel off where it was (rounded, 1 px): Chrome counts no shift under 3.
          const was = kept(before)
          const now = kept(after)
          const near = now.links.map((l, i) => {
            const o = was.links[i]
            return o &&
              l[0] === o[0] &&
              [1, 2, 3].every((k) => Math.abs(Number(l[k]) - Number(o[k])) <= 1)
              ? o
              : l
          })
          expect({ ...now, links: near }).toEqual(was)
          await ctx.close()
        }
      }
    } finally {
      await browser.close()
    }
  },
  120_000,
)
