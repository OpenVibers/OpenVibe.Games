import { describe, expect, it } from 'vitest'
import { openTestDb } from '@openvibe/persistence/testing'
import { sql, type Db } from 'openvibe-sdk/db'
import { recordHaul, recordRound } from './progression.js'
import { parseSeason, seasonReads } from './season.js'

const day = (text: string, hour = 12): number =>
  Date.parse(`${text}T${String(hour).padStart(2, '0')}:00:00Z`)
const KIM = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
const LEE = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ1'
const NETWORK_GUEST = 'gst_01JABCDEFGHJKMNPQRSTVWXYZ2'
const round = (db: Db, id: string, at: number, rows: [string, string, number][]) =>
  recordRound(
    db,
    'salvage-rush',
    id,
    rows.map(([key, name, score], i) => ({ key, name, score, rank: i + 1 })),
    at,
  )

describe('seasons', () => {
  it('reads GAMES_SEASON with both days counted, and refuses a value it cannot read', () => {
    expect(parseSeason(undefined)).toBeNull()
    expect(parseSeason(' ')).toBeNull()
    const s = parseSeason('winter-2027, 2027-01-01, 2027-03-31')!
    expect(s).toMatchObject({ id: 'winter-2027', first: '2027-01-01', last: '2027-03-31' })
    expect(s.startMs).toBe(Date.parse('2027-01-01T00:00:00Z'))
    expect(s.endMs).toBe(Date.parse('2027-04-01T00:00:00Z'))
    for (const bad of [
      'Winter,2027-01-01,2027-03-31',
      'winter,2027-02-30,2027-03-31',
      'winter,2027-03-31,2027-01-01',
      'winter,2027-01-01',
      'winter,2027-01-01,2027-03-31,extra',
    ])
      expect(() => parseSeason(bad)).toThrow(/GAMES_SEASON/)
  })

  it('splits the best-round board inside and outside the season, counting only what Play would take', async () => {
    const db = await openTestDb()
    const reads = seasonReads(db, parseSeason('winter-2027,2027-01-01,2027-01-31')!)
    // Before the season (also how every round recorded before seasons existed is placed), on its first and last
    // day, and the first moment after it.
    await round(db, 'r1', day('2026-12-31', 23), [
      [KIM, 'Kim', 40],
      [LEE, 'Lee', 30],
    ])
    await round(db, 'r2', day('2027-01-01', 0), [
      [LEE, 'Lee', 12],
      [KIM, 'Kim', 11],
    ])
    await round(db, 'r3', day('2027-01-31', 23), [
      [NETWORK_GUEST, 'Ada', 11],
      [KIM, 'Kim', 3],
    ])
    await round(db, 'r4', Date.parse('2027-02-01T00:00:00Z'), [[LEE, 'Lee', 50]])
    // A row whose key Play's boards refuse is never counted or shown.
    await db.exec(sql`
      INSERT INTO game_round_results (game_id, round_id, account_key, player_name, score, rank, finished_at)
      VALUES ('salvage-rush', 'r2', 'legacy key', 'Old', 99, 1, ${day('2027-01-02')})
    `)

    const inside = await reads.board('salvage-rush', 'best', 'in', 1)
    expect(inside).toMatchObject({ side: 'in', total: 3, pages: 1, season: { id: 'winter-2027' } })
    // A tie goes to whoever reached the score first: Kim's 11 came a month before Ada's.
    expect(inside!.entries.map((e) => [e.rank, e.name, e.score, e.signed_in])).toEqual([
      [1, 'Lee', 12, true],
      [2, 'Kim', 11, true],
      [3, 'Ada', 11, false],
    ])
    const outside = await reads.board('salvage-rush', 'best', 'out', 1)
    expect(outside!.entries.map((e) => [e.name, e.score])).toEqual([
      ['Lee', 50],
      ['Kim', 40],
    ])
    expect(await reads.counts('salvage-rush', 'best')).toEqual({ in: 3, out: 2 })

    // Past the last page: no rows, and still the true total.
    expect(await reads.board('salvage-rush', 'best', 'in', 2)).toMatchObject({
      total: 3,
      pages: 1,
      entries: [],
    })
    // A board the season doesn't split is not answered with an empty one.
    expect(await reads.board('vibe-heroes', 'stage', 'in', 1)).toBeNull()
    expect(await reads.counts('vibe-heroes', 'stage')).toBeNull()
  })

  it('sums hauls per side, under the name the player has now', async () => {
    const db = await openTestDb()
    const reads = seasonReads(db, parseSeason('winter-2027,2027-01-01,2027-01-31')!)
    await recordHaul(db, KIM, 'x1', 'Kim', 10, day('2027-01-05'))
    await recordHaul(db, KIM, 'x2', 'Kim', 15, day('2027-01-06'))
    await recordHaul(db, LEE, 'x3', 'Lee', 20, day('2027-01-07'))
    // Kim renames after the season; the season board shows the new name.
    await recordHaul(db, KIM, 'x4', 'Kimberly', 5, day('2027-03-01'))
    const inside = await reads.board('scraplandia', 'haul', 'in', 1)
    expect(inside!.kind).toBe('sum')
    expect(inside!.entries.map((e) => [e.name, e.score])).toEqual([
      ['Kimberly', 25],
      ['Lee', 20],
    ])
    const outside = await reads.board('scraplandia', 'haul', 'out', 1)
    expect(outside!.entries.map((e) => [e.name, e.score])).toEqual([['Kimberly', 5]])
    expect(await reads.counts('scraplandia', 'haul')).toEqual({ in: 2, out: 1 })
  })
})
