import { createRequire } from 'node:module'

/**
 * The visitor's colours at the first paint. Every page loads /shared/theme-loader.js deferred, so without this the
 * browser painted the pages' fallback blue first and turned to the visitor's theme a moment later (the owner, 12-25:
 * the page flashed when he came from another OpenVibe site). openvibe-shared/look-boot is a tiny inline script that
 * paints the look this browser last painted here (theme-loader keeps it in localStorage), or the one a link from
 * another OpenVibe page carried. It must run before any stylesheet, so it goes first in <head>.
 *
 * Every HTML page this server sends passes through withLookBoot: the client build's pages where the server already
 * rewrites them (sendPage, the casual page) and the pages the server writes itself. A page that has it already is
 * left as it is, so no page carries it twice.
 */
interface LookBoot {
  BOOT: string
  tag(o?: { nonce?: string }): string
}

const lookBoot = createRequire(import.meta.url)('openvibe-shared/look-boot') as LookBoot

/** The inline script itself (its body), for a check that a page has it once. */
export const LOOK_BOOT = lookBoot.BOOT
/** The whole <script> element as it goes into a page. */
export const LOOK_BOOT_TAG = lookBoot.tag()

// `<head>` or `<head …>`, never `<header>`.
const HEAD_OPEN = /<head(?:\s[^>]*)?>/i
const DOCTYPE = /^\s*<!doctype html>/i

/** The page with the look boot first in <head> (or right after the doctype when the page has no <head> tag). */
export function withLookBoot(html: string): string {
  if (html.includes(LOOK_BOOT)) return html
  const head = HEAD_OPEN.exec(html)
  if (head) {
    const at = head.index + head[0].length
    return html.slice(0, at) + LOOK_BOOT_TAG + html.slice(at)
  }
  const doctype = DOCTYPE.exec(html)
  if (doctype) return doctype[0] + LOOK_BOOT_TAG + html.slice(doctype[0].length)
  return html
}
