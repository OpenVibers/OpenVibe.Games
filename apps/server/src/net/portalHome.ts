import { createRequire } from 'node:module'
import { SCRAPLANDIA_PACK } from '@openvibe/content'
import { SALVAGE_RUSH_PACK } from '@openvibe/content/salvage-rush'
import type { CreatorWorld } from '@openvibe/persistence'
import type { Logger } from '@openvibe/shared'
import { escapeHtml } from './notFound.js'
import { foldBlock, pickBlock } from './shortHome.js'
import { worldViewRef } from '../worlds/views.js'
import type { SteamGame } from '../steam/steamCatalog.js'

/**
 * The home page's live sections, rendered on the server so crawlers and visitors without JavaScript read the same
 * page: who is playing now, the top boards (OpenVibe.Play) and Vibe Heroes' furthest teams, the achievements people
 * earn (Play's unlock counts), new and most-played creator worlds, Steam's lists (OpenVibe.Sources), how it works and
 * the questions people ask. Every number is a real row or a live count; a section with nothing to show is left out.
 *
 * The portal itself is a static Vite page: httpServer.ts swaps two markers in it for what this module builds,
 *   <!--ov:home-stats-->     the figures under the hero
 *   <!--ov:home-sections-->  the sections after the game cards
 * and adds the FAQ and game list JSON-LD. One build is kept for CACHE_MS and served while the next one is made, so a
 * slow Play or database never holds the page: the first request after boot waits at most FIRST_WAIT_MS.
 */

// openvibe-shared's profile panel (4.13: profile-panel.js, data-ov-profile="me"): served at /shared/ once the pinned
// openvibe-shared has it, and only then does the home carry "Your stuff".
interface SharedFiles { isBrowserFile(name: string): boolean }
interface SharedServe { hashOf(name: string): string }
const sharedRequire = createRequire(import.meta.url)
const sharedFiles = sharedRequire('openvibe-shared/files') as SharedFiles
const sharedServe = sharedRequire('openvibe-shared/serve') as SharedServe

const CACHE_MS = 60_000
const FIRST_WAIT_MS = 2_500
/**
 * How long a home request waits for the worlds' share audiences (worlds/views.ts) before it is served without any world
 * card's views ref: a slow or stuck read never holds the page, and never names a world it could not check.
 */
export const AUDIENCE_WAIT_MS = 250

/** Which worlds are everyone's, within AUDIENCE_WAIT_MS; a read that fails or is late names none. */
async function boundedEveryone(
  src: HomeSources,
  worlds: CreatorWorld[],
  log?: Pick<Logger, 'warn'>,
): Promise<ReadonlySet<string>> {
  const reader = src.everyone
  if (!reader) return new Set<string>()
  const none: ReadonlySet<string> = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<ReadonlySet<string>>((resolve) => {
    timer = setTimeout(() => {
      log?.warn('home section unavailable', { section: 'world-audience', error: 'timed out' })
      resolve(none)
    }, AUDIENCE_WAIT_MS)
    timer.unref?.()
  })
  const read = Promise.resolve()
    .then(() => reader.call(src, worlds))
    .catch((err: unknown) => {
    log?.warn('home section unavailable', {
      section: 'world-audience',
      error: err instanceof Error ? err.message : String(err),
    })
    return none
  })
  try {
    return await Promise.race([read, late])
  } finally {
    clearTimeout(timer)
  }
}
const ACHIEVEMENTS_SITE = 'https://openvibe.games'

export interface BoardRow {
  rank: number
  name: string
  score: number
}

export interface PlayTitleSummary {
  id: string
  name: string
  players: number
  achievements: { id: string; name: string; description: string; unlockedBy: number }[]
}

export interface SteamLists {
  top: SteamGame[]
  sale: SteamGame[]
  new: SteamGame[]
  observed_at: number | null
}

/** A Stage game running over a live stream now (OpenVibe.Live's channel, the robot's stage on OpenVibe.Bot). */
export interface LiveGame {
  game: string
  players: number
  username: string
  displayName: string
  title: string
  viewers: number
  watchUrl: string
  thumbnail: string | null
}

export interface HomeData {
  /** Players connected now, per built-in place, plus everyone inside running creator worlds. */
  online: { scraplandia: number; salvageRush: number; worlds: number }
  titles: PlayTitleSummary[]
  boards: {
    haulWeek: BoardRow[]
    haulAll: BoardRow[]
    rushWeek: BoardRow[]
    rushAll: BoardRow[]
  }
  heroes: { rank: number; name: string; stage: number; power: number }[]
  worlds: CreatorWorld[]
  /**
   * The ids among `worlds` whose share audience is Everyone now (worlds/views.ts everyonesWorlds): only their cards carry
   * a views ref. A published world narrowed on its Share sheet is not in it; left out, no card carries one.
   */
  everyone?: ReadonlySet<string>
  steam: SteamLists | null
  /** Stage games live on streams now (12-10); left out when no source gives them. */
  liveGames?: LiveGame[]
}

export interface HomeSources {
  online(): HomeData['online']
  /** Play's public titles read (players, achievements and how many unlocked each). */
  titles(): Promise<PlayTitleSummary[]>
  board(game: 'scraplandia' | 'salvage-rush', period: 'week' | 'all'): Promise<BoardRow[]>
  heroes(): Promise<HomeData['heroes']>
  worlds(): Promise<CreatorWorld[]>
  /** The ids among these worlds that are everyone's now (worlds/views.ts everyonesWorlds); absent, none is counted. */
  everyone?(worlds: CreatorWorld[]): Promise<ReadonlySet<string>>
  steam(): Promise<SteamLists>
  /** Stage games running over live streams now (readLiveGames). */
  liveGames?(): Promise<LiveGame[]>
}

export interface HomeParts {
  stats: string
  sections: string
  jsonLd: unknown[]
}

/** The questions the home answers, shown on the page and published as its FAQPage (the same pairs, one source). */
export const HOME_FAQ: readonly { q: string; a: string }[] = Object.freeze([
  {
    q: 'Do I need to download anything?',
    a: 'No. Every game here runs in a browser tab on a computer or a phone. Open the page and press play.',
  },
  {
    q: 'Are the games free?',
    a: 'Yes. Scraplandia, Salvage Rush, Vibe Heroes and every creator world are free to play in your browser.',
  },
  {
    q: 'Do I need an account?',
    a: 'No. You can play as a guest with one character tied to this browser. An OpenVibe account keeps your characters and progress on every device and puts your name on the leaderboards.',
  },
  {
    q: 'What do achievements give me?',
    a: 'Each one is recorded on OpenVibe.Play with your account, and some give an item you keep in your OpenVibe inventory, such as the Golden Name for a 500-point haul or the Cowboy Hat for a 2,000-point week in Scraplandia.',
  },
  {
    q: 'Can I build my own world?',
    a: 'Yes. Sign in, open Creator worlds and start a world in the map editor: terrain, buildings, lights, zones and props. Publish it and anyone can join from their browser.',
  },
  {
    q: 'Where do the Steam lists come from?',
    a: "From the Steam store's public top sellers, specials and new releases lists, read every few hours. Prices are Steam's own and every game links to its store page. OpenVibe sells nothing there.",
  },
])

/** The item each achievement gives (the content packs' rewards, the same ones inventoryRewards.ts grants). */
const REWARDS = new Map<string, string>([
  ...(SCRAPLANDIA_PACK.achievements ?? []).flatMap((a) =>
    a.reward ? [[`scraplandia/${a.id}`, a.reward.name] as const] : [],
  ),
  ...(SALVAGE_RUSH_PACK.game?.achievements ?? []).flatMap((a) =>
    a.reward ? [[`salvage-rush/${a.id}`, a.reward.name] as const] : [],
  ),
])

/**
 * The card facts that come from the content packs, not from a sentence written by hand: the length of a
 * Salvage Rush round is the pack's own number, so the card cannot drift from the game it describes.
 * The marker in the page is <!--ov:card-<name>--> and is replaced wherever the page is served.
 */
export function cardFacts(): Record<string, string> {
  const facts: Record<string, string> = {}
  const roundSeconds = SALVAGE_RUSH_PACK.game?.roundSeconds
  if (typeof roundSeconds === 'number' && roundSeconds > 0) {
    facts['salvage-rush-round-tag'] = `<span>${roundSeconds}-second rounds</span>`
  }
  return facts
}

/** Puts the card facts into the page, wherever the markers are. */
export function applyCardFacts(html: string, facts: Record<string, string> = cardFacts()): string {
  let out = html
  for (const [name, value] of Object.entries(facts)) {
    out = out.replaceAll(`<!--ov:card-${name}-->`, () => value)
  }
  return out
}

const esc = (v: unknown): string => escapeHtml(String(v ?? ''))
const fmt = new Intl.NumberFormat('en-US')
const n = (v: number): string => fmt.format(v)
const plural = (count: number, one: string, many: string): string =>
  `${n(count)} ${count === 1 ? one : many}`

function money(cents: number | null, currency: string | null): string {
  if (cents == null) return ''
  if (cents === 0) return 'Free'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
    }).format(cents / 100)
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency ?? ''}`.trim()
  }
}

function ago(ms: number, now: number): string {
  const min = Math.max(0, Math.round((now - ms) / 60000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'} ago`
  return `${Math.round(h / 24)} days ago`
}

/** The figures under the hero: only the ones that have something to say. */
export function renderStats(d: HomeData): string {
  const items: { value: number; label: string }[] = []
  const playing = d.online.scraplandia + d.online.salvageRush + d.online.worlds
  if (playing > 0)
    items.push({
      value: playing,
      label: playing === 1 ? 'player online now' : 'players online now',
    })
  for (const t of d.titles) {
    if (t.players > 0)
      items.push({
        value: t.players,
        label: `${t.players === 1 ? 'player has' : 'players have'} played ${t.name}`,
      })
  }
  const earned = d.titles.reduce(
    (sum, t) => sum + t.achievements.reduce((s, a) => s + a.unlockedBy, 0),
    0,
  )
  if (earned > 0)
    items.push({
      value: earned,
      label: earned === 1 ? 'achievement earned' : 'achievements earned',
    })
  const published = d.worlds.length
  if (published > 0)
    items.push({
      value: published,
      label: published === 1 ? 'creator world published' : 'creator worlds published',
    })
  const deals = d.steam?.sale.length ?? 0
  if (deals > 0)
    items.push({ value: deals, label: deals === 1 ? 'Steam deal today' : 'Steam deals today' })
  if (!items.length) return ''
  return `<ul class="home-stats" aria-label="OpenVibe.Games in numbers">${items
    .slice(0, 5)
    .map((s) => `<li><b>${n(s.value)}</b><span>${esc(s.label)}</span></li>`)
    .join('')}</ul>`
}

function boardCard(o: {
  title: string
  board: string
  rows: BoardRow[]
  unit: (score: number) => string
  href: string
  more: string
}): { label: string; html: string } | null {
  if (!o.rows.length) return null
  const html = `<article class="board-card">
  <h3>${esc(o.title)} <small>${esc(o.board)}</small></h3>
  <ol class="board-rows">${o.rows
    .slice(0, 5)
    .map(
      (r) =>
        `<li><span class="rank" aria-hidden="true">${r.rank}</span><span class="who">${esc(r.name)}</span><span class="score">${esc(o.unit(r.score))}</span></li>`,
    )
    .join('')}</ol>
  <a class="card-link" href="${esc(o.href)}">${esc(o.more)}</a>
</article>`
  return { label: o.title, html }
}

function boardsSection(d: HomeData): string {
  const haulWeek = d.boards.haulWeek.length > 0
  const rushWeek = d.boards.rushWeek.length > 0
  const cards = [
    boardCard({
      title: 'Scraplandia',
      board: haulWeek ? 'haul points this week' : 'haul points, all time',
      rows: haulWeek ? d.boards.haulWeek : d.boards.haulAll,
      unit: (s) => `${n(s)} pts`,
      href: '/leaderboards?game=scraplandia',
      more: 'Full haul board',
    }),
    boardCard({
      title: 'Salvage Rush',
      board: rushWeek ? 'best round this week' : 'best round, all time',
      rows: rushWeek ? d.boards.rushWeek : d.boards.rushAll,
      unit: (s) => plural(s, 'scrap', 'scrap'),
      href: '/leaderboards?game=salvage-rush',
      more: 'Full leaderboard',
    }),
    boardCard({
      title: 'Vibe Heroes',
      board: 'furthest teams',
      rows: d.heroes.map((h) => ({ rank: h.rank, name: h.name, score: h.stage })),
      unit: (s) => `stage ${n(s)}`,
      href: '/play/vibe-heroes',
      more: 'Build your team',
    }),
  ].filter((c): c is { label: string; html: string } => c !== null)
  if (!cards.length) return ''
  // The boards are blocks of the same kind: every board shown, and on a phone a row of chips jumps to one (the owner,
  // 2026-10-31: never hide content to shorten).
  const panes = cards.map((c, i) => ({ id: `board-${i}`, label: c.label, html: c.html }))
  return `<section class="home-sec home-pick-sec" aria-labelledby="home-boards">
  <h2 id="home-boards">Top players</h2>
  <p class="home-lede">The servers score every round, so these boards are what really happened. Signed-in players get their name on them.</p>
  ${pickBlock({ key: 'boards', label: 'The boards', head: 'Top players', panes })}
</section>`
}

function achievementsSection(d: HomeData): string {
  const all = d.titles.flatMap((t) => t.achievements.map((a) => ({ ...a, title: t })))
  if (!all.length) return ''
  all.sort((a, b) => b.unlockedBy - a.unlockedBy || a.title.name.localeCompare(b.title.name))
  return foldBlock({
    id: 'home-achievements',
    head: '<h2 id="home-achievements">Achievements to earn</h2>',
    html: `<section class="home-sec" aria-labelledby="home-achievements">
  <h2>Achievements to earn</h2>
  <p class="home-lede">Every achievement is kept on OpenVibe.Play with the number of players who earned it. Some give an item for your OpenVibe inventory.</p>
  <ul class="ach-grid" data-ovk-scroll data-ovk-scroll-bar="off">${all
    .slice(0, 8)
    .map(
      (a) => `<li class="ach${a.unlockedBy > 0 ? ' earned' : ''}">
    <span class="ach-game">${esc(a.title.name)}</span>
    <b>${esc(a.name)}</b>
    <span class="ach-how">${esc(a.description)}</span>
    ${REWARDS.has(`${a.title.id}/${a.id}`) ? `<span class="ach-reward">Gives the ${esc(REWARDS.get(`${a.title.id}/${a.id}`))}</span>` : ''}
    <span class="ach-count">${a.unlockedBy > 0 ? `Earned by ${plural(a.unlockedBy, 'player', 'players')}` : 'Nobody has earned it yet'}</span>
  </li>`,
    )
    .join('')}</ul>
  <p class="home-more">${d.titles
    .map(
      (t) =>
        `<a class="card-link" href="${ACHIEVEMENTS_SITE}/achievements#game-${encodeURIComponent(t.id)}">${esc(t.name)} achievements</a>`,
    )
    .join(' ')}</p>
</section>`,
  })
}

function worldCard(w: CreatorWorld, now: number, everyone: ReadonlySet<string>): string {
  const meta = [
    `by ${w.ownerName}`,
    w.plays > 0 ? plural(w.plays, 'visit', 'visits') : 'no visits yet',
  ]
  // When it was published, by the author as on the other sites' cards ("by kim · 2 days ago"): the word went so its views
  // fit the same line at 390 px.
  if (w.publishedAt) meta.push(ago(w.publishedAt, now))
  // Its views (openvibe-shared ov-views.js): only a world that is everyone's (published, audience Everyone) is counted
  // and shown.
  const views = worldViewRef(w, everyone.has(w.id) ? 'public' : null)
  return `<li class="world-card"${views ? ` data-ov-view="${esc(views)}"` : ''}>
  <h3><a href="/worlds/${encodeURIComponent(w.id)}">${esc(w.title)}</a></h3>
  ${w.summary ? `<p>${esc(w.summary)}</p>` : ''}
  <span class="world-meta">${esc(meta.join(' · '))}${views ? ' <span data-ov-view-count></span>' : ''}</span>
</li>`
}

function worldsSection(d: HomeData, now: number): string {
  if (!d.worlds.length) return ''
  const newest = d.worlds.slice(0, 6)
  const shown = new Set(newest.map((w) => w.id))
  const popular = [...d.worlds]
    .filter((w) => w.plays > 0 && !shown.has(w.id))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, 6)
  const everyone = d.everyone ?? new Set<string>()
  return `<section class="home-sec" aria-labelledby="home-worlds">
  <h2 id="home-worlds">Creator worlds</h2>
  <p class="home-lede">Worlds players built in the map editor and published. Each one opens in your browser.</p>
  <h3 class="home-sub">Newest</h3>
  <ul class="world-grid">${newest.map((w) => worldCard(w, now, everyone)).join('')}</ul>
  ${popular.length ? `<h3 class="home-sub">Most visited</h3><ul class="world-grid">${popular.map((w) => worldCard(w, now, everyone)).join('')}</ul>` : ''}
  <p class="home-more"><a class="card-link" href="/worlds">Every creator world</a></p>
</section>`
}

function liveGameCard(g: LiveGame): string {
  const meta = [
    `with ${g.displayName}`,
    g.players > 0 ? plural(g.players, 'player', 'players') : 'no players yet',
    `${g.viewers} watching`,
  ]
  return `<li class="world-card live-game">
  ${g.thumbnail ? `<img class="live-game-shot" src="${esc(g.thumbnail)}" alt="" loading="lazy" width="320" height="180">` : ''}
  <h3><a href="${esc(g.watchUrl)}">${esc(g.game)}</a> <span class="badge live">● Live</span></h3>
  ${g.title ? `<p>${esc(g.title)}</p>` : ''}
  <span class="world-meta">${esc(meta.join(' · '))}</span>
</li>`
}

/**
 * Live games on streams (12-10, the owner: "interconnected with openvibe.games as live games"): a game a streamer
 * runs on their stage over the stream, played by everyone watching. Each card opens the stream, where Play joins.
 */
export function liveGamesSection(d: HomeData): string {
  const games = d.liveGames ?? []
  if (!games.length) return ''
  return `<section class="home-sec" aria-labelledby="home-live-games">
  <h2 id="home-live-games">Live games on streams</h2>
  <p class="home-lede">Games running over a live stream right now. Open the stream and press Play: everyone watching plays in one world.</p>
  <ul class="world-grid">${games.map(liveGameCard).join('')}</ul>
</section>`
}

function steamRow(g: SteamGame): string {
  const price =
    g.discount_percent > 0 && g.original_price != null
      ? `<span class="off">−${g.discount_percent}%</span> ${esc(money(g.final_price, g.currency))} <s>${esc(money(g.original_price, g.currency))}</s>`
      : esc(money(g.final_price, g.currency))
  return `<li><a href="https://store.steampowered.com/app/${g.appid}/" rel="noopener" target="_blank">${
    g.header_image
      ? `<img src="${esc(g.header_image)}" alt="" width="120" height="56" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
      : '<span class="steam-art" aria-hidden="true"></span>'
  }<span class="steam-text"><b>${esc(g.name)}</b>${price ? `<span class="steam-price">${price}</span>` : ''}</span></a></li>`
}

/** The Steam lists (off the home since 2026-10-29: the "On Steam right now" card links them). */
export function steamSection(d: HomeData, now: number): string {
  const s = d.steam
  if (!s) return ''
  const deals = [...s.sale].sort((a, b) => b.discount_percent - a.discount_percent)
  const cols = [
    { id: 'home-steam-top', title: 'Top sellers', games: s.top },
    { id: 'home-steam-deals', title: 'Biggest deals', games: deals },
    { id: 'home-steam-new', title: 'New releases', games: s.new },
  ].filter((c) => c.games.length)
  if (!cols.length) return ''
  return `<section class="home-sec" aria-labelledby="home-steam">
  <h2 id="home-steam">On Steam right now</h2>
  <p class="home-lede">What sells, what's discounted and what just came out on Steam, with Steam's prices in US dollars${
    s.observed_at ? `, checked ${esc(ago(s.observed_at, now))}` : ''
  }. Each game opens its store page.</p>
  <div class="steam-cols">${cols
    .map(
      (c) => `<div class="steam-col">
    <h3 id="${c.id}">${c.title}</h3>
    <ol class="steam-list" aria-labelledby="${c.id}">${c.games.slice(0, 5).map(steamRow).join('')}</ol>
  </div>`,
    )
    .join('')}</div>
  <p class="home-more"><a class="card-link" href="/steam">All of Steam's lists</a></p>
</section>`
}

const HOW: readonly { title: string; text: string }[] = [
  {
    title: 'Open a game',
    text: 'Pick one above and press play. It loads in the tab, on a computer or a phone, with nothing to install.',
  },
  {
    title: 'Play as a guest',
    text: 'You get one character tied to this browser right away. No form, no email.',
  },
  {
    title: 'Sign in to keep it',
    text: 'An OpenVibe account keeps your characters and progress on every device and puts your name on the boards.',
  },
  {
    title: 'Earn and build',
    text: 'Achievements give items worn across OpenVibe, and the map editor lets you publish a world of your own.',
  },
]

function howSection(): string {
  return foldBlock({
    id: 'home-how',
    head: '<h2 id="home-how">How it works</h2>',
    html: `<section class="home-sec" aria-labelledby="home-how">
  <h2>How it works</h2>
  <ol class="how-steps">${HOW.map((s) => `<li><b>${esc(s.title)}</b><span>${esc(s.text)}</span></li>`).join('')}</ol>
</section>`,
  })
}

function faqSection(): string {
  return foldBlock({
    id: 'home-faq',
    head: '<h2 id="home-faq">Questions</h2>',
    html: `<section class="home-sec" aria-labelledby="home-faq">
  <h2>Questions</h2>
  <div class="faq">${HOME_FAQ.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('')}</div>
</section>`,
  })
}

/** The home page's JSON-LD beyond the site and game nodes discovery.ts already writes: the games and the FAQ. */
export function homeExtraJsonLd(site: string, playSite: string): unknown[] {
  const games = [
    {
      name: 'Scraplandia',
      url: `${playSite}/`,
      description: 'Multiplayer survival-building in the browser.',
    },
    {
      name: 'Salvage Rush',
      url: `${site}/play?game=salvage-rush`,
      description: `${SALVAGE_RUSH_PACK.game?.roundSeconds ?? 90}-second scrap-collecting rounds with a leaderboard.`,
    },
    {
      name: 'Vibe Heroes',
      url: `${site}/play/vibe-heroes`,
      description: 'An idle hero collector made for the phone.',
    },
    {
      name: 'Creator worlds',
      url: `${site}/worlds`,
      description: 'Worlds players built in the map editor and published.',
    },
    {
      name: 'On Steam right now',
      url: `${site}/steam`,
      description: "Steam's top sellers, deals and new releases.",
    },
  ]
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Games on OpenVibe.Games',
      url: `${site}/`,
      numberOfItems: games.length,
      itemListElement: games.map((g, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: g.name,
        url: g.url,
        description: g.description,
      })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: HOME_FAQ.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    },
  ]
}

/**
 * "Your stuff across OpenVibe" (the owner, 2026-10-25: see your inventory anywhere, Steam-style): the signed-in
 * person's items, badges and achievements in every game, drawn in the browser by openvibe-shared's profile panel for
 * whoever this site's /auth/me names. The page is one cached build for everyone, so the section ships hidden and the
 * panel shows it once drawn; for someone signed out it stays hidden. Left out until the pinned openvibe-shared has it.
 */
export function yourStuffSection(hasPanel = sharedFiles.isBrowserFile('profile-panel.js')): string {
  if (!hasPanel) return ''
  const v = (name: string): string => {
    try { return `?v=${sharedServe.hashOf(name)}` } catch { return '' }
  }
  return `<section class="home-sec" id="your-stuff" data-ov-profile-section hidden aria-labelledby="your-stuff-h">
<h2 id="your-stuff-h">Your stuff across OpenVibe</h2>
<p class="home-lede">Your items, badges and achievements in every game, the same on every OpenVibe site.</p>
<div data-ov-profile="me"><a href="https://openvibe.network/my">Your account</a></div>
<link rel="stylesheet" href="/shared/profile-panel.css${v('profile-panel.css')}">
<script src="/shared/profile-panel.js${v('profile-panel.js')}" defer></script>
</section>`
}

export function renderHome(
  d: HomeData,
  now: number,
  site = 'https://openvibe.games',
  playSite = 'https://play.openvibe.games',
): HomeParts {
  return {
    stats: renderStats(d),
    sections: [
      yourStuffSection(),
      liveGamesSection(d),
      boardsSection(d),
      achievementsSection(d),
      worldsSection(d, now),
      howSection(),
      faqSection(),
    ]
      .filter(Boolean)
      .join('\n'),
    jsonLd: homeExtraJsonLd(site, playSite),
  }
}

const EMPTY: HomeData = {
  online: { scraplandia: 0, salvageRush: 0, worlds: 0 },
  titles: [],
  boards: { haulWeek: [], haulAll: [], rushWeek: [], rushAll: [] },
  heroes: [],
  worlds: [],
  steam: null,
}

/** Reads every source at once; a source that fails or is slow leaves its section out, never the page. */
export async function gatherHome(src: HomeSources, log?: Pick<Logger, 'warn'>): Promise<HomeData> {
  const soft = <T>(name: string, p: Promise<T>, fallback: T): Promise<T> =>
    p.catch((err: unknown) => {
      log?.warn('home section unavailable', {
        section: name,
        error: err instanceof Error ? err.message : String(err),
      })
      return fallback
    })
  let online = EMPTY.online
  try {
    online = src.online()
  } catch {
    /* counts are optional */
  }
  const [titles, haulWeek, haulAll, rushWeek, rushAll, heroes, worlds, steam, liveGames] = await Promise.all([
    soft('titles', src.titles(), [] as PlayTitleSummary[]),
    soft('haul-week', src.board('scraplandia', 'week'), [] as BoardRow[]),
    soft('haul-all', src.board('scraplandia', 'all'), [] as BoardRow[]),
    soft('rush-week', src.board('salvage-rush', 'week'), [] as BoardRow[]),
    soft('rush-all', src.board('salvage-rush', 'all'), [] as BoardRow[]),
    soft('heroes', src.heroes(), [] as HomeData['heroes']),
    soft('worlds', src.worlds(), [] as CreatorWorld[]),
    soft('steam', src.steam(), null as SteamLists | null),
    src.liveGames ? soft('live-games', src.liveGames(), [] as LiveGame[]) : Promise.resolve([] as LiveGame[]),
  ])
  // Which worlds' cards may carry a views ref: read after the worlds; a failed or late read names none (and never holds
  // the build, which would hold every rebuild after it).
  const everyone = await boundedEveryone(src, worlds, log)
  return { online, titles, boards: { haulWeek, haulAll, rushWeek, rushAll }, heroes, worlds, everyone, steam, liveGames }
}

const STREAM_SLOT = /^[a-z0-9-]{1,40}$/
const USERNAME = /^[A-Za-z0-9_.-]{1,40}$/

interface LiveStreamRow {
  username?: unknown
  display_name?: unknown
  title?: unknown
  viewer_count?: unknown
  thumbnail_url?: unknown
  managed_stream_slug?: unknown
  stage_live?: unknown
}

interface StageTape {
  still?: boolean
  piece?: {
    head?: { game?: { name?: unknown } }
    frames?: { v?: { sprites?: { player?: unknown }[] } }[]
  } | null
}

/**
 * The Stage games live on streams now: Live's public stream list (a channel bound to a robot carries stage_live, its
 * stage's live tape on Bot), then each robot's live tape (public only for a stage on its stream) for the game's name and
 * who is playing. A tape still from a game that ended is not live. The six busiest, players and viewers together.
 */
export async function readLiveGames(
  liveUrl: string,
  botUrl: string,
  doFetch: typeof fetch = fetch,
): Promise<LiveGame[]> {
  const res = await doFetch(`${liveUrl}/api/streams`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(4_000),
  })
  if (!res.ok) throw new Error(`live ${res.status}`)
  const body = (await res.json()) as { streams?: LiveStreamRow[] }
  const bot = botUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const tapeOf = new RegExp(`^${bot}/stage/tape/(rob_[0-9A-Z]{26})\\?live=1$`)
  const bound = (body.streams ?? [])
    .map((s) => ({ s, m: typeof s.stage_live === 'string' ? tapeOf.exec(s.stage_live) : null }))
    .filter((x): x is { s: LiveStreamRow; m: RegExpExecArray } => x.m !== null)
    .slice(0, 12)
  const games = await Promise.all(
    bound.map(async ({ s, m }): Promise<LiveGame | null> => {
      try {
        const username = String(s.username ?? '')
        if (!USERNAME.test(username)) return null
        const r = await doFetch(`${botUrl}/stage/tape/${m[1]}/live.json`, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(3_000),
        })
        if (!r.ok) return null
        const tape = (await r.json()) as StageTape
        const name = tape.piece?.head?.game?.name
        if (tape.still || typeof name !== 'string' || !name.trim()) return null
        const last = [...(tape.piece?.frames ?? [])].reverse().find((f) => f.v)
        const players = new Set(
          (last?.v?.sprites ?? []).map((x) => x.player).filter((p): p is string => typeof p === 'string' && p !== ''),
        ).size
        const slot =
          typeof s.managed_stream_slug === 'string' && STREAM_SLOT.test(s.managed_stream_slug) && s.managed_stream_slug !== 'main'
            ? `/${s.managed_stream_slug}`
            : ''
        const thumb = typeof s.thumbnail_url === 'string' ? s.thumbnail_url : ''
        return {
          game: name.trim().slice(0, 60),
          players,
          username,
          displayName: String(s.display_name || username).slice(0, 60),
          title: String(s.title ?? '').slice(0, 120),
          viewers: Math.max(0, Number(s.viewer_count) || 0),
          watchUrl: `${liveUrl}/@${encodeURIComponent(username)}${slot}`,
          thumbnail: thumb.startsWith('/') ? `${liveUrl}${thumb}` : thumb.startsWith('https://') ? thumb : null,
        }
      } catch {
        return null
      }
    }),
  )
  return games
    .filter((g): g is LiveGame => g !== null)
    .sort((a, b) => b.players + b.viewers - (a.players + a.viewers))
    .slice(0, 6)
}

/** Play's public titles read, trimmed to what the home shows. */
export async function readPlayTitles(
  playUrl: string,
  doFetch: typeof fetch = fetch,
): Promise<PlayTitleSummary[]> {
  const res = await doFetch(`${playUrl}/api/v1/titles`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(5_000),
  })
  if (!res.ok) throw new Error(`play ${res.status}`)
  const body = (await res.json()) as {
    titles?: {
      id?: unknown
      name?: unknown
      players?: unknown
      achievements?: {
        id?: unknown
        name?: unknown
        description?: unknown
        unlocked_by?: unknown
      }[]
    }[]
  }
  return (body.titles ?? [])
    .filter((t) => typeof t.id === 'string' && typeof t.name === 'string')
    .map((t) => ({
      id: String(t.id),
      name: String(t.name),
      players: Math.max(0, Number(t.players) || 0),
      achievements: (t.achievements ?? [])
        .filter((a) => typeof a.id === 'string' && typeof a.name === 'string')
        .map((a) => ({
          id: String(a.id),
          name: String(a.name),
          description: String(a.description ?? ''),
          unlockedBy: Math.max(0, Number(a.unlocked_by) || 0),
        })),
    }))
}

/** The cached builder httpServer.ts asks for on every home request. */
export function createPortalHome(
  src: HomeSources,
  opts: { site?: string; playSite?: string; log?: Pick<Logger, 'warn'>; now?: () => number } = {},
): () => Promise<HomeParts> {
  const now = opts.now ?? Date.now
  let cached: { at: number; data: HomeData; parts: HomeParts } | null = null
  let building: Promise<HomeParts> | null = null
  // A source that is down is said once every ten minutes, not on every rebuild.
  const warned = new Map<string, number>()
  const log: Pick<Logger, 'warn'> | undefined = opts.log && {
    warn: (msg, meta) => {
      const key = String((meta as { section?: unknown } | undefined)?.section ?? msg)
      if (now() - (warned.get(key) ?? -Infinity) < 600_000) return
      warned.set(key, now())
      opts.log!.warn(msg, meta)
    },
  }
  const build = (): Promise<HomeParts> => {
    building ??= gatherHome(src, log)
      .then((data) => {
        const parts = renderHome(data, now(), opts.site, opts.playSite)
        cached = { at: now(), data, parts }
        return parts
      })
      .finally(() => {
        building = null
      })
    return building
  }
  /**
   * The cached build, with its world cards' views refs checked again first: which worlds are everyone's is read on
   * every request, so a world its owner set to Only me loses its ref at once, never after the next rebuild (and never
   * through the old copy served while one runs). A failed read, or one not back within AUDIENCE_WAIT_MS, names none.
   */
  const current = async (c: { at: number; data: HomeData; parts: HomeParts }): Promise<HomeParts> => {
    const before = c.data.everyone ?? new Set<string>()
    if (!c.data.worlds.length || (!src.everyone && !before.size)) return c.parts
    const everyone = await boundedEveryone(src, c.data.worlds, log)
    if (everyone.size === before.size && [...everyone].every((id) => before.has(id))) return c.parts
    const data = { ...c.data, everyone }
    const parts = renderHome(data, now(), opts.site, opts.playSite)
    if (cached === c) cached = { at: c.at, data, parts }
    return parts
  }
  return async () => {
    if (cached && now() - cached.at < CACHE_MS) return await current(cached)
    const stale = cached
    const next = build()
    if (stale) {
      next.catch(() => undefined)
      return await current(stale)
    }
    // Nothing built yet and the sources are slow: the sections that need no data (how it works, the questions).
    const bare = (): HomeParts => renderHome(EMPTY, now(), opts.site, opts.playSite)
    return Promise.race([
      next,
      new Promise<HomeParts>((resolve) => setTimeout(() => resolve(bare()), FIRST_WAIT_MS).unref()),
    ]).catch(bare)
  }
}
