/**
 * A season: a named stretch of time whose rounds and hauls are compared only with each other (plan card 85, GAMES-02).
 *
 * GAMES_SEASON=<id>,<first day>,<day after the last>, e.g. `winter-2027,2027-01-04,2027-03-29` (UTC dates, the end is
 * not part of the season). Unset means no season: nothing is tagged and the leaderboards show no season filter.
 * Every round result and haul is tagged with the season it finished in when it is recorded, so a later change to the
 * setting never moves an old score into or out of a season.
 */
export interface Season {
  id: string
  /** First moment of the season (UTC ms). */
  start: number
  /** First moment after the season (UTC ms). */
  end: number
}

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function day(value: string): number {
  const ms = DAY_RE.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value)
    throw new Error(`GAMES_SEASON: ${JSON.stringify(value)} is not a YYYY-MM-DD date`)
  return ms
}

/** The configured season, or null when GAMES_SEASON is unset or empty. A malformed value stops the start. */
export function parseSeason(raw: string | undefined): Season | null {
  if (!raw?.trim()) return null
  const [id = '', start = '', end = '', ...rest] = raw.split(',').map((part) => part.trim())
  if (!ID_RE.test(id) || rest.length)
    throw new Error('GAMES_SEASON must be <id>,<YYYY-MM-DD>,<YYYY-MM-DD> with a lower-case id')
  const season = { id, start: day(start), end: day(end) }
  if (season.end <= season.start) throw new Error('GAMES_SEASON must end after it starts')
  return season
}

/** The season a score finished at `at` belongs to, or null outside it. */
export function seasonAt(season: Season | null, at: number): string | null {
  return season && at >= season.start && at < season.end ? season.id : null
}
