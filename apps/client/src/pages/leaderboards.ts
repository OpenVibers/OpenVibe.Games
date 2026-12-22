/**
 * Leaderboards on OpenVibe.Games: every game's board, this week and all time.
 *
 * The data is Play's, read through this site's own route (/api/v1/play/titles/…); the page
 * never reads Play's tables. The query string carries the game, board and period so a link
 * opens the same board, and the old /leaderboard.html?game=… links keep working.
 *
 * When the site has a season (/api/v1/play/season), the games it covers also offer "This season" and "Outside the
 * season": those boards count only the scores tagged with the season, or only the others, so seasons never mix.
 *
 * The season's details never hold up a board: the board is read at once and the filter appears when they arrive. A
 * board asked for with a season (a link with ?season=) keeps that scope even when the details are slow or fail; it is
 * never swapped for all scores. The words naming the season come from the board's own answer, so a page opened
 * before the season changed never puts the old season's name over the new season's scores.
 */
export {}

interface PlayBoardDef {
  id: string
  name: string
  kind: 'best' | 'sum'
}

interface PlayTitle {
  id: string
  name: string
  url?: string
  summary?: string
  boards: PlayBoardDef[]
}

interface BoardPage {
  title: string
  title_name: string
  board: string
  name: string
  kind: 'best' | 'sum'
  period: 'all' | 'week'
  page: number
  pages: number
  total: number
  entries: { rank: number; name: string; score: number; signed_in: boolean }[]
  /** On a season board: the season the entries were counted for, with its first and last day. */
  season?: string
  first?: string
  last?: string
}

const gameTabs = document.getElementById('game-tabs') as HTMLElement
const boardTabs = document.getElementById('board-tabs') as HTMLElement
const periodTabs = document.getElementById('period-tabs') as HTMLElement
const seasonTabs = document.getElementById('season-tabs') as HTMLElement
const status = document.getElementById('status') as HTMLElement
const entries = document.getElementById('entries') as HTMLElement
const pageLabel = document.getElementById('page') as HTMLElement
const previous = document.getElementById('previous') as HTMLButtonElement
const next = document.getElementById('next') as HTMLButtonElement
const title = document.getElementById('title') as HTMLElement
const lede = document.getElementById('lede') as HTMLElement
const scoreHeader = document.getElementById('score-header') as HTMLElement
const playLink = document.getElementById('play-link') as HTMLAnchorElement

const query = new URLSearchParams(location.search)
const wantedGame = query.get('game') ?? ''
const wantedBoard = query.get('board') ?? ''
const wantedPeriod: 'all' | 'week' = query.get('period') === 'week' ? 'week' : 'all'
const wantedSeason = query.get('season')

interface SeasonInfo {
  id: string
  first: string
  last: string
  titles: string[]
}

let titles: PlayTitle[] = []
let game = wantedGame
let board = wantedBoard
let period: 'all' | 'week' = wantedPeriod
let seasonInfo: SeasonInfo | null = null
/** The season details: still being read, read (seasonInfo, null = no season), or the read failed (unknown). */
let seasonState: 'loading' | 'ready' | 'failed' = 'loading'
/** The season the board on screen was counted for, from that board's answer; null until it arrives. */
let shownSeason: { id: string; first: string | undefined; last: string | undefined } | null = null
let side: '' | 'in' | 'out' = wantedSeason === 'in' || wantedSeason === 'out' ? wantedSeason : ''
let page = 1
let loadId = 0

const num = (n: number): string => Number(n).toLocaleString('en-US')

function cell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement('td')
  if (className) {
    const span = document.createElement('span')
    span.className = className
    span.textContent = text
    td.append(span)
  } else td.textContent = text
  return td
}

function tabs(
  host: HTMLElement,
  items: { id: string; label: string }[],
  current: string,
  onPick: (id: string) => void,
): void {
  host.replaceChildren(
    ...items.map((item) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = item.label
      button.setAttribute('aria-pressed', String(item.id === current))
      button.addEventListener('click', () => {
        if (item.id !== current) onPick(item.id)
      })
      return button
    }),
  )
}

function currentTitle(): PlayTitle {
  return titles.find((t) => t.id === game) ?? titles.find((t) => t.boards.length)!
}

function setUrl(): void {
  const next = new URLSearchParams()
  next.set('game', game)
  if (board) next.set('board', board)
  if (period === 'week') next.set('period', 'week')
  if (side) next.set('season', side)
  history.replaceState(null, '', `${location.pathname}?${next.toString()}`)
}

/** Whether the season covers this game: true or false once the details are read, null while they are unknown. */
function seasonCovers(id: string): boolean | null {
  return seasonState === 'ready' ? !!seasonInfo?.titles.includes(id) : null
}

function selectGame(id: string): void {
  game = id
  // Picking a game the season does not cover leaves the season; while that is unknown the scope is kept.
  if (seasonCovers(id) === false) side = ''
  const t = currentTitle()
  board = t.boards[0]?.id ?? ''
  page = 1
  apply()
  setUrl()
  void load()
}

function selectBoard(id: string): void {
  board = id
  page = 1
  apply()
  setUrl()
  void load()
}

function selectPeriod(nextPeriod: 'all' | 'week'): void {
  period = nextPeriod
  page = 1
  apply()
  setUrl()
  void load()
}

function selectSeason(nextSide: '' | 'in' | 'out'): void {
  side = nextSide
  page = 1
  apply()
  setUrl()
  void load()
}

const day = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })

function apply(): void {
  const t = currentTitle()
  if (!t) return
  game = t.id
  // A scope that was asked for stays on screen (with its tabs, so "All scores" is one click away) even when the
  // season is unknown or does not cover the game; it is never silently replaced by all scores.
  seasonTabs.hidden = seasonCovers(t.id) !== true && !side
  seasonTabs.setAttribute('aria-busy', String(seasonState === 'loading'))
  for (const button of seasonTabs.querySelectorAll<HTMLButtonElement>('button[data-season]')) {
    button.setAttribute('aria-pressed', String((button.dataset.season ?? '') === side))
  }
  if (!t.boards.some((b) => b.id === board)) board = t.boards[0]?.id ?? ''
  const def = t.boards.find((b) => b.id === board)
  title.textContent = t.name
  renderLede(t)
  scoreHeader.textContent = def?.kind === 'sum' ? 'Total' : 'Best'
  playLink.href = t.url || '/play'
  playLink.textContent = `▶ Play ${t.name}`
  document.title = `${t.name} leaderboard · OpenVibe.Games`
  tabs(
    gameTabs,
    titles.filter((x) => x.boards.length).map((x) => ({ id: x.id, label: x.name })),
    game,
    selectGame,
  )
  tabs(
    boardTabs,
    t.boards.map((b) => ({ id: b.id, label: b.name })),
    board,
    selectBoard,
  )
  boardTabs.hidden = t.boards.length < 2
  for (const button of periodTabs.querySelectorAll<HTMLButtonElement>('button[data-period]')) {
    button.setAttribute('aria-pressed', String(button.dataset.period === period))
  }
}

/**
 * The intro under the title. A season board is named from the board's own answer (shownSeason), never from the
 * season details read separately, so the label and the scores always belong to the same season.
 */
function renderLede(t: PlayTitle): void {
  const boardSummary = t.summary
    ? period === 'week'
      ? t.summary
      : t.summary.replace(/\bweek['’]s\b/i, 'all-time')
    : ''
  let text = boardSummary
    ? `${boardSummary} ${period === 'week' ? 'This week, from Monday 00:00 UTC.' : 'All time.'}`
    : period === 'week'
      ? "This week's board, from Monday 00:00 UTC."
      : 'The all-time board.'
  if (side && shownSeason) {
    const { id, first, last } = shownSeason
    const span = first && last ? `${day(first)} to ${day(last)}` : ''
    text +=
      side === 'in'
        ? ` Only scores from the season ${id}${span ? `, ${span}` : ''}.`
        : ` Only scores from outside the season ${id}${span ? ` (${span})` : ''}.`
  } else if (side) {
    text += side === 'in' ? " Only this season's scores." : ' Only scores from outside the season.'
  }
  lede.textContent = text
}

async function load(): Promise<void> {
  const id = ++loadId
  const t = currentTitle()
  if (!t) return
  status.className = 'status'
  status.textContent = 'Loading…'
  entries.replaceChildren()
  previous.disabled = page === 1
  next.disabled = true
  pageLabel.textContent = `Page ${page}`
  if (shownSeason) {
    shownSeason = null
    renderLede(t)
  }
  if (side && seasonCovers(t.id) === false) {
    // The season details say there is no season board here: say so, and keep the scope that was asked for.
    status.className = 'status error'
    status.textContent = seasonInfo
      ? `${t.name} has no season board. Choose All scores to see every score.`
      : 'There is no season right now. Choose All scores to see every score.'
    return
  }
  try {
    const queryString = new URLSearchParams({ period, page: String(page) })
    if (side) queryString.set('season', side)
    const response = await fetch(
      `/api/v1/play/titles/${encodeURIComponent(t.id)}/boards/${encodeURIComponent(board)}?${queryString}`,
      { headers: { accept: 'application/json' } },
    )
    if (!response.ok) throw new Error(`unavailable: ${response.status}`)
    const data = (await response.json()) as BoardPage
    if (id !== loadId) return
    if (side) {
      shownSeason =
        typeof data.season === 'string' && data.season
          ? { id: data.season, first: data.first, last: data.last }
          : null
      renderLede(t)
    }
    for (const entry of data.entries) {
      const row = document.createElement('tr')
      if (entry.rank <= 3) row.className = `top-${entry.rank}`
      const player = cell(entry.name, 'name')
      if (!entry.signed_in) {
        const guest = document.createElement('span')
        guest.className = 'guest'
        guest.textContent = 'guest'
        player.append(guest)
      }
      row.append(cell(String(entry.rank), 'rank'), player, cell(num(entry.score)))
      entries.append(row)
    }
    status.textContent = data.entries.length
      ? ''
      : side
        ? 'No scores here yet. Play a round and take first place.'
        : period === 'week'
          ? 'Nobody has scored this week yet. Play a round and take first place.'
          : 'Nobody has scored yet. Play a round and take first place.'
    pageLabel.textContent = `Page ${page} of ${data.pages}`
    previous.disabled = page <= 1
    next.disabled = page >= data.pages
  } catch {
    if (id !== loadId) return
    status.className = 'status error'
    status.textContent = side
      ? 'The season board is unavailable right now. Try again in a minute.'
      : 'The leaderboard is unavailable right now. Try again in a minute.'
    pageLabel.textContent = `Page ${page}`
  }
}

for (const button of periodTabs.querySelectorAll<HTMLButtonElement>('button[data-period]')) {
  button.addEventListener('click', () => {
    const chosen = button.dataset.period === 'week' ? 'week' : 'all'
    if (chosen !== period) selectPeriod(chosen)
  })
}

for (const button of seasonTabs.querySelectorAll<HTMLButtonElement>('button[data-season]')) {
  button.addEventListener('click', () => {
    const chosen =
      button.dataset.season === 'in' ? 'in' : button.dataset.season === 'out' ? 'out' : ''
    if (chosen !== side) selectSeason(chosen)
  })
}

/**
 * Reads the site's season on its own, without holding up the board. A failed read is "unknown", not "no season": the
 * filter stays hidden unless a scope was asked for, and a scope that was asked for is kept.
 */
async function loadSeason(): Promise<void> {
  try {
    const response = await fetch('/api/v1/play/season', { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`unavailable: ${response.status}`)
    seasonInfo = ((await response.json()) as { season: SeasonInfo | null }).season ?? null
    seasonState = 'ready'
  } catch {
    seasonState = 'failed'
  }
  const t = titles.length ? currentTitle() : null
  if (!t) return // start() draws the tabs once the games are read
  apply()
  if (side && seasonCovers(t.id) === false) void load()
}

previous.addEventListener('click', () => {
  if (page > 1) {
    page--
    void load()
  }
})

next.addEventListener('click', () => {
  page++
  void load()
})

async function start(): Promise<void> {
  void loadSeason()
  try {
    const response = await fetch('/api/v1/play/titles', { headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`unavailable: ${response.status}`)
    titles = ((await response.json()) as { titles: PlayTitle[] }).titles.filter(
      (t) => t.boards.length,
    )
    const first = titles[0]
    if (!first) {
      status.textContent = 'No game has a board yet.'
      return
    }
    if (!titles.some((t) => t.id === game)) game = first.id
    apply()
    setUrl()
    await load()
  } catch {
    status.className = 'status error'
    status.textContent = 'The leaderboards are unavailable right now. Try again in a minute.'
  }
}

void start()
