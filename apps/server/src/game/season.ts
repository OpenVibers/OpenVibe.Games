/**
 * A season: a named stretch of days whose scores get a board of their own (plan card 85, GAMES-02).
 *
 * GAMES_SEASON=<id>,<first day>,<last day> (UTC dates, both days counted). Unset means no season: no
 * season tabs and no season reads. Inside or outside is decided by when each score finished, so rounds
 * and hauls recorded before seasons existed are placed too. Play's boards have no season, so these
 * boards read Games' own rows, and they count only the scores Play's public boards would take.
 */
import { sql, type Db, type Sql } from 'openvibe-sdk/db'
import { playEligible } from '../platform/playSync.js'

export interface Season {
  id: string
  first: string
  last: string
  startMs: number
  /** The first moment after the last day. */
  endMs: number
}

export type SeasonSide = 'in' | 'out'

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const DAY_MS = 86_400_000
const PAGE_SIZE = 25

function day(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return new Date(ms).toISOString().slice(0, 10) === text ? ms : null
}

/** The season from GAMES_SEASON; null when unset. A value that can't be read stops the start. */
export function parseSeason(raw: string | undefined): Season | null {
  if (raw === undefined || raw.trim() === '') return null
  const [id = '', first = '', last = '', ...rest] = raw.split(',').map((part) => part.trim())
  const startMs = day(first)
  const lastMs = day(last)
  if (!ID_RE.test(id) || startMs === null || lastMs === null || lastMs < startMs || rest.length) {
    throw new Error(
      'GAMES_SEASON must be <id>,<first day>,<last day>, e.g. winter-2027,2027-01-01,2027-03-31',
    )
  }
  return { id, first, last, startMs, endMs: lastMs + DAY_MS }
}

/** The boards a season splits: the two Games records itself (Salvage Rush's best round, Scraplandia's hauls). */
const BOARDS = {
  'salvage-rush/best': {
    kind: 'best',
    table: sql`game_round_results`,
    game: sql`game_id = 'salvage-rush' AND`,
  },
  'scraplandia/haul': { kind: 'sum', table: sql`game_hauls`, game: sql`` },
} as const
type BoardKey = keyof typeof BOARDS

function boardOf(title: string, board: string): (typeof BOARDS)[BoardKey] | null {
  const key = `${title}/${board}`
  return Object.hasOwn(BOARDS, key) ? BOARDS[key as BoardKey] : null
}

export interface SeasonBoardPage {
  title: string
  board: string
  kind: 'best' | 'sum'
  period: 'all'
  side: SeasonSide
  season: { id: string; first: string; last: string }
  page: number
  pages: number
  total: number
  entries: { rank: number; name: string; score: number; signed_in: boolean }[]
}

export interface SeasonReads {
  season: Season
  /** Players with a counted score inside and outside the season; null for a board the season doesn't split. */
  counts(title: string, board: string): Promise<{ in: number; out: number } | null>
  /** One page of the board inside or outside the season; null for a board the season doesn't split. */
  board(
    title: string,
    board: string,
    side: SeasonSide,
    page: number,
  ): Promise<SeasonBoardPage | null>
}

export function seasonReads(db: Db, season: Season): SeasonReads {
  const inside = sql`(finished_at >= ${season.startMs} AND finished_at < ${season.endMs})`
  return {
    season,
    async counts(title, board) {
      const def = boardOf(title, board)
      if (!def) return null
      const row = await db.one<{ inside: number | string; outside: number | string }>(sql`
        SELECT COUNT(DISTINCT account_key) FILTER (WHERE ${inside})::bigint AS inside,
               COUNT(DISTINCT account_key) FILTER (WHERE NOT ${inside})::bigint AS outside
        FROM ${def.table} WHERE ${def.game} ${playEligible(sql`account_key`)}
      `)
      return { in: Number(row.inside), out: Number(row.outside) }
    },
    async board(title, board, side, page) {
      const def = boardOf(title, board)
      if (!def) return null
      const where = sql`${def.game} ${playEligible(sql`account_key`)} AND ${side === 'in' ? inside : sql`NOT ${inside}`}`
      // Best: each player's best round and when they first reached it. Sum: each player's total and their last haul.
      const scored: Sql =
        def.kind === 'best'
          ? sql`SELECT DISTINCT ON (account_key) account_key, score::bigint AS score, finished_at AS at
                FROM ${def.table} WHERE ${where} ORDER BY account_key, score DESC, finished_at ASC`
          : sql`SELECT account_key, SUM(score)::bigint AS score, MAX(finished_at) AS at
                FROM ${def.table} WHERE ${where} GROUP BY account_key`
      const offset = (page - 1) * PAGE_SIZE
      // One statement, so the count and the rows come from the same moment. The name is the player's latest.
      const rows = await db.many<{
        total: number | string
        rank: number | string | null
        score: number | string | null
        account_key: string | null
        name: string | null
      }>(sql`
        WITH scored AS (${scored}),
        ranked AS (
          SELECT account_key, score, ROW_NUMBER() OVER (ORDER BY score DESC, at ASC, account_key ASC) AS rank
          FROM scored
        ),
        counted AS (SELECT COUNT(*)::bigint AS total FROM scored),
        paged AS (SELECT * FROM ranked WHERE rank > ${offset} AND rank <= ${offset + PAGE_SIZE})
        SELECT c.total, p.rank, p.score, p.account_key,
          (SELECT n.player_name FROM ${def.table} n WHERE ${def.game} n.account_key = p.account_key
           ORDER BY n.finished_at DESC LIMIT 1) AS name
        FROM counted c LEFT JOIN paged p ON true
        ORDER BY p.rank
      `)
      const total = Number(rows[0]?.total ?? 0)
      return {
        title,
        board,
        kind: def.kind,
        period: 'all',
        side,
        season: { id: season.id, first: season.first, last: season.last },
        page,
        pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
        total,
        entries: rows
          .filter((row) => row.account_key !== null)
          .map((row) => ({
            rank: Number(row.rank),
            name: row.name || 'Player',
            score: Number(row.score),
            signed_in: String(row.account_key).startsWith('usr_'),
          })),
      }
    },
  }
}
