/**
 * The casual games' page (plan T22): /play/<game>. It starts from an ad or a shared link with no sign-in wall: the
 * browser's Games guest token is the identity until the player signs in with the navbar, and the save moves into
 * their account then. The link's `src` and `c` (the campaign) go to the server once, with the first visit, unless
 * the browser asks not to be tracked.
 */
import { CASUAL_GAMES, campaignOf, idlePending, idleSince, packDigest } from '@openvibe/casual'
import './casual.css'
import { App } from './app.js'
import { ApiError, CasualApi } from './api.js'
import { button, duration, h, num, sheet } from './dom.js'
import { getIdentity, sessionToken } from '../net/identity.js'
import { homeView } from './views/home.js'
import { heroesView } from './views/heroes.js'
import { summonView } from './views/summon.js'
import { questsView, shopView } from './views/quests.js'
import { openMenu } from './views/menu.js'
import { rewardChips } from './views/parts.js'

async function boot(): Promise<void> {
  const root = document.getElementById('cg')
  if (!root) return
  const id = document.body.dataset.game ?? location.pathname.split('/')[2] ?? ''
  const pack = CASUAL_GAMES[id]
  if (!pack) {
    root.replaceChildren(h('p', { class: 'boot-msg', text: 'This game does not exist.' }))
    return
  }
  const params = new URLSearchParams(location.search)
  // A browser that asks not to be tracked (Global Privacy Control or Do Not Track) sends no campaign at all.
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean }
  const { source: src, campaign } = campaignOf(
    { src: params.get('src'), c: params.get('c') },
    nav.globalPrivacyControl === true || nav.doNotTrack === '1',
  )
  if (params.has('src') || params.has('c')) {
    // The campaign is recorded with the first visit; a shared or bookmarked link stays clean.
    params.delete('src')
    params.delete('c')
    const rest = params.toString()
    history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash)
  }
  const api = new CasualApi(pack.id, packDigest(pack), {
    guest: getIdentity().token,
    bearer: sessionToken(),
  })
  let session
  try {
    session = await api.session(src, campaign)
  } catch (err) {
    if (err instanceof ApiError && err.code === 'session_expired') {
      api.dropBearer()
      session = await api.session(src, campaign).catch(() => null)
    }
    if (!session) {
      root.replaceChildren(
        h(
          'div',
          { class: 'boot-msg' },
          h('p', { text: err instanceof Error ? err.message : 'The game could not start.' }),
          button('Try again', () => location.reload(), 'btn btn-gold'),
        ),
      )
      return
    }
  }
  const app = new App(root, pack, api, session.state, session.version, session.player, {
    home: homeView,
    heroes: heroesView,
    summon: summonView,
    quests: questsView,
    shop: shopView,
  })
  app.onMenu(openMenu)
  root.classList.add('ready')
  app.render()
  welcome(app, session.created)
  // Coming back to the tab: catch up the timers and the red dots.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !app.busy) app.render()
  })
}

/** First visit: a short hello. Returning after a while: what the idle chest earned meanwhile. */
function welcome(app: App, created: boolean): void {
  if (created) {
    const s = sheet(`Welcome to ${app.pack.name}`)
    s.body.append(
      h('p', { text: app.pack.tagline }),
      h('p', {
        class: 'muted',
        text: 'Four heroes are ready. Win the first stages, fuse new heroes from shards and spend your ten free sigils on a summon.',
      }),
      button('Let’s go', () => s.close(), 'btn btn-gold btn-wide'),
    )
    return
  }
  const p = idlePending(app.pack, app.state, app.now())
  const at = idleSince(app.state)
  if (p.minutes < 30 || at === null) return
  // Remember only which absence was dismissed, not a reward or a modified save.
  // The server's cursor stays authoritative; the chest can still be collected by hand.
  const key = `openvibe.casual.away.${app.pack.id}`
  const marker = JSON.stringify([app.state.created ?? null, at])
  const areas = ['localStorage', 'sessionStorage'] as const
  for (const area of areas) {
    try {
      if (window[area].getItem(key) === marker) return
    } catch {
      /* storage may be blocked */
    }
  }
  const remember = () => {
    for (const area of areas) {
      try {
        window[area].setItem(key, marker)
      } catch {
        /* the sheet still closes */
      }
    }
  }
  const s = sheet('While you were away', { backCloses: true, onClose: remember })
  s.body.append(
    h('p', {
      text: `Your heroes kept working for ${duration(p.minutes * 60_000)}${p.full ? ' (the chest is full)' : ''}.`,
    }),
    rewardChips(app.pack, { gold: p.gold, gems: p.gems }),
    button(
      `Collect ${num(p.gold)} gold`,
      async () => {
        // Only the first dismissal may request this claim. A failed request leaves the
        // server save and chest alone; a reload cannot turn the same dismissal into a second claim.
        if (!s.close()) return
        await app.run({ t: 'collect' })
      },
      'btn btn-gold btn-wide',
    ),
    button('Close', () => s.close(), 'btn btn-wide'),
  )
}

void boot()
