import { createHash, randomBytes } from 'node:crypto'
import { sql, type Db } from 'openvibe-sdk/db'
import { idList } from './sqlUtils.js'

/**
 * Creator worlds (migration 0010): a signed-in player's place, built in /editor and published at /worlds. The map
 * is stored as the validated v2 document; callers validate it first (the content package's parseMapFile and
 * creatorMapIssues), this module only stores, lists and removes. A world runs as the place `world:<id>`, so removing
 * one also removes that place's rows.
 */

export type CreatorWorldStatus = 'draft' | 'published' | 'hidden'
/** How the world is seen (migration 0017): first person, or straight down on the player (2D). */
export type CreatorWorldView = '3d' | 'top'

export interface CreatorWorld {
  id: string
  ownerSubject: string
  ownerName: string
  title: string
  summary: string
  status: CreatorWorldStatus
  revision: string
  plays: number
  createdAt: number
  updatedAt: number
  publishedAt: number | null
  /**
   * The world this one was remixed from, as it was then (migration 0013); null for an original. `version` is the
   * source's published version that was copied (migration 0025), null when unknown.
   */
  remixedFrom: { id: string; title: string; owner: string; version: number | null } | null
  /** How often other people remixed this world. */
  remixes: number
  view: CreatorWorldView
  /** The newest published version's number (migration 0024); 0 for a world never published. */
  version: number
}

/** One published version of a world: the map players got from `publishedAt` on. */
export interface CreatorWorldVersion {
  version: number
  revision: string
  title: string
  publishedAt: number
  /**
   * The scripts players ran with this version (each one's id and version; migration 0032), or null for a version kept
   * before scripts were recorded.
   */
  scripts: { id: string; version: string }[] | null
}

/** What putting a version back did: the world as it is now, and whether its scripts changed with it. */
export interface RestoredWorldVersion {
  world: CreatorWorld
  scriptsChanged: boolean
}

/**
 * A script of a world that the sandbox turned off (migration 0034), while the world still has that exact script.
 * `restoreVersion` is the newest kept version whose recorded scripts do not have it, or null when none is kept.
 */
export interface CreatorScriptStop {
  worldId: string
  scriptId: string
  scriptVersion: string
  reason: string
  stoppedAt: number
  restoreVersion: number | null
  /** scriptsRevision of the world's scripts this was read with: putting a version back sends it (restoreVersion). */
  scriptsRevision: string
}

/** How many published versions each world keeps (a map is at most 2 MB). */
export const WORLD_VERSIONS_KEPT = 10

interface Row {
  id: string
  owner_subject: string
  owner_name: string
  title: string
  summary: string
  status: CreatorWorldStatus
  revision: string
  plays: number
  created_at: number | string
  updated_at: number | string
  published_at: number | string | null
  remixed_from: string | null
  remixed_from_title: string | null
  remixed_from_owner: string | null
  remixed_from_version: number | string | null
  remixes: number | string | null
  view: CreatorWorldView | null
  version: number | string | null
}

const COLUMNS = sql`id, owner_subject, owner_name, title, summary, status, revision, plays, created_at, updated_at, published_at, remixed_from, remixed_from_title, remixed_from_owner, remixed_from_version, remixes, view, version`

function fromRow(row: Row): CreatorWorld {
  return {
    id: row.id,
    ownerSubject: row.owner_subject,
    ownerName: row.owner_name,
    title: row.title,
    summary: row.summary,
    status: row.status,
    revision: row.revision,
    plays: Number(row.plays),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    publishedAt: row.published_at === null ? null : Number(row.published_at),
    remixedFrom: row.remixed_from
      ? {
          id: row.remixed_from,
          title: row.remixed_from_title ?? '',
          owner: row.remixed_from_owner ?? '',
          version: row.remixed_from_version === null ? null : Number(row.remixed_from_version),
        }
      : null,
    remixes: Number(row.remixes ?? 0),
    view: row.view === 'top' ? 'top' : '3d',
    version: Number(row.version ?? 0),
  }
}

/**
 * A newest version kept before scripts were recorded (migration 0032) gets the world's scripts as they are now, while
 * the world is published: they are the ones players run with it. An unpublished world's scripts are the owner's draft,
 * not what players had, so its versions stay as they were kept (a later publication cuts the draft as a new version).
 * Call inside a transaction before the world's scripts change, so a later put back of that version brings them back
 * instead of leaving the new ones in place.
 */
async function recordLiveScripts(db: Db, id: string): Promise<void> {
  await db.exec(sql`
    UPDATE creator_world_versions v SET scripts = w.scripts FROM creator_worlds w
    WHERE w.id = ${id} AND w.status = 'published' AND v.world_id = w.id AND v.version = w.version
      AND v.scripts IS NULL
  `)
}

/**
 * When a published world's map or scripts are not its newest version yet, keeps them as the next one and drops
 * versions beyond WORLD_VERSIONS_KEPT. The maps are compared as jsonb (by content, not by key order or revision), so
 * publishing the same map and scripts again is no new version and evicts nothing. Call inside the transaction that
 * changed the world.
 */
async function cutVersion(db: Db, id: string, now: number): Promise<void> {
  const cut = await db.maybe<{ version: number }>(sql`
    INSERT INTO creator_world_versions (world_id, version, revision, title, map, scripts, published_at)
    SELECT w.id, w.version + 1, w.revision, w.title, w.map, w.scripts, ${now} FROM creator_worlds w
    WHERE w.id = ${id} AND w.status = 'published' AND NOT EXISTS (
      SELECT 1 FROM creator_world_versions v
      WHERE v.world_id = w.id AND v.version = w.version AND v.map = w.map
        AND v.scripts = w.scripts)
    RETURNING version
  `)
  if (!cut) return
  await db.exec(sql`UPDATE creator_worlds SET version = ${cut.version} WHERE id = ${id}`)
  await db.exec(sql`
    DELETE FROM creator_world_versions WHERE world_id = ${id} AND version <= ${cut.version - WORLD_VERSIONS_KEPT}
  `)
}

/** The revision of a stored map: a hash of the document as it is stored. */
export function mapRevision(map: unknown): string {
  return createHash('sha256').update(JSON.stringify(map)).digest('hex').slice(0, 24)
}

/**
 * The revision of a world's stored scripts: a hash of the list as it is stored (the column is jsonb, so the same list
 * always reads back the same way). A save that carries the revision it read is refused once the list has moved.
 */
export function scriptsRevision(scripts: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(Array.isArray(scripts) ? scripts : []))
    .digest('hex')
    .slice(0, 24)
}

/**
 * Which code a script is: a hash of its id, entry, source, files, hooks and budgets, the same for the stored list and
 * for the loaded mod. A script saved with other code, hooks or budgets (even under the same version) is another
 * script: taking out the hook that ran too long is a fix, like changing its code.
 */
export function scriptFingerprint(script: unknown): string {
  const s = (script && typeof script === 'object' ? script : {}) as Record<string, unknown>
  const sorted = (v: unknown) =>
    v && typeof v === 'object'
      ? Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      : null
  return createHash('sha256')
    .update(
      JSON.stringify([
        s.id ?? null,
        s.entry ?? null,
        s.source ?? null,
        sorted(s.files),
        Array.isArray(s.hooks) ? [...(s.hooks as unknown[])].map(String).sort() : null,
        sorted(s.budgets),
      ]),
    )
    .digest('hex')
    .slice(0, 24)
}

/** `w` + ten base-36 characters (content's CREATOR_WORLD_ID). */
export function newCreatorWorldId(): string {
  const bytes = randomBytes(10)
  let id = 'w'
  for (const b of bytes) id += (b % 36).toString(36)
  return id
}

/** The place ids a world's state lives under: its own and any extra room's (`<place>:instance:<n>`). */
function placeMatch(worldId: string) {
  const place = `world:${worldId}`
  return sql`(place_id = ${place} OR place_id LIKE ${`${place}:instance:%`})`
}

/**
 * Whether a map may go live in a published world (the server passes content's spawnOnGround): false, or a throw, keeps
 * the stored map as it is.
 */
export type LiveMapCheck = (map: unknown) => boolean

const passes = (playable: LiveMapCheck, map: unknown): boolean => {
  try {
    return playable(map) === true
  } catch {
    return false
  }
}

/** One of a world's editors besides its owner (migration 0015). */
export interface CreatorWorldMember {
  subject: string
  name: string
  addedAt: number
}

export interface CreatorWorldStore {
  create(input: {
    ownerSubject: string
    ownerName: string
    title: string
    summary: string
    map: unknown
    now: number
    /** A remix: the world it copies, as it is now (kept as the credit), with the published version copied if any. */
    remixedFrom?: { id: string; title: string; owner: string; version?: number | null }
    view?: CreatorWorldView
  }): Promise<CreatorWorld>
  get(id: string): Promise<CreatorWorld | null>
  /** The stored map document and its revision. */
  map(id: string): Promise<{ map: unknown; revision: string } | null>
  /** The world's scripts as stored (validated before they were saved; migration 0014). Null when the world is gone. */
  scripts(id: string): Promise<unknown[] | null>
  /**
   * Replaces the world's scripts (callers validate them first); a published world gets them as a new version. With
   * `ifMatch` (the revision of the list the caller read, scriptsRevision) the save happens only while that is still
   * the stored list: one that moved in the meantime answers 'conflict' and changes nothing. Answers the world, or
   * null when it is gone.
   */
  saveScripts(
    id: string,
    scripts: unknown[],
    now: number,
    ifMatch?: string | null,
  ): Promise<CreatorWorld | 'conflict' | null>
  countByOwner(ownerSubject: string): Promise<number>
  listByOwner(ownerSubject: string): Promise<CreatorWorld[]>
  /**
   * Published worlds that are listed, newest first: a world whose share row (migration 0021) is narrowed to Anyone with
   * the link, Specific people or Only me stays out (the Share sheet leaves the status published). A world with no share
   * row is Everyone, as the sheet registers a published one.
   */
  listPublished(limit: number, offset: number): Promise<CreatorWorld[]>
  /**
   * Replaces the map when `ifMatch` is the stored revision (or absent). Answers the new world, 'conflict' when the
   * revision moved, or null when the world is gone. With `playable`, a new map that would go live at once (the world
   * is published, read under the row's lock) and fails it changes nothing and answers 'unplayable'.
   */
  saveMap(
    id: string,
    map: unknown,
    ifMatch: string | null,
    now: number,
    playable?: LiveMapCheck,
  ): Promise<CreatorWorld | 'conflict' | 'unplayable' | null>
  update(
    id: string,
    patch: {
      title?: string
      summary?: string
      status?: CreatorWorldStatus
      view?: CreatorWorldView
    },
    now: number,
  ): Promise<CreatorWorld | null>
  /** The owner's display name follows the Network's (set at each signed-in write). */
  rename(ownerSubject: string, ownerName: string): Promise<void>
  countPlay(id: string): Promise<void>
  /** One more remix of this world by someone else. */
  countRemix(id: string): Promise<void>
  /** The world's editors besides its owner, longest-standing first. */
  members(id: string): Promise<CreatorWorldMember[]>
  isMember(id: string, subject: string): Promise<boolean>
  /** Adds (or renames) an editor. */
  addMember(id: string, subject: string, name: string, now: number): Promise<void>
  removeMember(id: string, subject: string): Promise<boolean>
  /** Worlds this person edits as a team member (not their own), most recently changed first. */
  listByMember(subject: string): Promise<CreatorWorld[]>
  /** Sets the world's invite (the hash of its token and when it stops working), or clears it. */
  setInvite(id: string, hash: string | null, expires: number | null): Promise<void>
  /** When the world's invite stops working, or null when it has none (or it has run out). */
  inviteExpires(id: string, now: number): Promise<number | null>
  /** The world an invite token's hash opens, while it still works. */
  byInvite(hash: string, now: number): Promise<CreatorWorld | null>
  /** The world's kept published versions, newest first. */
  versions(id: string): Promise<CreatorWorldVersion[]>
  /**
   * Puts a kept version's map and recorded scripts back (a published world then gets them as a new version).
   * `ifMatch` is the map revision the owner saw: a world whose map changed since answers 'conflict'. Work that is no
   * kept version (an unpublished draft's map, or its scripts when the version would replace them) is never
   * overwritten and answers 'draft_not_kept'. A version whose map and scripts are the world's already changes nothing
   * (same revision, no new version). With `playable`, a version whose map would replace a published world's and fails
   * it puts nothing back (map nor scripts) and answers 'unplayable'. `scriptsIfMatch`, when sent, is the
   * scriptsRevision the caller saw (a script the sandbox turned off, on /worlds): scripts saved since answer 'conflict'
   * too. Answers the world and whether its scripts changed, or null when the world or that version is gone.
   */
  restoreVersion(
    id: string,
    version: number,
    ifMatch: string,
    now: number,
    playable?: LiveMapCheck,
    scriptsIfMatch?: string | null,
  ): Promise<RestoredWorldVersion | 'conflict' | 'draft_not_kept' | 'unplayable' | null>
  /**
   * Keeps that the sandbox turned off one of the world's scripts (the latest stop per script), checked right before the
   * write: a gone world, or one that no longer has that exact script (a room still stopping, or a write that came late
   * after a save or a restore), keeps nothing, so it never replaces the stop of the script the world has now.
   */
  recordScriptStop(
    id: string,
    stop: { scriptId: string; scriptVersion: string; fingerprint: string; reason: string },
    now: number,
  ): Promise<void>
  /** The stops of these worlds whose script the world still has, exactly, with the version to put back. */
  scriptStops(ids: readonly string[]): Promise<CreatorScriptStop[]>
  /** Removes the world and its place's rows. */
  remove(id: string): Promise<boolean>
}

export function createCreatorWorldStore(db: Db): CreatorWorldStore {
  return {
    async create(input) {
      const id = newCreatorWorldId()
      const from = input.remixedFrom ?? null
      const row = await db.one<Row>(sql`
        INSERT INTO creator_worlds (id, owner_subject, owner_name, title, summary, map, revision, created_at, updated_at,
                                    remixed_from, remixed_from_title, remixed_from_owner, remixed_from_version, view)
        VALUES (${id}, ${input.ownerSubject}, ${input.ownerName}, ${input.title}, ${input.summary},
                ${sql.json(input.map)}, ${mapRevision(input.map)}, ${input.now}, ${input.now},
                ${from ? from.id : null}, ${from ? from.title : null}, ${from ? from.owner : null},
                ${from?.version ?? null}, ${input.view ?? '3d'})
        RETURNING ${COLUMNS}
      `)
      return fromRow(row)
    },
    async get(id) {
      const row = await db.maybe<Row>(sql`SELECT ${COLUMNS} FROM creator_worlds WHERE id = ${id}`)
      return row ? fromRow(row) : null
    },
    async map(id) {
      const row = await db.maybe<{ map: unknown; revision: string }>(
        sql`SELECT map, revision FROM creator_worlds WHERE id = ${id}`,
      )
      return row ? { map: row.map, revision: row.revision } : null
    },
    async scripts(id) {
      const row = await db.maybe<{ scripts: unknown }>(
        sql`SELECT scripts FROM creator_worlds WHERE id = ${id}`,
      )
      if (!row) return null
      return Array.isArray(row.scripts) ? row.scripts : []
    },
    async saveScripts(id, scripts, now, ifMatch = null) {
      return db.tx(async () => {
        // The list this save was built on is locked and compared first: a change that landed since it was read
        // (another editor's save, a version put back) is never overwritten.
        if (ifMatch) {
          const current = await db.maybe<{ scripts: unknown }>(
            sql`SELECT scripts FROM creator_worlds WHERE id = ${id} FOR UPDATE`,
          )
          if (!current) return null
          if (scriptsRevision(current.scripts) !== ifMatch) return 'conflict' as const
        }
        await recordLiveScripts(db, id)
        const row = await db.maybe<Row>(sql`
          UPDATE creator_worlds SET scripts = ${sql.json(scripts)}, updated_at = ${now}
          WHERE id = ${id} RETURNING ${COLUMNS}
        `)
        if (!row || row.status !== 'published') return row ? fromRow(row) : null
        await cutVersion(db, id, now)
        return (await this.get(id)) ?? fromRow(row)
      })
    },
    async countByOwner(ownerSubject) {
      const row = await db.one<{ n: number | string }>(
        sql`SELECT count(*)::int AS n FROM creator_worlds WHERE owner_subject = ${ownerSubject}`,
      )
      return Number(row.n)
    },
    async listByOwner(ownerSubject) {
      const rows = await db.many<Row>(
        sql`SELECT ${COLUMNS} FROM creator_worlds WHERE owner_subject = ${ownerSubject} ORDER BY updated_at DESC`,
      )
      return rows.map(fromRow)
    },
    async listPublished(limit, offset) {
      const rows = await db.many<Row>(sql`
        SELECT ${COLUMNS} FROM creator_worlds w WHERE w.status = 'published'
          AND NOT EXISTS (
            SELECT 1 FROM shares s
             WHERE s.service = 'games' AND s.kind = 'world' AND s.resource_id = w.id COLLATE "C"
               AND s.audience <> 'public'
          )
        ORDER BY published_at DESC, id LIMIT ${limit} OFFSET ${offset}
      `)
      return rows.map(fromRow)
    },
    async saveMap(id, map, ifMatch, now, playable) {
      return db.tx(async () => {
        const current = await db.maybe<Row & { same: boolean }>(sql`
          SELECT ${COLUMNS}, map = ${sql.json(map)}::jsonb AS same FROM creator_worlds WHERE id = ${id} FOR UPDATE
        `)
        if (!current) return null
        if (ifMatch && ifMatch !== current.revision) return 'conflict' as const
        // The same map (by content) changes nothing: the revision, the ETag and the versions stay.
        if (current.same) return fromRow(current)
        if (playable && current.status === 'published' && !passes(playable, map))
          return 'unplayable' as const
        await recordLiveScripts(db, id)
        const row = await db.one<Row>(sql`
          UPDATE creator_worlds SET map = ${sql.json(map)}, revision = ${mapRevision(map)}, updated_at = ${now}
          WHERE id = ${id} RETURNING ${COLUMNS}
        `)
        if (row.status !== 'published') return fromRow(row)
        await cutVersion(db, id, now)
        return (await this.get(id)) ?? fromRow(row)
      })
    },
    async versions(id) {
      const rows = await db.many<{
        version: number
        revision: string
        title: string
        published_at: number | string
        scripts: unknown
      }>(sql`
        SELECT version, revision, title, published_at, scripts FROM creator_world_versions
        WHERE world_id = ${id} ORDER BY version DESC
      `)
      return rows.map((r) => ({
        version: Number(r.version),
        revision: r.revision,
        title: r.title,
        publishedAt: Number(r.published_at),
        scripts: Array.isArray(r.scripts)
          ? r.scripts.map((s: { id?: unknown; version?: unknown }) => ({
              id: String(s?.id ?? ''),
              version: String(s?.version ?? ''),
            }))
          : null,
      }))
    },
    async recordScriptStop(id, stop, now) {
      await db.tx(async () => {
        // Locked against a save or a restore landing between this check and the write.
        const world = await db.maybe<{ scripts: unknown }>(
          sql`SELECT scripts FROM creator_worlds WHERE id = ${id} FOR SHARE`,
        )
        const has =
          Array.isArray(world?.scripts) &&
          world.scripts.some((s) => scriptFingerprint(s) === stop.fingerprint)
        if (!has) return
        await db.exec(sql`
          INSERT INTO creator_world_script_stops (world_id, script_id, script_version, fingerprint, reason, stopped_at)
          SELECT id, ${stop.scriptId}, ${stop.scriptVersion}, ${stop.fingerprint}, ${stop.reason}, ${now}
          FROM creator_worlds WHERE id = ${id}
          ON CONFLICT (world_id, script_id) DO UPDATE SET script_version = EXCLUDED.script_version,
            fingerprint = EXCLUDED.fingerprint, reason = EXCLUDED.reason, stopped_at = EXCLUDED.stopped_at
        `)
      })
    },
    async scriptStops(ids) {
      if (!ids.length) return []
      const rows = await db.many<{
        world_id: string
        script_id: string
        script_version: string
        fingerprint: string
        reason: string
        stopped_at: number | string
        scripts: unknown
      }>(sql`
        SELECT s.world_id, s.script_id, s.script_version, s.fingerprint, s.reason, s.stopped_at, w.scripts
        FROM creator_world_script_stops s JOIN creator_worlds w ON w.id = s.world_id
        WHERE s.world_id IN (${idList(ids)}) ORDER BY s.world_id, s.stopped_at DESC, s.script_id
      `)
      const has = (scripts: unknown, fingerprint: string) =>
        Array.isArray(scripts) && scripts.some((s) => scriptFingerprint(s) === fingerprint)
      // A stop of code the world no longer has (saved over, or a version put back) says nothing about it now.
      const current = rows.filter((r) => has(r.scripts, r.fingerprint))
      const worlds = [...new Set(current.map((r) => r.world_id))]
      const kept = worlds.length
        ? await db.many<{ world_id: string; version: number; scripts: unknown }>(sql`
            SELECT world_id, version, scripts FROM creator_world_versions
            WHERE world_id IN (${idList(worlds)}) AND scripts IS NOT NULL ORDER BY version DESC
          `)
        : []
      return current.map((r) => ({
        worldId: r.world_id,
        scriptId: r.script_id,
        scriptVersion: r.script_version,
        reason: r.reason,
        stoppedAt: Number(r.stopped_at),
        restoreVersion:
          kept.find((v) => v.world_id === r.world_id && !has(v.scripts, r.fingerprint))?.version ??
          null,
        scriptsRevision: scriptsRevision(r.scripts),
      }))
    },
    async restoreVersion(id, version, ifMatch, now, playable, scriptsIfMatch = null) {
      return db.tx(async () => {
        const world = await db.maybe<{ revision: string; status: string; scripts: unknown }>(
          sql`SELECT revision, status, scripts FROM creator_worlds WHERE id = ${id} FOR UPDATE`,
        )
        if (!world) return null
        const kept = await db.maybe<{ map: unknown; same: boolean }>(sql`
          SELECT v.map, v.map = w.map AS same FROM creator_world_versions v JOIN creator_worlds w ON w.id = v.world_id
          WHERE v.world_id = ${id} AND v.version = ${version}
        `)
        if (!kept) return null
        if (ifMatch !== world.revision) return 'conflict' as const
        // Scripts saved since the caller looked (a fix in another tab, a team editor's save) are not replaced either.
        if (scriptsIfMatch && scriptsIfMatch !== scriptsRevision(world.scripts))
          return 'conflict' as const
        // Checked before anything is written: a refused version leaves the map and the scripts as they are.
        if (playable && world.status === 'published' && !kept.same && !passes(playable, kept.map))
          return 'unplayable' as const
        await recordLiveScripts(db, id)
        // The world's map must be a kept version, and so must its scripts when this version would replace them (one
        // kept before scripts were recorded leaves them as they are): unpublished work is never overwritten.
        const guard = await db.one<{ map_kept: boolean; scripts_kept: boolean }>(sql`
          SELECT
            EXISTS (SELECT 1 FROM creator_world_versions v WHERE v.world_id = w.id AND v.map = w.map) AS map_kept,
            EXISTS (
              SELECT 1 FROM creator_world_versions v WHERE v.world_id = w.id AND v.version = ${version}
                AND (v.scripts IS NULL OR v.scripts = w.scripts)
            ) OR EXISTS (
              SELECT 1 FROM creator_world_versions v WHERE v.world_id = w.id AND v.scripts = w.scripts
            ) AS scripts_kept
          FROM creator_worlds w WHERE w.id = ${id}
        `)
        if (!guard.map_kept || !guard.scripts_kept) return 'draft_not_kept' as const
        // The version's scripts come back with its map; one kept before scripts were recorded leaves them as they are.
        const scriptsChanged =
          (await db.exec(sql`
            UPDATE creator_worlds w SET scripts = v.scripts, updated_at = ${now} FROM creator_world_versions v
            WHERE w.id = ${id} AND v.world_id = w.id AND v.version = ${version}
              AND v.scripts IS NOT NULL AND v.scripts <> w.scripts
          `)) > 0
        const saved = await this.saveMap(id, kept.map, world.revision, now)
        if (saved === 'conflict' || saved === 'unplayable') return saved
        if (!saved) return null
        // saveMap changes nothing for the same map; scripts that came back alone are still the next version.
        if (!scriptsChanged || saved.status !== 'published') return { world: saved, scriptsChanged }
        await cutVersion(db, id, now)
        return { world: (await this.get(id)) ?? saved, scriptsChanged }
      })
    },
    async update(id, patch, now) {
      const sets = [sql`updated_at = ${now}`]
      if (patch.title !== undefined) sets.push(sql`title = ${patch.title}`)
      if (patch.summary !== undefined) sets.push(sql`summary = ${patch.summary}`)
      if (patch.view !== undefined) sets.push(sql`view = ${patch.view}`)
      if (patch.status !== undefined) {
        sets.push(sql`status = ${patch.status}`)
        // The first publication dates the listing; unpublishing and publishing again keeps the date.
        if (patch.status === 'published')
          sets.push(sql`published_at = COALESCE(published_at, ${now})`)
      }
      return db.tx(async () => {
        await recordLiveScripts(db, id)
        const row = await db.maybe<Row>(
          sql`UPDATE creator_worlds SET ${sql.join(sets)} WHERE id = ${id} RETURNING ${COLUMNS}`,
        )
        if (!row || patch.status !== 'published') return row ? fromRow(row) : null
        await cutVersion(db, id, now)
        return (await this.get(id)) ?? fromRow(row)
      })
    },
    async rename(ownerSubject, ownerName) {
      await db.exec(
        sql`UPDATE creator_worlds SET owner_name = ${ownerName} WHERE owner_subject = ${ownerSubject} AND owner_name <> ${ownerName}`,
      )
    },
    async countPlay(id) {
      await db.exec(sql`UPDATE creator_worlds SET plays = plays + 1 WHERE id = ${id}`)
    },
    async countRemix(id) {
      await db.exec(sql`UPDATE creator_worlds SET remixes = remixes + 1 WHERE id = ${id}`)
    },
    async members(id) {
      const rows = await db.many<{ subject: string; name: string; added_at: number | string }>(
        sql`SELECT subject, name, added_at FROM creator_world_members WHERE world_id = ${id} ORDER BY added_at, subject`,
      )
      return rows.map((r) => ({ subject: r.subject, name: r.name, addedAt: Number(r.added_at) }))
    },
    async isMember(id, subject) {
      const row = await db.maybe<{ one: number }>(
        sql`SELECT 1 AS one FROM creator_world_members WHERE world_id = ${id} AND subject = ${subject}`,
      )
      return !!row
    },
    async addMember(id, subject, name, now) {
      await db.exec(sql`
        INSERT INTO creator_world_members (world_id, subject, name, added_at) VALUES (${id}, ${subject}, ${name}, ${now})
        ON CONFLICT (world_id, subject) DO UPDATE SET name = excluded.name
      `)
    },
    async removeMember(id, subject) {
      return (
        (await db.exec(
          sql`DELETE FROM creator_world_members WHERE world_id = ${id} AND subject = ${subject}`,
        )) > 0
      )
    },
    async listByMember(subject) {
      const rows = await db.many<Row>(sql`
        SELECT ${COLUMNS} FROM creator_worlds
        WHERE id IN (SELECT world_id FROM creator_world_members WHERE subject = ${subject})
        ORDER BY updated_at DESC
      `)
      return rows.map(fromRow)
    },
    async setInvite(id, hash, expires) {
      await db.exec(
        sql`UPDATE creator_worlds SET invite_hash = ${hash}, invite_expires = ${expires} WHERE id = ${id}`,
      )
    },
    async inviteExpires(id, now) {
      const row = await db.maybe<{ invite_expires: number | string | null }>(
        sql`SELECT invite_expires FROM creator_worlds WHERE id = ${id} AND invite_hash IS NOT NULL`,
      )
      const at = row && row.invite_expires !== null ? Number(row.invite_expires) : null
      return at !== null && at > now ? at : null
    },
    async byInvite(hash, now) {
      const row = await db.maybe<Row>(sql`
        SELECT ${COLUMNS} FROM creator_worlds WHERE invite_hash = ${hash} AND invite_expires > ${now}
      `)
      return row ? fromRow(row) : null
    },
    async remove(id) {
      return db.tx(async () => {
        const gone = await db.exec(sql`DELETE FROM creator_worlds WHERE id = ${id}`)
        await removeWorldPlaces(db, [id])
        return gone > 0
      })
    },
  }
}

/** Every row a creator world's place left behind (call inside the transaction that removes the worlds). */
export async function removeWorldPlaces(db: Db, worldIds: readonly string[]): Promise<void> {
  for (const id of worldIds) {
    const where = placeMatch(id)
    await db.exec(sql`
      DELETE FROM character_instance_positions
      WHERE instance_id IN (SELECT id FROM game_instances WHERE ${where})
    `)
    await db.exec(sql`DELETE FROM game_instances WHERE ${where}`)
    await db.exec(sql`DELETE FROM world_constraints WHERE ${where}`)
    await db.exec(sql`DELETE FROM world_entities WHERE ${where}`)
    await db.exec(sql`DELETE FROM world_meta WHERE ${where}`)
    await db.exec(sql`DELETE FROM mod_storage WHERE ${where}`)
    const place = `world:${id}`
    await db.exec(sql`DELETE FROM places WHERE id = ${place} OR id LIKE ${`${place}:instance:%`}`)
  }
}

/**
 * A person's worlds, for their data export (ADR-033): everything but the account key, with the kept published
 * versions newest first (at most WORLD_VERSIONS_KEPT, maps included) and `versions_not_kept`, how many earlier
 * versions the store no longer has.
 */
export async function exportCreatorWorlds(
  db: Db,
  subject: string,
): Promise<Record<string, unknown>[]> {
  return db.many<Record<string, unknown>>(sql`
    SELECT w.id, w.owner_name, w.title, w.summary, w.status, w.view, w.revision, w.version, w.plays, w.created_at,
      w.updated_at, w.published_at, w.map, w.scripts, k.versions,
      GREATEST(w.version - k.n, 0)::int AS versions_not_kept
    FROM creator_worlds w
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(jsonb_build_object('version', v.version, 'title', v.title, 'revision', v.revision,
               'published_at', v.published_at, 'map', v.map, 'scripts', v.scripts) ORDER BY v.version DESC),
               '[]'::jsonb) AS versions,
             count(*)::int AS n
      FROM (
        SELECT * FROM creator_world_versions WHERE world_id = w.id ORDER BY version DESC LIMIT ${WORLD_VERSIONS_KEPT}
      ) v
    ) k
    WHERE w.owner_subject = ${subject} ORDER BY w.created_at
  `)
}

/** The account export's team memberships (ADR-033): the worlds this person edits for someone else. */
export async function exportWorldTeams(
  db: Db,
  subject: string,
): Promise<Record<string, unknown>[]> {
  return db.many<Record<string, unknown>>(sql`
    SELECT m.world_id, w.title, m.name, m.added_at FROM creator_world_members m
    JOIN creator_worlds w ON w.id = m.world_id WHERE m.subject = ${subject} ORDER BY m.added_at
  `)
}

/** Erasure (ADR-033): the worlds go with their places, and the person leaves every team. Answers how many worlds. */
export async function eraseCreatorWorlds(db: Db, subjects: readonly string[]): Promise<number> {
  if (!subjects.length) return 0
  await db.exec(sql`DELETE FROM creator_world_members WHERE subject IN (${idList(subjects)})`)
  const ids = (
    await db.many<{ id: string }>(
      sql`SELECT id FROM creator_worlds WHERE owner_subject IN (${idList(subjects)})`,
    )
  ).map((r) => r.id)
  if (!ids.length) return 0
  await db.exec(sql`DELETE FROM creator_worlds WHERE id IN (${idList(ids)})`)
  await removeWorldPlaces(db, ids)
  return ids.length
}
