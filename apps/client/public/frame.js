/**
 * OpenVibe.Games — the OpenVibe Frame (navbar + footer) on every page.
 *
 * The navbar and footer themselves come from this site's own pinned copy at
 * /shared/*.js (served by the game server, D42), loaded by each page's <head>; this file only tells them who we are: the
 * site's links, where sign-in/sign-out live, and the session the game keeps
 * in the `ovg_sso` cookie / localStorage entry (set by /auth/callback).
 *
 * Pages configure it with `window.__ovgFrame = { page, title, collapsible }`
 * before this script runs:
 *   page         'portal' | 'play' | 'editor' | 'casual'
 *   title        recorded to the signed-in user's network history (play and casual)
 *   collapsible  the Frame folds away once the game starts (the `ovg:playing`
 *                event) and a small floating button brings it back.
 *   toggleFromStart  show that button immediately (the editor), not only after
 *                `ovg:playing`.
 */
;(function () {
  'use strict'
  var NETWORK = 'https://openvibe.network'
  var cfg = window.__ovgFrame || {}
  var local = ['localhost', '127.0.0.1'].indexOf(location.hostname) !== -1
  var onPlayHost = location.hostname.indexOf('play.') === 0
  var PORTAL = local || !onPlayHost ? '/' : 'https://openvibe.games/'
  var PLAY = local ? '/play' : onPlayHost ? '/' : 'https://play.openvibe.games/'
  var EDITOR = local || !onPlayHost ? '/editor' : 'https://openvibe.games/editor'
  var RUSH = local
    ? '/play?game=salvage-rush'
    : onPlayHost
      ? '/?game=salvage-rush'
      : 'https://play.openvibe.games/?game=salvage-rush'
  var BOARD = local || !onPlayHost ? '/leaderboards' : 'https://openvibe.games/leaderboards'
  var ACHIEVEMENTS =
    local || !onPlayHost ? '/achievements' : 'https://openvibe.games/achievements'
  var DEVELOPERS = local || !onPlayHost ? '/developers' : 'https://openvibe.games/developers'
  var HEROES =
    local || !onPlayHost ? '/play/vibe-heroes' : 'https://openvibe.games/play/vibe-heroes'

  function cookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'))
    try {
      return m ? decodeURIComponent(m[1]) : null
    } catch (e) {
      return m ? m[1] : null
    }
  }
  /** The openvibe.network access token this site holds, if any. */
  function sessionToken() {
    var t = null
    try {
      t = localStorage.getItem('ovg_sso')
    } catch (e) {
      /* storage unavailable */
    }
    return t || cookie('ovg_sso') || undefined
  }

  // Where sign-in and sign-out come back to (plan 160; the same rules as src/net/returnPath.ts). The query picks the
  // game, world or surf map, and a bare / on the play host is Scraplandia, so both keep that pick. Neither carries
  // authentication state: this runs before main.ts takes a ?ov_token= out of the address, and a sign-out that came
  // back with it would put the session straight back. Sign-out keeps only the pick; sign-in keeps the rest of the
  // query (a /worlds?join= invite is what the person signs in for) without the authentication parameters.
  var SELECTION_PARAMS = ['game', 'world', 'map']
  var AUTH_PARAMS = [
    'ov_token',
    'token',
    'auth',
    'access_token',
    'id_token',
    'refresh_token',
    'code',
    'state',
    'session_state',
    'iss',
    'error',
    'error_description',
    'error_uri',
    'silent',
    'next',
  ]
  function withQuery(params) {
    var q = params.toString()
    return location.pathname + (q ? '?' + q : '')
  }
  function signInReturn() {
    var params = new URLSearchParams(location.search)
    for (var i = 0; i < AUTH_PARAMS.length; i++) params.delete(AUTH_PARAMS[i])
    return withQuery(params)
  }
  function signOutReturn() {
    var params = new URLSearchParams(location.search)
    var kept = new URLSearchParams()
    for (var i = 0; i < SELECTION_PARAMS.length; i++) {
      var value = params.get(SELECTION_PARAMS[i])
      if (value !== null) kept.set(SELECTION_PARAMS[i], value)
    }
    return withQuery(kept)
  }
  var here = signInReturn()
  var back = signOutReturn()
  // The three places people go every visit carry an icon; each game folds into the navbar's More (Shared 4.22): the
  // portal lists them all anyway, and six same-looking links read as clutter on a phone.
  var links = [
    { label: 'Games', href: PORTAL, icon: 'game' },
    { label: 'Achievements', href: ACHIEVEMENTS, icon: 'trophy' },
    { label: 'Leaderboards', href: BOARD, icon: 'ranking' },
    { label: 'Scraplandia', href: PLAY, more: true },
    { label: 'Salvage Rush', href: RUSH, more: true },
    { label: 'Vibe Heroes', href: HEROES, more: true },
  ]
  // The shared footer's items are { name, url } (label/href rendered empty links).
  var footerLinks = [
    {
      heading: 'Games',
      items: [
        { name: 'All games', url: PORTAL },
        { name: 'Play Scraplandia', url: PLAY },
        { name: 'Play Salvage Rush', url: RUSH },
        { name: 'Play Vibe Heroes', url: HEROES },
        { name: 'Achievements', url: ACHIEVEMENTS },
        { name: 'Leaderboards', url: BOARD },
        { name: 'Developers', url: DEVELOPERS },
        { name: 'Map editor', url: EDITOR },
      ],
    },
    {
      heading: 'Account',
      items: [
        { name: 'Sign in', url: '/auth/login?next=' + encodeURIComponent(here) },
        { name: 'Sign out', url: '/auth/logout?next=' + encodeURIComponent(back) },
        { name: 'Themes', url: NETWORK + '/themes' },
      ],
    },
  ]

  function initNavbar() {
    var opts = {
      service: 'games',
      apiBase: NETWORK,
      // OpenCoins and Vibes in the bar, as on Live (Shared 4.17.0; owner, 2026-10-27: "maybe we'll put it on games too").
      wallet: true,
      token: sessionToken(),
      // Same-origin fallback: resolves the ovg_sso cookie server-side when the
      // token is not readable here (or the Network rejects it client-side).
      sessionUrl: '/auth/me',
      loginUrl: '/auth/login?next=' + encodeURIComponent(here),
      onLogout: function () {
        // Read again at the click: the game may have changed the address since the page loaded.
        location.href = '/auth/logout?next=' + encodeURIComponent(signOutReturn())
      },
      links: links,
      menu: { after: [{ label: 'Map editor', href: EDITOR, icon: 'map' }] },
      // One prompt=none attempt per tab when the browser says it has an OpenVibe account.
      silentLogin: '/auth/login?silent=1&next={url}',
    }
    if (cfg.page === 'play' || cfg.page === 'casual')
      opts.history = { type: 'game', title: cfg.title || 'Scraplandia' }
    window.OpenVibeNavbar.init(opts)
  }

  // The Frame the server printed the footer from (apps/server/src/net/footerSsr.ts): a server has none, so
  // openvibe-shared draws its own directory, in its order and with its group names, nothing under "More from here" and
  // the default legal links. A visitor's browser keeps the Network's ranked Frame (ov_frame_v2, Chat before Community
  // for one, other groups first for another) and footer.js would draw that over the printed footer, or redraw when a
  // first fetch lands: links swapped and moved under the reader. So a printed footer is taken over with the printed
  // Frame and keeps its order on this page; the next page the server sends prints it the same way. A footer the server
  // could not print (the empty element) gets the ranked Frame as before.
  var SERVER_FRAME = { nav: [], groups: [], footer: { discover: [], legal: null } }
  function printedByServer() {
    try {
      return !!(document.querySelector && document.querySelector('#ov-footer [data-ovf-site]'))
    } catch (e) {
      return false
    }
  }

  function initFooter() {
    if (!document.getElementById('ov-footer')) return
    var opts = {
      service: 'games',
      variant: cfg.page === 'portal' ? 'full' : 'compact',
      links: footerLinks,
      mount: '#ov-footer',
      updates: 'https://openvibe.network/updates?site=games',
    }
    if (printedByServer()) opts._frame = SERVER_FRAME
    window.OpenVibeFooter.init(opts)
  }

  // ── Collapsible Frame for the game / editor pages ─────────────────────
  // The canvas is sized by CSS below the navbar, so showing or hiding the
  // Frame is a class flip plus a resize event for the engine.
  function setupCollapse() {
    var stage = document.getElementById('stage')
    if (!stage) return
    var btn = document.createElement('button')
    btn.id = 'ovg-frame-toggle'
    btn.type = 'button'
    btn.setAttribute('aria-label', 'Show or hide the OpenVibe navigation')
    btn.innerHTML = '<span class="ovg-frame-toggle-mark">☰</span> OpenVibe'
    // The game page reveals it once play starts; the editor has it from the start.
    btn.hidden = !cfg.toggleFromStart
    function apply(hidden) {
      document.body.classList.toggle('ovg-frame-hidden', hidden)
      btn.classList.toggle('is-hidden', hidden)
      btn.title = hidden ? 'Show the OpenVibe navigation' : 'Hide the OpenVibe navigation'
      window.dispatchEvent(new Event('resize'))
    }
    btn.addEventListener('click', function () {
      apply(!document.body.classList.contains('ovg-frame-hidden'))
    })
    stage.appendChild(btn)
    window.addEventListener('ovg:playing', function () {
      btn.hidden = false
      apply(true)
    })
  }

  var tries = 0
  function boot() {
    if (!window.OpenVibeNavbar || !window.OpenVibeFooter) {
      // The shared scripts are deferred; if the Network is unreachable the
      // page simply runs without its Frame.
      if (++tries < 60) setTimeout(boot, 100)
      return
    }
    try {
      initNavbar()
    } catch (e) {
      /* navbar optional */
    }
    try {
      initFooter()
    } catch (e) {
      /* footer optional */
    }
  }
  if (cfg.collapsible) setupCollapse()
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
