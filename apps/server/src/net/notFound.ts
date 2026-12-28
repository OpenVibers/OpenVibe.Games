import type { IncomingMessage, ServerResponse } from 'node:http'
import { createRequire } from 'node:module'
import { extname } from 'node:path'
import { withServerFooter } from './footerSsr.js'
import { withLookBoot } from './lookBoot.js'

interface KitGone {
  gone(o: { title: string; text: string; actions: readonly NotFoundLink[] }): string
}
/** The network's not-found card (openvibe-shared kit.gone), the same markup every OpenVibe site's 404 draws. */
const kit = createRequire(import.meta.url)('openvibe-shared/kit') as KitGone

/**
 * The answer for a path no route matches: a real 404, never the landing page
 * with a 200 (a "soft 404" that search engines index as a duplicate of the
 * portal and monitors read as up).
 *
 * Page requests get the network's not-found card in the OpenVibe Frame (the
 * navbar and footer, as every client page loads them; 12-09, the error-page
 * walk: the old self-contained page had no bar, no footer and its own
 * colours). It names the path and links to the host's real entry points. It names the client's icon
 * (/favicon.svg, as the client pages do): without an icon link the browser
 * asks for /favicon.ico, which is itself a 404 and a console error (browser
 * check, OpenVibe.Host scripts/browser-check.js). API paths and clients asking for
 * JSON get `{"error":"not_found"}` (the shape /auth/* already answers). A
 * missing asset (any extension but .html) gets plain text.
 */

export interface NotFoundLink {
  href: string
  label: string
}

export type NotFoundKind = 'html' | 'json' | 'text'

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c)
}

/** Which body a 404 for `path` gets. */
export function notFoundKind(req: IncomingMessage, path: string): NotFoundKind {
  if (path === '/api' || path.startsWith('/api/')) return 'json'
  const accept = (req.headers.accept ?? '').toLowerCase()
  if (accept.includes('application/json') && !accept.includes('text/html')) return 'json'
  const ext = extname(path).toLowerCase()
  if (ext !== '' && ext !== '.html' && ext !== '.htm') return 'text'
  return 'html'
}

/** Longest request path echoed back on the page; the rest is cut. */
const MAX_SHOWN_PATH = 200

export function notFoundPage(path: string, links: readonly NotFoundLink[]): string {
  const shown = path.length > MAX_SHOWN_PATH ? `${path.slice(0, MAX_SHOWN_PATH)}…` : path
  // kit.gone escapes its own text and links; the path is set into the text after, escaped here.
  const card = kit
    .gone({ title: 'Page not found', text: '\u0000', actions: links })
    .replace('\u0000', `There is no page at <code>${escapeHtml(shown)}</code>. It may have moved, or the link may be wrong.`)
  // The card offers three ways on; the host's other entry points follow as a quiet row, so none is lost.
  const more = links.slice(3)
  const rest = more.length
    ? `<nav class="nf-more" aria-label="More on OpenVibe.Games">${more
        .map((l) => `<a class="ovk-btn ovk-btn--quiet ovk-btn--small" href="${escapeHtml(l.href)}"><span>${escapeHtml(l.label)}</span></a>`)
        .join('')}</nav>`
    : ''
  return withLookBoot(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<title>Page not found · OpenVibe.Games</title>
<link rel="stylesheet" href="/shared/kit.css">
<style>
body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; font-family: var(--ovk-font, system-ui, -apple-system, 'Segoe UI', sans-serif); }
main { flex: 1 0 auto; display: grid; place-content: center; justify-items: center; gap: 16px; padding: 24px 16px; }
.nf-more { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; max-width: 36rem; }
/* main centres the card and the row together: the card's own page-height floor would push the row off. */
main .ovk-gone { min-height: 0; padding: 0; }
.ovk-gone code { overflow-wrap: anywhere; }
</style>
<link rel="preconnect" href="https://openvibe.network" crossorigin>
<script src="/shared/theme-loader.js" defer></script>
<script src="/shared/navbar.js" defer></script>
<script src="/shared/footer.js" defer></script>
<script>window.__ovgFrame = { page: 'portal' }</script>
<script src="/frame.js" defer></script>
</head>
<body>
<div id="navbar-mount"></div>
<main id="main">${card}${rest}</main>
<footer id="ov-footer" class="ovf"></footer>
</body>
</html>
`)
}

/** Answers 404 for `path` with the body its client can use; HEAD gets the headers only. */
export function sendNotFound(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  links: readonly NotFoundLink[],
): void {
  const kind = notFoundKind(req, path)
  const body =
    kind === 'html'
      ? withServerFooter(notFoundPage(path, links), {
          host: req.headers.host,
          url: req.url ?? path,
        })
      : kind === 'json'
        ? '{"error":"not_found"}'
        : 'not found\n'
  res.writeHead(404, {
    'content-type':
      kind === 'html'
        ? 'text/html; charset=utf-8'
        : kind === 'json'
          ? 'application/json'
          : 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}
