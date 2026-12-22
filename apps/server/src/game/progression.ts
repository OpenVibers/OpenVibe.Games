import { sql, type Db } from 'openvibe-sdk/db'
import { accountKey } from '@openvibe/persistence'
import { SCRAPLANDIA_PACK } from '@openvibe/content'
import { SALVAGE_RUSH_PACK } from '@openvibe/content/salvage-rush'
import type { RoundResult } from './salvageRush.js'
import { seasonAt, type Season } from './season.js'

export const GAMES = ['scraplandia', 'salvage-rush'] as const
export type GameId = (typeof GAMES)[number]
export function isGameId(value: string): value is GameId {
  return GAMES.some((id) => id === value)
}

const definitions = {
  scraplandia: SCRAPLANDIA_PACK.achievements ?? [],
  'salvage-rush': SALVAGE_RUSH_PACK.game?.achievements ?? [],
}

export function earnedAchievements(game: GameId, result: RoundResult): string[] {
  if (game !== 'salvage-rush') return []
  return definitions['salvage-rush']
    .filter(
      (def) =>
        (def.criterion.minScore === undefined || result.score >= def.criterion.minScore) &&
        (def.criterion.minRank === undefined || result.rank <= def.criterion.minRank),
    )
    .map((def) => def.id)
}

/** Scraplandia haul achievements, evaluated after a haul is recorded. */
export function earnedHaulAchievements(score: number, weeklyScore: number): string[] {
  return definitions.scraplandia
    .filter((def) => {
      if (def.criterion.event === 'haul_recorded') {
        return def.criterion.minScore === undefined || score >= def.criterion.minScore
      }
      if (def.criterion.event === 'haul_week') {
        return weeklyScore >= def.criterion.minScore
      }
      return false
    })
    .map((def) => def.id)
}

/** A server-confirmed step past the first haul (never a client message). */
export type Milestone =
  | { event: 'contract_completed' }
  | { event: 'crop_harvested' }
  | { event: 'skill_level'; skill: string; level: number }

/** Scraplandia achievements a milestone earns. */
export function earnedMilestoneAchievements(milestone: Milestone): string[] {
  return definitions.scraplandia
    .filter((def) => {
      const c = def.criterion
      if (c.event !== milestone.event) return false
      if (c.event === 'skill_level' && milestone.event === 'skill_level') {
        return (
          milestone.level >= c.minLevel && (c.skill === undefined || c.skill === milestone.skill)
        )
      }
      return true
    })
    .map((def) => def.id)
}

/** Record unlocked Scraplandia achievements (idempotent per account). */
export async function recordUnlocks(
  db: Db,
  key: string,
  achievements: readonly string[],
  now: number,
): Promise<void> {
  const account = accountKey(key)
  for (const achievement of achievements) {
    await db.exec(sql`
      INSERT INTO game_achievements (game_id, achievement_id, account_key, unlocked_at)
      VALUES ('scraplandia', ${achievement}, ${account}, ${now})
      ON CONFLICT (game_id, achievement_id, account_key) DO NOTHING
    `)
  }
}

function weekStartMs(now: number): number {
  const date = new Date(now)
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() - ((date.getUTCDay() + 6) % 7),
  )
}

/** Server join event: once per account, regardless of how many characters or sessions join. */
export async function recordJoined(db: Db, key: string, now: number): Promise<void> {
  const account = accountKey(key)
  for (const def of definitions.scraplandia) {
    if (def.criterion.event !== 'player_joined') continue
    await db.exec(sql`
      INSERT INTO game_achievements (game_id, achievement_id, account_key, unlocked_at)
      VALUES ('scraplandia', ${def.id}, ${account}, ${now})
      ON CONFLICT (game_id, achievement_id, account_key) DO NOTHING
    `)
  }
}

/** One row of a finished round, as the round's own board shows it. */
export interface RoundRow {
  /** The account the row belongs to (hashed, never the person's id). */
  accountKey: string
  playerName: string
  score: number
  rank: number
  finishedAt: number
}

/**
 * The rows of one finished round, in rank order. These are the rows the server wrote when the round
 * ended, so the board a player sees is the round that really happened.
 */
export async function roundRows(
  db: Db,
  game: GameId,
  roundId: string,
): Promise<RoundRow[]> {
  const rows = await db.many<{
    account_key: string
    player_name: string
    score: number
    rank: number
    finished_at: number
  }>(sql`
    SELECT account_key, player_name, score, rank, finished_at
    FROM game_round_results
    WHERE game_id = ${game} AND round_id = ${roundId}
    ORDER BY rank ASC, score DESC, player_name ASC
  `)
  return rows.map((row) => ({
    accountKey: row.account_key,
    playerName: row.player_name,
    score: Number(row.score) || 0,
    rank: Number(row.rank) || 0,
    finishedAt: Number(row.finished_at) || 0,
  }))
}

/**
 * The player's own best round for a game, from the row we keep. Null when they have no round on
 * record: not measured yet is said plainly rather than shown as a zero.
 */
export async function playerBestScore(
  db: Db,
  game: GameId,
  key: string,
): Promise<number | null> {
  const account = accountKey(key)
  const rows = await db.many<{ score: number }>(sql`
    SELECT score FROM game_best_scores WHERE game_id = ${game} AND account_key = ${account}
  `)
  const score = Number(rows[0]?.score)
  return Number.isFinite(score) ? score : null
}

/** The player's own best row for a game: the score and the name the board shows. */
export async function playerBest(
  db: Db,
  game: GameId,
  key: string,
): Promise<{ score: number; name: string } | null> {
  const account = accountKey(key)
  const rows = await db.many<{ score: number; player_name: string }>(sql`
    SELECT score, player_name FROM game_best_scores
    WHERE game_id = ${game} AND account_key = ${account}
  `)
  const row = rows[0]
  if (!row) return null
  const score = Number(row.score)
  if (!Number.isFinite(score)) return null
  return { score, name: String(row.player_name ?? '') }
}

/**
 * The place a score of this size sits on the board: one more than the number of players with a better
 * best. Counted from the rows we keep, so it is the rank of the same board the page shows.
 */
export async function playerBestRank(
  db: Db,
  game: GameId,
  score: number,
): Promise<number> {
  const rows = await db.many<{ better: number }>(sql`
    SELECT COUNT(*)::bigint AS better FROM game_best_scores
    WHERE game_id = ${game} AND score > ${score}
  `)
  return (Number(rows[0]?.better) || 0) + 1
}

/** What a recorded score was played on: the world's version (content digest) and its season, null when unknown. */
export interface ScoreTag {
  version: string | null
  season: string | null
}
const UNTAGGED: ScoreTag = { version: null, season: null }

/** The only writer for scores; called by the server's completed-round hook. */
export async function recordRound(
  db: Db,
  game: GameId,
  roundId: string,
  results: readonly RoundResult[],
  now: number,
  tag: ScoreTag = UNTAGGED,
): Promise<void> {
  await db.tx(async () => {
    for (const result of results) {
      const key = accountKey(result.key)
      await db.exec(sql`
        INSERT INTO game_round_results (game_id, round_id, account_key, player_name, score, rank, finished_at, world_version, season)
        VALUES (${game}, ${roundId}, ${key}, ${result.name}, ${result.score}, ${result.rank}, ${now}, ${tag.version}, ${tag.season})
        ON CONFLICT (game_id, round_id, account_key) DO NOTHING
      `)
      await db.exec(sql`
        INSERT INTO game_best_scores (game_id, account_key, player_name, score, finished_at)
        VALUES (${game}, ${key}, ${result.name}, ${result.score}, ${now})
        ON CONFLICT (game_id, account_key) DO UPDATE SET
          player_name = excluded.player_name, score = excluded.score, finished_at = excluded.finished_at
        WHERE excluded.score > game_best_scores.score
      `)
      for (const achievement of earnedAchievements(game, result)) {
        await db.exec(sql`
          INSERT INTO game_achievements (game_id, achievement_id, account_key, unlocked_at)
          VALUES (${game}, ${achievement}, ${key}, ${now})
          ON CONFLICT (game_id, achievement_id, account_key) DO NOTHING
        `)
      }
    }
  })
}

/** Record one successful extraction haul (Scraplandia); zero-value extractions are not recorded. */
export async function recordHaul(
  db: Db,
  key: string,
  extractionId: string,
  name: string,
  score: number,
  now: number,
  tag: ScoreTag = UNTAGGED,
): Promise<void> {
  if (score <= 0) return
  await db.tx(async () => {
    const account = accountKey(key)
    await db.exec(sql`
      INSERT INTO game_hauls (account_key, extraction_id, player_name, score, finished_at, world_version, season)
      VALUES (${account}, ${extractionId}, ${name}, ${score}, ${now}, ${tag.version}, ${tag.season})
      ON CONFLICT (account_key, extraction_id) DO NOTHING
    `)
    const weekStart = weekStartMs(now)
    const rows = await db.many<{ total: number }>(sql`
      SELECT COALESCE(SUM(score), 0)::bigint AS total FROM game_hauls
      WHERE account_key = ${account} AND finished_at >= ${weekStart}
    `)
    const weeklyScore = Number(rows[0]?.total ?? 0)
    for (const achievement of earnedHaulAchievements(score, weeklyScore)) {
      await db.exec(sql`
        INSERT INTO game_achievements (game_id, achievement_id, account_key, unlocked_at)
        VALUES ('scraplandia', ${achievement}, ${account}, ${now})
        ON CONFLICT (game_id, achievement_id, account_key) DO NOTHING
      `)
    }
  })
}

/** Write-behind for completed rounds. Failed writes stay queued for retry and shutdown drain. */
export class GameProgressWriter {
  private readonly pending = new Map<
    string,
    { results: RoundResult[]; finishedAt: number; tag: ScoreTag }
  >()
  private readonly joined = new Map<string, number>()
  private readonly hauls = new Map<
    string,
    {
      key: string
      name: string
      score: number
      extractionId: string
      finishedAt: number
      tag: ScoreTag
    }
  >()
  /** Achievement unlocks from milestones, one entry per account and achievement. */
  private readonly unlocks = new Map<string, { key: string; achievement: string; at: number }>()
  private inFlight: Promise<void> | null = null
  private readonly timer: ReturnType<typeof setInterval>

  constructor(
    private readonly db: Db,
    private readonly onError: (error: unknown) => void,
    private readonly afterCommit?: (subject: string) => void,
    /** GAMES_SEASON: the season a score is tagged with when it finishes inside it. */
    private readonly season: Season | null = null,
  ) {
    this.timer = setInterval(() => void this.flush().catch(onError), 2000)
    this.timer.unref()
  }

  private tag(version: string | null, at: number): ScoreTag {
    return { version, season: seasonAt(this.season, at) }
  }

  /** A finished round; `version` is the world version it was played on. */
  submit(roundId: string, results: RoundResult[], version: string | null = null): void {
    const finishedAt = Date.now()
    this.pending.set(roundId, { results, finishedAt, tag: this.tag(version, finishedAt) })
    void this.flush().catch(this.onError)
  }

  submitJoined(key: string): void {
    if (!this.joined.has(key)) this.joined.set(key, Date.now())
    void this.flush().catch(this.onError)
  }

  submitHaul(
    extractionId: string,
    key: string,
    name: string,
    score: number,
    version: string | null = null,
  ): void {
    if (score <= 0) return
    const finishedAt = Date.now()
    this.hauls.set(`${accountKey(key)}\u0000${extractionId}`, {
      key,
      name,
      score,
      extractionId,
      finishedAt,
      tag: this.tag(version, finishedAt),
    })
    void this.flush().catch(this.onError)
  }

  submitMilestone(key: string, milestone: Milestone): void {
    const earned = earnedMilestoneAchievements(milestone)
    if (earned.length === 0) return
    const now = Date.now()
    for (const achievement of earned) {
      const id = `${accountKey(key)}\u0000${achievement}`
      if (!this.unlocks.has(id)) this.unlocks.set(id, { key, achievement, at: now })
    }
    void this.flush().catch(this.onError)
  }

  async flush(): Promise<void> {
    if (this.inFlight) return this.inFlight
    this.inFlight = (async () => {
      while (
        this.pending.size > 0 ||
        this.joined.size > 0 ||
        this.hauls.size > 0 ||
        this.unlocks.size > 0
      ) {
        for (const [roundId, entry] of this.pending) {
          await recordRound(
            this.db,
            'salvage-rush',
            roundId,
            entry.results,
            entry.finishedAt,
            entry.tag,
          )
          this.pending.delete(roundId)
          for (const result of entry.results) this.afterCommit?.(result.key)
        }
        for (const [id, haul] of this.hauls) {
          await recordHaul(
            this.db,
            haul.key,
            haul.extractionId,
            haul.name,
            haul.score,
            haul.finishedAt,
            haul.tag,
          )
          this.hauls.delete(id)
          this.afterCommit?.(haul.key)
        }
        for (const [key, at] of this.joined) {
          await recordJoined(this.db, key, at)
          this.joined.delete(key)
          this.afterCommit?.(key)
        }
        for (const [id, unlock] of this.unlocks) {
          await recordUnlocks(this.db, unlock.key, [unlock.achievement], unlock.at)
          this.unlocks.delete(id)
          this.afterCommit?.(unlock.key)
        }
      }
    })()
    try {
      await this.inFlight
    } finally {
      this.inFlight = null
    }
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    await this.flush()
  }
}

export async function playerAchievements(db: Db, token: string) {
  const key = accountKey(token)
  const unlocked = await db.many<{
    game_id: string
    achievement_id: string
    unlocked_at: number
  }>(sql`
    SELECT game_id, achievement_id, unlocked_at FROM game_achievements
    WHERE account_key = ${key} ORDER BY unlocked_at, game_id, achievement_id
  `)
  return GAMES.map((game) => ({
    game,
    achievements: definitions[game].map((def) => ({
      ...def,
      unlockedAt:
        unlocked.find((row) => row.game_id === game && row.achievement_id === def.id)
          ?.unlocked_at ?? null,
    })),
  }))
}

/** A board page in Play's shape (the Leaderboards page draws both the same way). */
export interface SeasonBoardPage {
  /** The season the rows were counted for, with its first and last day (UTC, YYYY-MM-DD): the page labels the board
   * from these, so the label always names the season the entries belong to. */
  season: string
  first: string
  last: string
  side: 'in' | 'out'
  period: 'all' | 'week'
  page: number
  pages: number
  total: number
  entries: { rank: number; name: string; score: number; signed_in: boolean }[]
}

const SEASON_PAGE = 25
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/**
 * One game's board from the rows recorded here, counting only scores tagged with the season (`in`) or only the others
 * (`out`: before the season, after it, or before tagging existed). Salvage Rush ranks each player's best round,
 * Scraplandia sums their hauls, as their Play boards do. Each player is shown under the latest name they played with
 * in that game, not the name they had when the counted score was made. A row's account key is never sent, only its name.
 *
 * The count and the page's rows are read in one statement, so they come from one snapshot: a score recorded while the
 * page is read never makes the page count and the rows disagree.
 */
export async function seasonBoard(
  db: Db,
  game: GameId,
  season: Season,
  side: 'in' | 'out',
  period: 'all' | 'week',
  page: number,
  now: number,
): Promise<SeasonBoardPage> {
  const inside = side === 'in'
  const since = period === 'week' ? weekStartMs(now) : -1
  const offset = (page - 1) * SEASON_PAGE
  const id = season.id
  const board =
    game === 'salvage-rush'
      ? sql`
        SELECT DISTINCT ON (account_key) account_key, score, finished_at AS at
        FROM game_round_results
        WHERE game_id = 'salvage-rush' AND finished_at >= ${since}
          AND ((${inside}::boolean AND season = ${id}) OR (NOT ${inside}::boolean AND season IS DISTINCT FROM ${id}))
        ORDER BY account_key, score DESC, finished_at ASC`
      : sql`
        SELECT account_key, SUM(score)::bigint AS score, MAX(finished_at) AS at
        FROM game_hauls
        WHERE finished_at >= ${since}
          AND ((${inside}::boolean AND season = ${id}) OR (NOT ${inside}::boolean AND season IS DISTINCT FROM ${id}))
        GROUP BY account_key`
  const names =
    game === 'salvage-rush'
      ? sql`
        SELECT DISTINCT ON (n.account_key) n.account_key, n.player_name
        FROM game_round_results n JOIN paged p ON p.account_key = n.account_key
        WHERE n.game_id = 'salvage-rush'
        ORDER BY n.account_key, n.finished_at DESC, n.round_id DESC`
      : sql`
        SELECT DISTINCT ON (n.account_key) n.account_key, n.player_name
        FROM game_hauls n JOIN paged p ON p.account_key = n.account_key
        ORDER BY n.account_key, n.finished_at DESC, n.extraction_id DESC`
  const rows = await db.many<{
    total: number | string
    account_key: string | null
    player_name: string | null
    score: number | string | null
  }>(sql`
    WITH board AS (${board}),
    counted AS (SELECT COUNT(*)::bigint AS total FROM board),
    paged AS (
      SELECT account_key, score, at FROM board
      ORDER BY score DESC, at ASC, account_key ASC LIMIT ${SEASON_PAGE} OFFSET ${offset}
    ),
    names AS (${names})
    SELECT c.total, p.account_key, names.player_name, p.score
    FROM counted c
    LEFT JOIN paged p ON true
    LEFT JOIN names ON names.account_key = p.account_key
    ORDER BY p.score DESC, p.at ASC, p.account_key ASC
  `)
  const total = Number(rows[0]?.total) || 0
  const found = rows.filter((row): row is typeof row & { account_key: string } => !!row.account_key)
  return {
    season: id,
    first: isoDay(season.start),
    last: isoDay(season.end - 86_400_000),
    side,
    period,
    page,
    pages: Math.max(1, Math.ceil(total / SEASON_PAGE)),
    total,
    entries: found.map((row, i) => ({
      rank: offset + i + 1,
      name: String(row.player_name ?? '').slice(0, 40) || 'Player',
      score: Number(row.score) || 0,
      signed_in: row.account_key.startsWith('usr_'),
    })),
  }
}
