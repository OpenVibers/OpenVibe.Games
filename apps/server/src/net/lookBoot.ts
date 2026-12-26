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

// The page's opening: the doctype, an optional <html …>, then `<head>` or `<head …>` (never `<header>`). Only a <head> here
// counts: a page without one (the sign-in hand-off) can carry a visitor's text that reads "<head>" further on, such as a
// return address `/worlds?q=<head>` in its Continue link, and the boot must never be put inside that.
const HEAD_OPEN = /^\s*(?:<!doctype html>\s*)?(?:<html(?:\s[^>]*)?>\s*)?<head(?:\s[^>]*)?>/i
const DOCTYPE = /^\s*<!doctype html>/i

/** The page with the look boot first in <head> (or right after the doctype when the page opens without a <head> tag). */
export function withLookBoot(html: string): string {
  const head = HEAD_OPEN.exec(html)
  const doctype = head ? null : DOCTYPE.exec(html)
  const at = head ? head[0].length : doctype ? doctype[0].length : -1
  if (at < 0) return html
  // A page that has it already, in that place, is left as it is.
  if (html.startsWith(LOOK_BOOT_TAG, at)) return html
  return html.slice(0, at) + LOOK_BOOT_TAG + html.slice(at)
}
