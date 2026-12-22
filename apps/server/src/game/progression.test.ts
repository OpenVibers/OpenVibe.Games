import { describe, expect, it } from 'vitest'
import { openTestDb, openTestStore } from '@openvibe/persistence/testing'
import { accountKey } from '@openvibe/persistence'
import { sql, type Db } from 'openvibe-sdk/db'
import {
  GameProgressWriter,
  earnedAchievements,
  earnedHaulAchievements,
  earnedMilestoneAchievements,
  playerAchievements,
  recordHaul,
  recordJoined,
  recordRound,
  seasonBoard,
} from './progression.js'
import { parseSeason, seasonAt } from './season.js'

// The boards are OpenVibe.Play's (platform/playBoards.ts); these read what the local tables recorded for it.
const bestScores = async (db: Db, game: string) =>
  (
    await db.many<{ account_key: string; score: number }>(
      sql`SELECT account_key, score FROM game_best_scores WHERE game_id = ${game} ORDER BY score DESC, account_key`,
    )
  ).map((row) => ({ key: row.account_key, score: Number(row.score) }))
const haulTotals = async (db: Db) =>
  (
    await db.many<{ account_key: string; total: number }>(
      sql`SELECT account_key, SUM(score) AS total FROM game_hauls GROUP BY account_key ORDER BY total DESC`,
    )
  ).map((row) => Number(row.total))

describe('game progression', () => {
  it('unlocks Scraplandia first visit once from a server join', async () => {
    const db = await openTestDb()
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    await recordJoined(db, subject, 100)
    await recordJoined(db, subject, 200)
    expect(
      (await playerAchievements(db, subject))[0]?.achievements.filter((a) => a.unlockedAt),
    ).toMatchObject([{ id: 'first-visit', unlockedAt: 100 }])
  })

  it('erases a signed-in subject from game progression with account data', async () => {
    const store = await openTestStore()
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    await recordJoined(store.db, subject, 100)
    await recordRound(
      store.db,
      'salvage-rush',
      'erase-round',
      [{ key: subject, name: 'Member', score: 3, rank: 1 }],
      200,
    )
    const exported = await store.identity.exportSubject(subject)
    expect(exported.gameResults).toHaveLength(1)
    expect(exported.gameBestScores).toHaveLength(1)
    expect(exported.gameAchievements).toHaveLength(3)
    await store.identity.eraseSubjects([subject])
    expect((await playerAchievements(store.db, subject))[0]?.achievements[0]?.unlockedAt).toBeNull()
    expect(await bestScores(store.db, 'salvage-rush')).toEqual([])
  })

  it('moves guest scores and unlocks to the subject when its character is adopted', async () => {
    const store = await openTestStore()
    const guest = 'guest-test-key'
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    await store.players.upsert({
      id: 'guest-character',
      token: guest,
      name: 'Guest',
      pos: [0, 1, 0],
      yaw: 0,
      inventory: { size: 24, hotbar: 6, slots: [] },
      skills: {},
      friends: [],
      appearance: null,
      charSlot: 0,
      armor: null,
      reputation: {},
      unlocks: [],
      activeJob: null,
      stats: null,
      updatedAt: 1,
    })
    await recordRound(
      store.db,
      'salvage-rush',
      'guest-round',
      [{ key: guest, name: 'Guest', score: 3, rank: 1 }],
      100,
    )
    expect((await store.identity.adoptGuestCharacter(guest, subject, 200)).moved).toBe(1)
    expect(await bestScores(store.db, 'salvage-rush')).toEqual([
      { key: accountKey(subject), score: 3 },
    ])
    expect(
      (await playerAchievements(store.db, subject))[1]?.achievements.filter((a) => a.unlockedAt),
    ).toHaveLength(2)
    expect(
      (await playerAchievements(store.db, guest))[1]?.achievements.filter((a) => a.unlockedAt),
    ).toHaveLength(0)
  })
  it('unlocks criteria once and keys guests separately from subjects', async () => {
    const db = await openTestDb()
    const now = 2_000_000_000_000
    const guest = 'guest-test-key'
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    expect(
      earnedAchievements('salvage-rush', { key: guest, name: 'Guest', score: 5, rank: 1 }),
    ).toEqual(['first-haul', 'big-haul', 'arena-winner'])
    await recordRound(
      db,
      'salvage-rush',
      'r1',
      [
        { key: guest, name: 'Guest', score: 5, rank: 1 },
        { key: subject, name: 'Member', score: 1, rank: 2 },
      ],
      now,
    )
    await recordRound(
      db,
      'salvage-rush',
      'r1',
      [{ key: guest, name: 'Guest', score: 5, rank: 1 }],
      now,
    )
    const guestUnlocks = (await playerAchievements(db, guest))[1]?.achievements.filter(
      (a) => a.unlockedAt,
    )
    const memberUnlocks = (await playerAchievements(db, subject))[1]?.achievements.filter(
      (a) => a.unlockedAt,
    )
    expect(guestUnlocks?.map((a) => a.id)).toEqual(['first-haul', 'big-haul', 'arena-winner'])
    expect(memberUnlocks?.map((a) => a.id)).toEqual(['first-haul'])
    expect(accountKey(guest)).toMatch(/^guest:[0-9a-f]{64}$/)
    expect(accountKey(subject)).toBe(subject)
  })

  it("keeps each player's all-time best and every round", async () => {
    const db = await openTestDb()
    const now = Date.UTC(2026, 9, 11, 12) // Sunday
    await recordRound(
      db,
      'salvage-rush',
      'old',
      [{ key: 'a', name: 'A', score: 10, rank: 1 }],
      Date.UTC(2026, 9, 4, 23, 59), // previous Sunday, within seven days but outside this week
    )
    await recordRound(
      db,
      'salvage-rush',
      'new',
      [
        { key: 'a', name: 'A', score: 2, rank: 2 },
        { key: 'b', name: 'B', score: 5, rank: 1 },
      ],
      now,
    )
    expect((await bestScores(db, 'salvage-rush')).map((e) => e.score)).toEqual([10, 5])
    const rounds = await db.many<{ score: number }>(
      sql`SELECT score FROM game_round_results WHERE game_id = 'salvage-rush' ORDER BY score DESC`,
    )
    expect(rounds.map((r) => Number(r.score))).toEqual([10, 5, 2])
  })

  it('unlocks Scraplandia haul achievements at their thresholds', () => {
    expect(earnedHaulAchievements(1, 1)).toEqual(['first-haul'])
    expect(earnedHaulAchievements(499, 499)).toEqual(['first-haul'])
    expect(earnedHaulAchievements(500, 500)).toEqual(['first-haul', 'big-haul'])
    expect(earnedHaulAchievements(500, 2000)).toEqual(['first-haul', 'big-haul', 'haul-week'])
  })

  it('records hauls once per extraction, never a zero-value one', async () => {
    const db = await openTestDb()
    const now = Date.UTC(2026, 9, 11, 12) // Sunday
    await recordHaul(db, 'a', 'e1', 'A', 100, now)
    await recordHaul(db, 'a', 'e2', 'A', 50, now)
    await recordHaul(db, 'a', 'e2', 'A', 999, now) // duplicate extraction id, ignored
    await recordHaul(db, 'b', 'e3', 'B', 10, Date.UTC(2026, 9, 4, 23, 59)) // previous week
    await recordHaul(db, 'c', 'e4', 'C', 0, now) // zero-value, not recorded
    expect(await haulTotals(db)).toEqual([150, 10])
  })

  it('unlocks haul achievements after a recorded haul', async () => {
    const db = await openTestDb()
    const now = Date.UTC(2026, 9, 11, 12)
    await recordHaul(db, 'guest-test-key', 'e1', 'Guest', 500, now)
    await recordHaul(db, 'guest-test-key', 'e2', 'Guest', 2000, now)
    const unlocks = (await playerAchievements(db, 'guest-test-key'))[0]?.achievements.filter(
      (a) => a.unlockedAt,
    )
    expect(unlocks?.map((a) => a.id)).toEqual(['first-haul', 'big-haul', 'haul-week'])
  })

  it('earns the after-the-haul achievements from milestones', () => {
    expect(earnedMilestoneAchievements({ event: 'contract_completed' })).toEqual(['first-contract'])
    expect(earnedMilestoneAchievements({ event: 'crop_harvested' })).toEqual(['green-thumb'])
    expect(
      earnedMilestoneAchievements({ event: 'skill_level', skill: 'mining', level: 4 }),
    ).toEqual([])
    expect(
      earnedMilestoneAchievements({ event: 'skill_level', skill: 'mining', level: 5 }),
    ).toEqual(['journeyman'])
    expect(
      earnedMilestoneAchievements({ event: 'skill_level', skill: 'farming', level: 10 }),
    ).toEqual(['journeyman', 'old-hand'])
  })

  it('records milestone unlocks once per account through the writer', async () => {
    const db = await openTestDb()
    const committed: string[] = []
    const writer = new GameProgressWriter(
      db,
      (error) => {
        throw error
      },
      (subject) => committed.push(subject),
    )
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    writer.submitMilestone(subject, { event: 'contract_completed' })
    writer.submitMilestone(subject, { event: 'contract_completed' })
    writer.submitMilestone(subject, { event: 'skill_level', skill: 'woodcutting', level: 3 }) // earns nothing
    writer.submitMilestone(subject, { event: 'skill_level', skill: 'woodcutting', level: 5 })
    await writer.stop()
    const unlocked = (await playerAchievements(db, subject))[0]?.achievements.filter(
      (a) => a.unlockedAt,
    )
    expect(unlocked?.map((a) => a.id).sort()).toEqual(['first-contract', 'journeyman'])
    expect(committed.length).toBeGreaterThan(0)
  })

  it('tags rounds and hauls with the world version and season, and boards never mix seasons', async () => {
    const store = await openTestStore()
    const db = store.db
    const now = Date.now()
    const season = { id: 'winter-2027', start: now - 60_000, end: now + 86_400_000 }
    const writer = new GameProgressWriter(
      db,
      (error) => {
        throw error
      },
      undefined,
      season,
    )
    const kim = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    const guest = 'guest-season-key'
    writer.submit(
      '0:in-season',
      [
        { key: kim, name: 'Kim', score: 4, rank: 2 },
        { key: guest, name: 'Ash', score: 7, rank: 1 },
      ],
      'digest-v2',
    )
    writer.submitHaul('ex-1', kim, 'Kim', 30, 'digest-v2')
    writer.submitHaul('ex-2', kim, 'Kim', 12, 'digest-v2')
    await writer.stop()
    // Before the season (and before tagging): Kim's best round and a haul, kept apart from the season's.
    await recordRound(
      db,
      'salvage-rush',
      'old',
      [{ key: kim, name: 'Kim', score: 9, rank: 1 }],
      now - 3_600_000,
    )
    await recordRound(
      db,
      'salvage-rush',
      'autumn',
      [{ key: guest, name: 'Ash', score: 2, rank: 1 }],
      now - 7_200_000,
      {
        version: 'digest-v1',
        season: 'autumn-2026',
      },
    )

    const tags = await db.many<{
      round_id: string
      world_version: string | null
      season: string | null
    }>(
      sql`SELECT DISTINCT round_id, world_version, season FROM game_round_results ORDER BY round_id`,
    )
    expect(tags).toEqual([
      { round_id: '0:in-season', world_version: 'digest-v2', season: 'winter-2027' },
      { round_id: 'autumn', world_version: 'digest-v1', season: 'autumn-2026' },
      { round_id: 'old', world_version: null, season: null },
    ])
    expect(
      await db.many(
        sql`SELECT extraction_id, world_version, season FROM game_hauls ORDER BY extraction_id`,
      ),
    ).toEqual([
      { extraction_id: 'ex-1', world_version: 'digest-v2', season: 'winter-2027' },
      { extraction_id: 'ex-2', world_version: 'digest-v2', season: 'winter-2027' },
    ])

    const inside = await seasonBoard(db, 'salvage-rush', season, 'in', 'all', 1, now)
    expect(inside).toMatchObject({ total: 2, pages: 1, side: 'in' })
    expect(inside.entries).toEqual([
      { rank: 1, name: 'Ash', score: 7, signed_in: false },
      { rank: 2, name: 'Kim', score: 4, signed_in: true },
    ])
    const outside = await seasonBoard(db, 'salvage-rush', season, 'out', 'all', 1, now)
    expect(outside.entries).toEqual([
      { rank: 1, name: 'Kim', score: 9, signed_in: true },
      { rank: 2, name: 'Ash', score: 2, signed_in: false },
    ])
    expect((await seasonBoard(db, 'scraplandia', season, 'in', 'week', 1, now)).entries).toEqual([
      { rank: 1, name: 'Kim', score: 42, signed_in: true },
    ])
    expect((await seasonBoard(db, 'scraplandia', season, 'out', 'all', 1, now)).total).toBe(0)
    expect((await seasonBoard(db, 'salvage-rush', season, 'in', 'all', 2, now)).entries).toEqual([])

    // A guest who signs in keeps the tags on their rounds.
    await store.players.upsert({
      id: 'season-guest-character',
      token: guest,
      name: 'Ash',
      pos: [0, 1, 0],
      yaw: 0,
      inventory: { size: 24, hotbar: 6, slots: [] },
      skills: {},
      friends: [],
      appearance: null,
      charSlot: 0,
      armor: null,
      reputation: {},
      unlocks: [],
      activeJob: null,
      stats: null,
      updatedAt: 1,
    })
    const ash = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ1'
    await store.identity.adoptGuestCharacter(guest, ash, now)
    expect(
      await db.many(
        sql`SELECT round_id, world_version, season FROM game_round_results WHERE account_key = ${ash} ORDER BY round_id`,
      ),
    ).toEqual([
      { round_id: '0:in-season', world_version: 'digest-v2', season: 'winter-2027' },
      { round_id: 'autumn', world_version: 'digest-v1', season: 'autumn-2026' },
    ])
  })

  it('season-best-keeps-latest-name: a player renamed after their best is shown with the latest name', async () => {
    const db = await openTestDb()
    const now = Date.now()
    const season = { id: 'winter-2027', start: now - 86_400_000, end: now + 86_400_000 }
    const tag = { version: 'digest-v2', season: 'winter-2027' }
    const kim = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    await recordRound(
      db,
      'salvage-rush',
      'best',
      [{ key: kim, name: 'Kim', score: 9, rank: 1 }],
      now - 60_000,
      tag,
    )
    await recordRound(
      db,
      'salvage-rush',
      'later',
      [{ key: kim, name: 'Kimberly', score: 3, rank: 1 }],
      now - 30_000,
      tag,
    )
    expect((await seasonBoard(db, 'salvage-rush', season, 'in', 'all', 1, now)).entries).toEqual([
      { rank: 1, name: 'Kimberly', score: 9, signed_in: true },
    ])
    // The rename can happen outside the board's scope too: the latest name is still the one shown.
    await recordRound(
      db,
      'salvage-rush',
      'after',
      [{ key: kim, name: 'Kit', score: 1, rank: 1 }],
      now - 10_000,
    )
    expect((await seasonBoard(db, 'salvage-rush', season, 'in', 'all', 1, now)).entries).toEqual([
      { rank: 1, name: 'Kit', score: 9, signed_in: true },
    ])
    await recordHaul(db, kim, 'ex-1', 'Kim', 30, now - 60_000, tag)
    await recordHaul(db, kim, 'ex-2', 'Kimberly', 5, now - 30_000)
    expect((await seasonBoard(db, 'scraplandia', season, 'in', 'all', 1, now)).entries).toEqual([
      { rank: 1, name: 'Kimberly', score: 30, signed_in: true },
    ])
  })

  it('season-page-count-and-rows-share-snapshot: a score recorded during the read never splits count and rows', async () => {
    const db = await openTestDb()
    const now = Date.now()
    const season = { id: 'winter-2027', start: now - 86_400_000, end: now + 86_400_000 }
    const tag = { version: 'digest-v2', season: 'winter-2027' }
    const key = (i: number) => `usr_01JABCDEFGHJKMNPQRSTV${String(i).padStart(5, '0')}`
    await recordRound(
      db,
      'salvage-rush',
      'full-page',
      Array.from({ length: 25 }, (_, i) => ({
        key: key(i),
        name: `P${i}`,
        score: 100 - i,
        rank: i + 1,
      })),
      now - 60_000,
      tag,
    )
    // Another round finishes right after the board's first statement, as a concurrent write would.
    let raced = false
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'many') return Reflect.get(target, prop, receiver)
        return async (...args: Parameters<Db['many']>) => {
          const result = await target.many(...args)
          if (!raced) {
            raced = true
            await recordRound(
              target,
              'salvage-rush',
              'late',
              [{ key: key(25), name: 'Late', score: 500, rank: 1 }],
              now - 1_000,
              tag,
            )
          }
          return result
        }
      },
    }) as Db
    const second = await seasonBoard(racing, 'salvage-rush', season, 'in', 'all', 2, now)
    expect(raced).toBe(true)
    expect(second.pages).toBe(Math.max(1, Math.ceil(second.total / 25)))
    expect(second.entries.length).toBe(Math.max(0, Math.min(25, second.total - 25)))
    // The next read sees the late round on both sides.
    const after = await seasonBoard(db, 'salvage-rush', season, 'in', 'all', 2, now)
    expect(after).toMatchObject({ total: 26, pages: 2 })
    expect(after.entries).toEqual([{ rank: 26, name: 'P24', score: 76, signed_in: true }])
  })

  it('reads GAMES_SEASON strictly and places a moment inside or outside it', () => {
    expect(parseSeason(undefined)).toBeNull()
    expect(parseSeason(' ')).toBeNull()
    const season = parseSeason('winter-2027, 2027-01-04, 2027-03-29')!
    expect(season).toEqual({
      id: 'winter-2027',
      start: Date.UTC(2027, 0, 4),
      end: Date.UTC(2027, 2, 29),
    })
    expect(seasonAt(season, Date.UTC(2027, 0, 4))).toBe('winter-2027')
    expect(seasonAt(season, Date.UTC(2027, 2, 29) - 1)).toBe('winter-2027')
    expect(seasonAt(season, Date.UTC(2027, 2, 29))).toBeNull()
    expect(seasonAt(null, Date.UTC(2027, 1, 1))).toBeNull()
    expect(() => parseSeason('Winter,2027-01-04,2027-03-29')).toThrow()
    expect(() => parseSeason('winter,2027-02-30,2027-03-29')).toThrow()
    expect(() => parseSeason('winter,2027-03-29,2027-01-04')).toThrow()
    expect(() => parseSeason('winter,2027-01-04')).toThrow()
  })
})
