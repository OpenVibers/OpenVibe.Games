/**
 * The Play pages that moved into Games (Achievements, Leaderboards, Developers) are real
 * OpenVibe.Games pages: the shared Frame mounts on them, they carry the Games stylesheet, and
 * they load their own script from the build. The old /leaderboard.html is gone; /leaderboards
 * is the address, and the server redirects the old one.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const html = (page: string) =>
  readFileSync(fileURLToPath(new URL(`../../${page}`, import.meta.url)), 'utf8')

const PAGES = [
  ['achievements.html', '/src/pages/achievements.ts'],
  ['leaderboards.html', '/src/pages/leaderboards.ts'],
  ['developers.html', null],
] as const

describe('the Play pages on OpenVibe.Games', () => {
  it.each(PAGES)('%s mounts the OpenVibe Frame and the Games stylesheet', (page, script) => {
    const doc = html(page)
    for (const tag of [
      '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      '<link rel="stylesheet" href="/src/pages/play-pages.css" />',
      '<script src="/shared/theme-loader.js" defer></script>',
      '<script src="/shared/navbar.js" defer></script>',
      '<script src="/shared/footer.js" defer></script>',
      '<script src="/frame.js" defer></script>',
      '<div id="navbar-mount"></div>',
      '<footer id="ov-footer" class="ovf"></footer>',
    ])
      expect(doc).toContain(tag)
    if (script) expect(doc).toContain(`<script type="module" src="${script}"></script>`)
    expect(doc).not.toContain('leaderboard.html')
  })

  // UI note #80 (Codex 12-09): at 390 the leaderboard's game tabs were a 583 px track in 360, the rest hidden off the edge.
  it('on a phone the leaderboard tabs wrap, every one in sight', () => {
    const css = readFileSync(fileURLToPath(new URL('./play-pages.css', import.meta.url)), 'utf8')
    expect(css).toMatch(/@media \(max-width: 640px\) \{\s*\.tabs \{\s*flex-wrap: wrap;\s*overflow-x: visible;/)
  })
  // Plan 160 (Games #506/#507): the query picks the game and a bare / on the play host is Scraplandia, so the navbar's
  // sign-out comes back to the address with its query, as its sign-in already did.
  it("the navbar's sign-out keeps the game in the address", () => {
    const frame = readFileSync(
      fileURLToPath(new URL('../../public/frame.js', import.meta.url)),
      'utf8',
    )
    expect(frame).toContain('var here = location.pathname + location.search')
    expect(frame).not.toContain("'/auth/logout?next=' + encodeURIComponent(location.pathname)")
    expect(frame.split("'/auth/logout?next=' + encodeURIComponent(here)")).toHaveLength(3)
  })
  // UI notes #1264/#1476 (12-16): signed in on OpenVibe (the header showed the person) but not yet on Games, the page
  // said "Sign in to see yours". For a person the network knows (ov_sso_hint=account) the button says what it does.
  it('a person the network knows is offered Show my achievements, not Sign in', () => {
    const src = readFileSync(fileURLToPath(new URL('./achievements.ts', import.meta.url)), 'utf8')
    expect(src).toContain('/(?:^|;\\s*)ov_sso_hint=account(?:;|$)/.test(document.cookie)')
    expect(src).toContain("if (signinLink && known) signinLink.textContent = 'Show my achievements'")
  })
})
