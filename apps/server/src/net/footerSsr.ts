import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Script, createContext, type Context } from 'node:vm'

/**
 * The footer with every OpenVibe site in it, in the page the server sends (the owner, 12-27): the client build's pages
 * and the 404 page carried an empty `<footer id="ov-footer" class="ovf"></footer>` that frame.js filled in, so a crawler
 * or a visitor without JavaScript saw no footer and everyone else saw it arrive late. openvibe-shared/footer's ssr()
 * prints it now, the same markup for everyone (no cookie, no account: the footer offers sign-in to all and the script
 * hides it for a member).
 *
 * frame.js's config is the one source: the served frame.js runs here in a bare context with this request's host, path
 * and query, and what it hands OpenVibeFooter.init goes to ssr(). The script then renders the same config into the same
 * element, so nothing moves when it takes over. A page without that empty element, without its `__ovgFrame` page, or
 * an embedded game (`/surf/embed`, `?embed=1`: the game alone in another site's frame) is sent as it was; so is every
 * page when frame.js is missing or fails here, and the script fills the footer in as before.
 */

interface FooterServer {
  ssr(cfg: Record<string, unknown>): string
}
const footer = createRequire(import.meta.url)('openvibe-shared/footer') as FooterServer

export const EMPTY_FOOTER = '<footer id="ov-footer" class="ovf"></footer>'
const FRAME_PAGE = /window\.__ovgFrame\s*=\s*\{[^}]*?\bpage:\s*'([a-z]+)'/

let framePath: string | null = null
let compiled: { path: string; mtimeMs: number; script: Script } | null = null
// One context for every run (a new one costs a millisecond and more); each run sets its place first.
let sandbox: Record<string, unknown> | null = null
let context: Context | null = null
// The printed footers of the last places asked for (the same few pages and queries most of the time), per frame.js.
const MEMO_MAX = 256
const memo = new Map<string, string>()

/** The served frame.js (the client build's copy): createHttpServer names it once it knows its static folder. */
export function useFrameScript(path: string): void {
  framePath = path
}

function frameScript(): Script | null {
  if (!framePath) return null
  try {
    const { mtimeMs } = statSync(framePath)
    if (compiled?.path !== framePath || compiled.mtimeMs !== mtimeMs) {
      compiled = {
        path: framePath,
        mtimeMs,
        script: new Script(readFileSync(framePath, 'utf8'), { filename: 'frame.js' }),
      }
      memo.clear()
    }
    return compiled.script
  } catch {
    return null
  }
}

export interface FooterPlace {
  /** The Host header as the browser sent it (its port is dropped, as location.hostname drops it). */
  host: string | undefined
  /** The request's path and query. */
  url: string
}

/** What frame.js gives OpenVibeFooter.init on a `page` page at this place, or null when it gives nothing. */
export function frameFooterConfig(
  page: string,
  place: FooterPlace,
): Record<string, unknown> | null {
  const script = frameScript()
  if (!script) return null
  const at = new URL(place.url, 'http://games.local')
  const raw = (place.host ?? '').toLowerCase().replace(/:\d+$/, '')
  const hostname = /^[a-z0-9.-]{1,253}$/.test(raw) ? raw : 'openvibe.games'
  let seen: unknown = null
  if (!sandbox || !context) {
    sandbox = {
      URLSearchParams,
      localStorage: { getItem: () => null },
      document: {
        cookie: '',
        readyState: 'complete',
        getElementById: (id: string) => (id === 'ov-footer' ? {} : null),
        addEventListener: () => undefined,
      },
      addEventListener: () => undefined,
      setTimeout: () => 0,
      OpenVibeNavbar: { init: () => undefined },
    }
    sandbox.window = sandbox
    context = createContext(sandbox)
  }
  sandbox.location = { hostname, pathname: at.pathname, search: at.search, href: '' }
  sandbox.__ovgFrame = { page }
  sandbox.OpenVibeFooter = { init: (o: unknown) => void (seen = o) }
  try {
    script.runInContext(context, { timeout: 100 })
    // Plain data out of the other context (the footer's config has no functions).
    const cfg: unknown = seen ? JSON.parse(JSON.stringify(seen)) : null
    return cfg && typeof cfg === 'object' && !Array.isArray(cfg)
      ? (cfg as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** The page with its footer printed in place of the empty element (see above for the pages left as they are). */
export function withServerFooter(html: string, place: FooterPlace): string {
  const at = html.indexOf(EMPTY_FOOTER)
  if (at < 0) return html
  const page = FRAME_PAGE.exec(html)?.[1]
  if (!page) return html
  const where = new URL(place.url, 'http://games.local')
  if (where.pathname === '/surf/embed' || where.searchParams.get('embed') === '1') return html
  const key = `${place.host ?? ''}|${page}|${place.url}`
  let printed = frameScript() ? memo.get(key) : undefined
  if (printed === undefined) {
    const cfg = frameFooterConfig(page, place)
    if (!cfg) return html
    try {
      // Its stylesheet's ?v= is the pinned file's own hash, the one /shared/ serves for a year (sharedAssets.ts). No
      // Frame here, so openvibe-shared's own directory and order: frame.js takes it over with that same empty Frame,
      // never the browser's ranked one (SERVER_FRAME there).
      printed = footer.ssr({ ...cfg, path: where.pathname })
    } catch {
      return html
    }
    if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value as string)
    memo.set(key, printed)
  }
  return html.slice(0, at) + printed + html.slice(at + EMPTY_FOOTER.length)
}

/**
 * The footer of a page the server draws itself, without frame.js: the round result (/result/<id>) and the AI-match
 * pages (/ai-matches/…) had none at all. The same config /updates, /steam and /worlds/<id> hand shell.page, printed
 * by footer.ssr (every OpenVibe site, no script needed), then footer.js takes the same element over with that same
 * config, as shell.page's own start does (its phone folds and its live line). Printed once per process: the config
 * names no path, person or page. A footer.ssr that throws leaves the empty element, and the script fills it in.
 */
export const GAME_FOOTER = {
  service: 'games',
  variant: 'full',
  mount: '#ov-footer',
  brandName: 'OpenVibe.Games',
  updates: '/updates',
} as const
// A printed footer is taken over with the Frame it was printed from (none: openvibe-shared's own directory), as
// frame.js does on the client's pages (SERVER_FRAME there): the visitor's ranked Frame (ov_frame_v2), or its first
// fetch landing, would otherwise redraw it with the links swapped under the reader. The empty element (footer.ssr
// threw) gets the ranked Frame as before.
const GAME_FOOTER_START = `<script src="/shared/footer.js" defer></script><script>window.addEventListener('DOMContentLoaded', function () { var f = document.getElementById('ov-footer'); if (!window.OpenVibeFooter || !f || f.hasAttribute('data-ovf-live')) return; var c = ${JSON.stringify(GAME_FOOTER)}; if (f.querySelector('[data-ovf-site]')) c._frame = { nav: [], groups: [], footer: { discover: [], legal: null } }; OpenVibeFooter.init(c); });</script>`
let gameFooterHtml: string | null = null

/** The footer element, printed, then footer.js and its start, for the end of a page's body. */
export function gameFooter(): string {
  if (gameFooterHtml !== null) return gameFooterHtml
  try {
    gameFooterHtml = footer.ssr({ ...GAME_FOOTER }) + GAME_FOOTER_START
    return gameFooterHtml
  } catch {
    // Not kept: the next page tries again.
    return EMPTY_FOOTER + GAME_FOOTER_START
  }
}
