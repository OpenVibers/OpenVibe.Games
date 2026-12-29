import { createRequire } from 'node:module'
import { firstPaintAssets, prependFirstPaint } from './firstPaintHead.js'

/**
 * Every served HTML shell passes here, including the built client pages and pages drawn on the server.
 * Shared 4.575 adds the season sheet and the blocking same-origin theme-first script. Keep the old
 * inline look boot only when the site's pinned Shared predates those assets. The season URL is obtained
 * on each response, so a long-lived server picks up a new day/season without a restart.
 */
interface LookBoot {
  BOOT: string
  tag(o?: { nonce?: string }): string
}

const req = createRequire(import.meta.url)
const lookBoot = req('openvibe-shared/look-boot') as LookBoot

/** The inline script itself (its body), for a check that a page has it once. */
export const LOOK_BOOT = lookBoot.BOOT
/** The whole <script> element as it goes into a page. */
export const LOOK_BOOT_TAG = lookBoot.tag()

/** The actual first-paint tag for this site's installed Shared release. */
export function lookBootTag(): string {
  return (
    firstPaintAssets(req('openvibe-shared/files'), req('openvibe-shared/serve')) ?? LOOK_BOOT_TAG
  )
}

export function withLookBoot(html: string): string {
  return prependFirstPaint(html, lookBootTag(), LOOK_BOOT_TAG)
}
