import type { Db } from 'openvibe-sdk/db'
import { createTestDb } from 'openvibe-sdk/testing'
import { openPgStore, type PgPersistenceStore } from './pg/pgStore.js'
import { MIGRATIONS_DIR } from './migrations.js'

/**
 * Test helpers: one in-memory PGlite database per test process, with the Games migrations applied
 * once, so what the tests exercise is the real PostgreSQL schema and the real openvibe-sdk/db layer.
 * Starting PGlite (WASM) is expensive, so the instance is shared and emptied between tests instead of
 * recreated; each `openTestStore()` sees an empty schema.
 *
 * The database itself comes from the SDK's test database (openvibe-sdk/testing): the first process
 * migrates it and leaves the migrated database in the SDK's snapshot cache, every later one loads that
 * file instead of migrating again. Migrating a fresh database costs seconds; loading the snapshot costs
 * a fraction of that, and the schema it loads is the same one the migrations produce.
 */
export { MIGRATIONS_DIR }

const TABLES = [
  'places',
  'game_round_results',
  'game_best_scores',
  'game_achievements',
  'game_hauls',
  'casual_saves',
  'casual_ledger',
  'casual_actions',
  'play_sync',
  'creator_worlds',
  'creator_assets',
  'games_index_revisions',
  'game_instances',
  'character_instance_positions',
  'world_meta',
  'world_entities',
  'world_constraints',
  'characters',
  'mods',
  'mod_grants',
  'mod_placements',
  'mod_storage',
  'mod_audit',
  'media_mirrors',
  'identity_adoptions',
  'account_data_events',
  'event_outbox',
  'token_revocations',
  'steam_list_entries',
  'surf_runs',
].join(', ')

let shared: Db | null = null

async function ensureDb(): Promise<Db> {
  if (!shared) {
    const test = await createTestDb({ migrations: MIGRATIONS_DIR, store: 'pglite', service: 'games' })
    shared = test.db
  }
  await shared.query(`TRUNCATE ${TABLES} RESTART IDENTITY CASCADE`)
  return shared
}

/** The shared, freshly emptied in-memory database (do not close it). */
export async function openTestDb(): Promise<Db> {
  return ensureDb()
}

/** A store over the shared, freshly emptied database; its `close()` is a no-op (the instance is shared). */
export async function openTestStore(opts: { placeId?: string } = {}): Promise<PgPersistenceStore> {
  const db = await ensureDb()
  const store = openPgStore(db, opts)
  await store.ensurePlace()
  return { ...store, close: async () => {} }
}
