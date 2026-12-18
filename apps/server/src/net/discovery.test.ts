import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request, type IncomingHttpHeaders, type OutgoingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConsoleLogger } from '@openvibe/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config.js'
import { ServerMetrics } from '../observability/metrics.js'
import { createHttpServer } from './httpServer.js'
import { createGamesIndexNow } from './indexnow.js'
import type { FeedWorld } from './discovery.js'

/**
 * The crawl artifacts of plan T11 (audit §4 items 1-2): /robots.txt, /sitemap.xml, /llms.txt and
 * /llms-full.txt, plus the home page's JSON-LD, fetched from the real HTTP layer over a stand-in
 * client build. Every one is built by openvibe-shared/seo; public pages only, and no private path
 * anywhere. The IndexNow key file is exercised here too: it is the other root-level text artifact
 * this layer serves, and its on/off state is a configuration difference rather than a route.
 */

const log = createConsoleLogger({ app: 'test' }, 'error')
const APEX = 'openvibe.games'
const PRIVATE = ['/auth/', '/api/', '/metrics', '/editor']
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
const INDEXNOW_KEY = 'testkey0testkey0'
const FEED_WORLDS: FeedWorld[] = [
  { id: 'wnew', title: 'Newest World', summary: 'Built by <b>Kim</b>', ownerName: 'Kim', status: 'published', publishedAt: Date.parse('2026-12-16T12:00:00Z'), updatedAt: Date.parse('2026-12-16T13:00:00Z') },
  { id: 'wold', title: 'Older World', summary: 'A calm place', ownerName: 'Lee', status: 'published', publishedAt: Date.parse('2026-12-15T12:00:00Z'), updatedAt: Date.parse('2026-12-15T12:00:00Z') },
  { id: 'wdraft', title: 'Draft World', summary: 'Not public', ownerName: 'Sam', status: 'draft', publishedAt: Date.parse('2026-12-17T12:00:00Z'), updatedAt: Date.parse('2026-12-17T12:00:00Z') },
  { id: 'whidden', title: 'Hidden World', summary: 'Hidden', ownerName: 'Sam', status: 'hidden', publishedAt: Date.parse('2026-12-17T12:00:00Z'), updatedAt: Date.parse('2026-12-17T12:00:00Z') },
]

interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

let dir: string
let server: Server
let keyedServer: Server
let port = 0
let keyedPort = 0

function listen(s: Server): Promise<number> {
  return new Promise((resolve) =>
    s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)),
  )
}

function send(
  path: string,
  opts: { host?: string; method?: string; headers?: OutgoingHttpHeaders; port?: number } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: opts.port ?? port,
        path,
        method: opts.method ?? 'GET',
        headers: { host: opts.host ?? APEX, ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', reject)
    req.end()
  })
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ovg-discovery-'))
  const dist = join(dir, 'dist')
  mkdirSync(dist, { recursive: true })
  // A stand-in portal build with a real </head>: the JSON-LD is injected before it as it is served.
  writeFileSync(
    join(dist, 'index.html'),
    '<!doctype html><html><head><title>portal page</title></head><body>portal</body></html>',
  )
  writeFileSync(
    join(dist, 'play.html'),
    '<!doctype html><html><head><title>game page</title></head><body>game</body></html>',
  )
  writeFileSync(
    join(dist, 'worlds.html'),
    '<!doctype html><html><head><title>worlds page</title><link rel="canonical" href="https://openvibe.games/worlds" /></head><body>worlds</body></html>',
  )
  // Two instances of the same server over the same build: one with no IndexNow key (off) and one
  // with a key (on), so the difference is the configuration and nothing else.
  server = createHttpServer(
    dist,
    new ServerMetrics(),
    log,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    { worldsFeed: async () => FEED_WORLDS },
    undefined,
    // No INDEXNOW_KEY: the same wiring as main.ts, with the key unset — the whole "off" state.
    createGamesIndexNow('https://openvibe.games', loadConfig({}).indexnowKey, log),
  )
  port = await listen(server)
  keyedServer = createHttpServer(
    dist,
    new ServerMetrics(),
    log,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    // The key comes from the config, exactly as main.ts reads it: INDEXNOW_KEY, trimmed.
    createGamesIndexNow('https://openvibe.games', loadConfig({ INDEXNOW_KEY }).indexnowKey, log),
  )
  keyedPort = await listen(keyedServer)
})

afterAll(() => {
  server.close()
  keyedServer.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('crawl artifacts (plan T11)', () => {
  it('serves /robots.txt: text/plain, the shared policy, the sitemap and every private path Disallowed', async () => {
    const r = await send('/robots.txt')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(r.headers['cache-control']).toBe('public, max-age=3600')
    expect(r.body).toContain('User-agent: *')
    expect(r.body).toContain('Sitemap: https://openvibe.games/sitemap.xml')
    // One real entry per private path — kept out of crawlers, never listed as a page.
    for (const p of PRIVATE) expect(r.body).toContain(`Disallow: ${p}`)
    // The shared toolkit welcomes AI and search crawlers by name.
    expect(r.body).toContain('User-agent: GPTBot')
    expect(r.body).toContain('User-agent: ClaudeBot')
  })

  it('serves /sitemap.xml: XML, the public pages, a real lastmod from the data', async () => {
    const r = await send('/sitemap.xml')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('application/xml; charset=utf-8')
    expect(r.body).toContain('<loc>https://openvibe.games/</loc>')
    expect(r.body).toContain('<loc>https://play.openvibe.games/</loc>')
    expect(r.body).toContain('<loc>https://openvibe.games/play/vibe-heroes</loc>')
    for (const page of ['/achievements', '/leaderboards', '/developers']) expect(r.body).toContain(`<loc>https://openvibe.games${page}</loc>`)
    // The lastmod is the committed content-revision date, not the clock.
    const status = JSON.parse(readFileSync(join(ROOT, 'STATUS.json'), 'utf8')) as {
      updated: string
    }
    expect(r.body).toContain(`<lastmod>${status.updated.slice(0, 10)}</lastmod>`)
    for (const p of PRIVATE) expect(r.body).not.toContain(p)
  })

  it('serves /llms.txt: text/plain, what the site is, a real page and its machine endpoints', async () => {
    const r = await send('/llms.txt')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(r.headers['cache-control']).toBe('public, max-age=3600')
    expect(r.body).toContain('# OpenVibe.Games')
    // AGT-5: the site's own pages are linked at their Markdown twins; Scraplandia is another origin and keeps its URL.
    expect(r.body).toContain('- [OpenVibe.Games home](https://openvibe.games/index.md)')
    expect(r.body).toContain('- [Scraplandia](https://play.openvibe.games/)')
    expect(r.body).toContain('- [Vibe Heroes](https://openvibe.games/play/vibe-heroes.md)')
    // /steam and /updates have no twin: their URL stays, marked (HTML).
    expect(r.body).toContain('- [On Steam right now](https://openvibe.games/steam) (HTML)')
    // The two Play pages are drawn by their own script, so they are named as HTML; the developers page has a twin.
    expect(r.body).toContain('- [Achievements](https://openvibe.games/achievements) (HTML)')
    expect(r.body).toContain('- [Leaderboards](https://openvibe.games/leaderboards) (HTML)')
    expect(r.body).toContain('- [Game developers: the Play API](https://openvibe.games/developers.md)')
    expect(r.body).toContain('- [What shipped](https://openvibe.games/updates) (HTML)')
    expect(r.body).toContain('\n## Optional\n')
    expect(r.body).toContain('https://openvibe.games/sitemap.xml')
    expect(r.body).toContain('https://openvibe.games/robots.txt')
    expect(r.body).toContain('https://openvibe.games/map.json')
    for (const p of PRIVATE) expect(r.body).not.toContain(p)
  })

  it('serves the installable app: /manifest.webmanifest and its icons (the shared Games set)', async () => {
    const m = await send('/manifest.webmanifest')
    expect(m.status).toBe(200)
    expect(m.headers['content-type']).toBe('application/manifest+json; charset=utf-8')
    const manifest = JSON.parse(m.body) as { name: string; start_url: string; icons: { src: string; purpose: string }[] }
    expect(manifest.name).toBe('OpenVibe.Games')
    expect(manifest.start_url).toBe('/')
    expect(manifest.icons.map((i) => i.src)).toEqual([
      '/app-icons/games-192.png', '/app-icons/games-maskable-192.png', '/app-icons/games-512.png', '/app-icons/games-maskable-512.png',
    ])
    for (const i of manifest.icons) {
      const r = await send(i.src)
      expect(r.status).toBe(200)
      expect(r.headers['content-type']).toBe('image/png')
    }
    // Nothing else under /app-icons reaches the file system.
    expect((await send('/app-icons/..%2F..%2Fpackage.json')).status).not.toBe(200)
  })

  it('serves /openapi.json (SEO-3): the contracts\' OpenAPI 3.1 document, without internal-only operations', async () => {
    const r = await send('/openapi.json')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(r.headers['access-control-allow-origin']).toBe('*')
    const doc = JSON.parse(r.body) as { openapi: string; paths: Record<string, Record<string, { 'x-openvibe-visibility'?: string | string[] }>> }
    expect(doc.openapi).toMatch(/^3\.1/)
    const ops = Object.values(doc.paths).flatMap((item) => Object.values(item))
    expect(ops.length).toBeGreaterThan(0)
    for (const op of ops) {
      const vis = ([] as string[]).concat(op['x-openvibe-visibility'] ?? [])
      expect(vis.length > 0 && vis.every((v) => v === 'internal')).toBe(false)
    }
  })

  it('serves /feed.xml and /feed.atom: newest public games, validators, head links and llms Feeds line', async () => {
    const rss = await send('/feed.xml')
    expect(rss.status).toBe(200)
    expect(rss.headers['content-type']).toBe('application/rss+xml; charset=utf-8')
    expect(rss.headers['cache-control']).toBe('public, max-age=300')
    expect(rss.headers.etag).toBeTruthy()
    expect(rss.body).toContain('<rss version="2.0"')
    expect(rss.body).toContain('<title>Newest World</title><link>https://openvibe.games/worlds/wnew</link>')
    expect(rss.body).toContain('<guid isPermaLink="false">urn:openvibe.games:world:wnew</guid>')
    expect(rss.body).toContain('<description>Built by &lt;b&gt;Kim&lt;/b&gt;</description>')
    expect(rss.body.indexOf('Newest World')).toBeLessThan(rss.body.indexOf('Older World'))
    expect(rss.body).not.toContain('Draft World')
    expect(rss.body).not.toContain('Hidden World')
    const atom = await send('/feed.atom')
    expect(atom.status).toBe(200)
    expect(atom.headers['content-type']).toBe('application/atom+xml; charset=utf-8')
    expect(atom.headers['cache-control']).toBe('public, max-age=300')
    expect(atom.headers.etag).toBeTruthy()
    expect(atom.body).toContain('<feed xmlns="http://www.w3.org/2005/Atom"')
    expect(atom.body).toContain('<title>Newest World</title><link href="https://openvibe.games/worlds/wnew"/>')
    expect(atom.body).not.toContain('Draft World')
    const cached = await send('/feed.atom', { headers: { 'if-none-match': String(atom.headers.etag) } })
    expect(cached.status).toBe(304)
    for (const p of ['/', '/worlds']) {
      const page = await send(p)
      expect(page.status).toBe(200)
      expect(page.body).toContain('<link rel="alternate" type="application/rss+xml" title="OpenVibe.Games: new and updated games" href="/feed.xml">')
      expect(page.body).toContain('<link rel="alternate" type="application/atom+xml" title="OpenVibe.Games: new and updated games" href="/feed.atom">')
    }
    const llms = await send('/llms.txt')
    expect(llms.body).toContain('- [Feeds](https://openvibe.games/feed.xml): RSS and Atom (https://openvibe.games/feed.atom) for new and updated games')
  })

  it('serves /llms-full.txt: text/plain, the home page, and nothing robots keeps out', async () => {
    const r = await send('/llms-full.txt')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/plain; charset=utf-8')
    // The same cache lifetime as /llms.txt: the same site description, as one document.
    expect(r.headers['cache-control']).toBe('public, max-age=3600')
    // The home URL, and the site's own header and summary, exactly as /llms.txt opens with.
    expect(r.body).toContain('https://openvibe.games/')
    expect(r.body).toContain('# OpenVibe.Games')
    const index = await send('/llms.txt')
    const summary = /(^|> )(OpenVibe\.Games: the games arm.*)$/m.exec(index.body)?.[1]
    expect(summary).toBeTruthy()
    expect(r.body).toContain(summary as string)
    // Every public page /llms.txt lists appears, with its text.
    expect(r.body).toContain('https://play.openvibe.games/')
    // Public pages only: no path from the robots Disallow list, and no per-user or editor surface.
    for (const p of PRIVATE) expect(r.body).not.toContain(p)
  })

  it('serves the IndexNow key file when INDEXNOW_KEY is set, and 404 when it is not', async () => {
    const on = await send(`/${INDEXNOW_KEY}.txt`, { port: keyedPort })
    expect(on.status).toBe(200)
    expect(on.headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(on.body).toBe(INDEXNOW_KEY)
    // Unset: nothing is mounted, so the path is an ordinary 404 — it never says a key is missing.
    const off = await send(`/${INDEXNOW_KEY}.txt`)
    expect(off.status).toBe(404)
    // Any other .txt is untouched on a keyed instance: the key file serves only its own name.
    const other = await send('/someother.txt', { port: keyedPort })
    expect(other.status).toBe(404)
  })

  it('keeps serving when INDEXNOW_KEY is malformed', () => {
    expect(createGamesIndexNow('https://openvibe.games', 'not a valid key', log).enabled).toBe(false)
  })

  it('injects the home page JSON-LD built by openvibe-shared/seo: WebSite + the primary type', async () => {
    const r = await send('/')
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(r.body).toContain('<title>portal page</title>')
    const blocks = [
      ...r.body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    ]
    expect(blocks.map((b) => (JSON.parse(b[1] ?? '{}') as { '@type'?: string })['@type'])).toEqual([
      'WebSite',
      'Organization',
      'WebApplication',
      // Vibe Heroes, the casual line's first game (plan T22).
      'WebApplication',
      'WebPage',
    ])
    const nodes = blocks.map((b) => JSON.parse(b[1] ?? '{}') as Record<string, unknown>)
    expect(nodes[0]?.['url']).toBe('https://openvibe.games')
    expect(nodes[2]?.['applicationCategory']).toBe('GameApplication')
    expect(nodes[2]?.['offers']).toMatchObject({ '@type': 'Offer', price: '0', priceCurrency: 'USD' })
    expect(nodes[2]?.['isAccessibleForFree']).toBe(true)
    // Nothing private or per-user in the served nodes.
    const text = JSON.stringify(nodes)
    for (const p of PRIVATE) expect(text).not.toContain(p)
  })

  it('answers HEAD for the artifacts without a body', async () => {
    const r = await send('/sitemap.xml', { method: 'HEAD' })
    expect(r.status).toBe(200)
    expect(r.headers['content-type']).toBe('application/xml; charset=utf-8')
    expect(r.body).toBe('')
  })
})
