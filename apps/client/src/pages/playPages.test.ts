/**
 * The Play pages that moved into Games (Achievements, Leaderboards, Developers) are real
 * OpenVibe.Games pages: the shared Frame mounts on them, they carry the Games stylesheet, and
 * they load their own script from the build. The old /leaderboard.html is gone; /leaderboards
 * is the address, and the server redirects the old one.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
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
  // Plan 160 (Games #506/#507/#598): the query picks the game and a bare / on the play host is Scraplandia, so the
  // Frame's sign-in and both its sign-out paths (the navbar's and the footer's) come back to the game, world or surf
  // map that was picked, and never with authentication state in the address: a stale ?ov_token= there would put the
  // session back the moment the page loads (main.ts stores it).
  const runFrame = (pathname: string, search: string) => {
    const code = readFileSync(
      fileURLToPath(new URL('../../public/frame.js', import.meta.url)),
      'utf8',
    )
    const seen: { navbar?: Record<string, unknown>; footer?: Record<string, unknown> } = {}
    const location = { hostname: 'play.openvibe.games', pathname, search, href: '' }
    const sandbox: Record<string, unknown> = {
      location,
      URLSearchParams,
      __ovgFrame: { page: 'play', title: 'Scraplandia' },
      localStorage: { getItem: () => null },
      document: {
        cookie: '',
        readyState: 'complete',
        getElementById: () => ({}),
        addEventListener: () => undefined,
      },
      addEventListener: () => undefined,
      setTimeout: () => 0,
      OpenVibeNavbar: { init: (o: Record<string, unknown>) => (seen.navbar = o) },
      OpenVibeFooter: { init: (o: Record<string, unknown>) => (seen.footer = o) },
    }
    sandbox.window = sandbox
    runInNewContext(code, sandbox)
    const footer = seen.footer?.links as { items: { name: string; url: string }[] }[]
    const item = (name: string) => footer.flatMap((g) => g.items).find((i) => i.name === name)?.url
    const navbar = seen.navbar as { loginUrl: string; onLogout: () => void }
    navbar.onLogout()
    return {
      navbarSignIn: navbar.loginUrl,
      navbarSignOut: location.href,
      footerSignIn: item('Sign in'),
      footerSignOut: item('Sign out'),
    }
  }
  it("the Frame's sign-out keeps the game, world or map and nothing that signs in", () => {
    const rush = runFrame('/', '?game=salvage-rush&ov_token=stale-session')
    expect(rush.navbarSignOut).toBe('/auth/logout?next=%2F%3Fgame%3Dsalvage-rush')
    expect(rush.footerSignOut).toBe('/auth/logout?next=%2F%3Fgame%3Dsalvage-rush')
    const world = runFrame(
      '/editor',
      '?world=wabcdefghij&code=c1&state=s1&join=invite-token-0123456789',
    )
    expect(world.navbarSignOut).toBe('/auth/logout?next=%2Feditor%3Fworld%3Dwabcdefghij')
    expect(world.footerSignOut).toBe('/auth/logout?next=%2Feditor%3Fworld%3Dwabcdefghij')
    const surf = runFrame('/', '?map=surf_lagoon&auth=t&token=t')
    expect(surf.navbarSignOut).toBe('/auth/logout?next=%2F%3Fmap%3Dsurf_lagoon')
    expect(surf.footerSignOut).toBe('/auth/logout?next=%2F%3Fmap%3Dsurf_lagoon')
    expect(runFrame('/play', '').navbarSignOut).toBe('/auth/logout?next=%2Fplay')
    for (const r of [rush, world, surf])
      for (const url of Object.values(r))
        expect(url).not.toMatch(/ov_token|stale-session|code|state|auth%3D|token%3D/)
  })
  it("the Frame's sign-in keeps the page's query but not its authentication parameters", () => {
    const rush = runFrame('/', '?game=salvage-rush&ov_token=stale-session')
    expect(rush.navbarSignIn).toBe('/auth/login?next=%2F%3Fgame%3Dsalvage-rush')
    expect(rush.footerSignIn).toBe('/auth/login?next=%2F%3Fgame%3Dsalvage-rush')
    // An invite link is what the person signs in for (worlds.ts): it stays.
    const invite = runFrame('/worlds', '?join=invite-token-0123456789&error=login_required')
    expect(invite.navbarSignIn).toBe('/auth/login?next=%2Fworlds%3Fjoin%3Dinvite-token-0123456789')
  })
  // UI notes #1264/#1476 (12-16): signed in on OpenVibe (the header showed the person) but not yet on Games, the page
  // said "Sign in to see yours". For a person the network knows (ov_sso_hint=account) the button says what it does.
  it('a person the network knows is offered Show my achievements, not Sign in', () => {
    const src = readFileSync(fileURLToPath(new URL('./achievements.ts', import.meta.url)), 'utf8')
    expect(src).toContain('/(?:^|;\\s*)ov_sso_hint=account(?:;|$)/.test(document.cookie)')
    expect(src).toContain(
      "if (signinLink && known) signinLink.textContent = 'Show my achievements'",
    )
  })
})
