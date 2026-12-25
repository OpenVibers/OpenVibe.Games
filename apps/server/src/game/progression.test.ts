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
  roundRows,
} from './progression.js'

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

  it('keeps the world version of each haul through the writer, sign-in and the export', async () => {
    const store = await openTestStore()
    const guest = 'guest-haul-key'
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ1'
    await store.players.upsert({
      id: 'guest-hauler',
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
    // A haul recorded before versions were kept (the release running now) has none.
    await recordHaul(store.db, guest, 'old', 'Guest', 10, 50)
    const writer = new GameProgressWriter(store.db, (error) => {
      throw error
    })
    // Two hauls on two versions (a mod changed the room's content in between), and one extraction reported twice:
    // the version is the one fixed at the extraction, and the second report changes nothing.
    writer.submitHaul('e1', guest, 'Guest', 40, 'v2-aaaa0001')
    writer.submitHaul('e2', guest, 'Guest', 30, 'v2-bbbb0002')
    writer.submitHaul('e2', guest, 'Guest', 30, 'v2-cccc0003')
    await writer.stop()
    // A retry of an already written extraction keeps the first row and its version.
    await recordHaul(store.db, guest, 'e1', 'Guest', 40, 999, 'v2-dddd0004')
    // An empty version is stored as none, not as a version called "".
    await recordHaul(store.db, guest, 'e3', 'Guest', 5, 60, '')
    const versions = async (key: string) =>
      Object.fromEntries(
        (
          await store.db.many<{ extraction_id: string; world_version: string | null }>(
            sql`SELECT extraction_id, world_version FROM game_hauls WHERE account_key = ${accountKey(key)}`,
          )
        ).map((row) => [row.extraction_id, row.world_version]),
      )
    expect(await versions(guest)).toEqual({
      old: null,
      e1: 'v2-aaaa0001',
      e2: 'v2-bbbb0002',
      e3: null,
    })
    // Signing in moves the guest's hauls with their versions.
    expect((await store.identity.adoptGuestCharacter(guest, subject, 200)).moved).toBe(1)
    expect(await versions(guest)).toEqual({})
    expect(await versions(subject)).toEqual({
      old: null,
      e1: 'v2-aaaa0001',
      e2: 'v2-bbbb0002',
      e3: null,
    })
    const exported = await store.identity.exportSubject(subject)
    expect(
      Object.fromEntries(exported.gameHauls.map((h) => [h.extraction_id, h.world_version])),
    ).toEqual({ old: null, e1: 'v2-aaaa0001', e2: 'v2-bbbb0002', e3: null })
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

  it('records the world version each round ran on, keeps it through adoption, and leaves older rounds unnamed', async () => {
    const store = await openTestStore()
    const writer = new GameProgressWriter(store.db, (error) => {
      throw error
    })
    const guest = 'guest-version-key'
    const subject = 'usr_01JABCDEFGHJKMNPQRSTVWXYZ0'
    await store.players.upsert({
      id: 'guest-version-character',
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
    // The first submit starts the flush and holds it, so the next rounds wait in the queue.
    writer.submit(
      '0:later',
      [{ key: 'guest-other', name: 'Other', score: 6, rank: 1 }],
      'v2-99887766',
    )
    writer.submit(
      '0:versioned',
      [
        { key: guest, name: 'Guest', score: 9, rank: 1 },
        { key: 'guest-other', name: 'Other', score: 4, rank: 2 },
      ],
      'v2-0a1b2c3d',
    )
    // A second report of a queued round cannot move its version (the table keeps its first rows).
    writer.submit(
      '0:versioned',
      [{ key: guest, name: 'Guest', score: 9, rank: 1 }],
      'v2-ffffffff',
    )
    // An empty version is "not recorded", never stored as a version.
    writer.submit('0:blank', [{ key: 'guest-other', name: 'Other', score: 3, rank: 1 }], '')
    await writer.stop()
    await recordRound(
      store.db,
      'salvage-rush',
      '0:older',
      [{ key: guest, name: 'Guest', score: 2, rank: 1 }],
      50,
    )

    expect(
      (await roundRows(store.db, 'salvage-rush', '0:versioned')).map((r) => r.worldVersion),
    ).toEqual(['v2-0a1b2c3d', 'v2-0a1b2c3d'])
    expect((await roundRows(store.db, 'salvage-rush', '0:later'))[0]?.worldVersion).toBe(
      'v2-99887766',
    )
    expect((await roundRows(store.db, 'salvage-rush', '0:older'))[0]?.worldVersion).toBeNull()
    expect((await roundRows(store.db, 'salvage-rush', '0:blank'))[0]?.worldVersion).toBeNull()

    expect((await store.identity.adoptGuestCharacter(guest, subject, 200)).moved).toBe(1)
    const adopted = (await roundRows(store.db, 'salvage-rush', '0:versioned')).find(
      (r) => r.accountKey === accountKey(subject),
    )
    expect(adopted?.worldVersion).toBe('v2-0a1b2c3d')
    const exported = await store.identity.exportSubject(subject)
    expect(exported.gameResults.map((r) => r.world_version ?? 'none').sort()).toEqual([
      'none',
      'v2-0a1b2c3d',
    ])
  })
})
