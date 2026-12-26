import { CREATOR_WORLD_ID } from '@openvibe/content'
import type { CreatorWorld } from '@openvibe/persistence'
import type { Db } from 'openvibe-sdk/db'

/** A world's audience on its Share sheet (worlds/sharing.ts): Everyone, Anyone with the link, Specific people, Only me. */
export type WorldAudience = 'public' | 'link' | 'people' | 'private'

const AUDIENCES: readonly string[] = ['public', 'link', 'people', 'private']

/**
 * The stored share audiences of creator worlds, read straight from the database: the world's row now (migration 0010)
 * and its `shares` row (migration 0021). It needs no platform client: the rows stay in the database when Games restarts
 * without `OV_OAUTH_CLIENT_SECRET` and sharing is off, and an owner's Only me still holds then. A world with no share
 * row falls back to its stored status (published → Everyone, else Only me), as the share sheet registers it.
 *
 * The status is the stored one, never the caller's copy: the home page checks its cached worlds again on every request,
 * and a world unpublished since (with no share row to narrow it, or with an older Everyone / link row) or deleted is
 * Only me, not the cached "published".
 */
export interface WorldAudiences {
  audienceOf(world: Pick<CreatorWorld, 'id' | 'status'> | null): Promise<WorldAudience>
  /** The ids among these worlds that exist, are published now and whose audience is Everyone, in one read. */
  publicIds(worlds: readonly Pick<CreatorWorld, 'id' | 'status'>[]): Promise<Set<string>>
}

export function createWorldAudiences(db: Pick<Db, 'many'>): WorldAudiences {
  /** Each world that exists now: its stored status and its audience (a missing world is not in the map). */
  async function audiences(
    worlds: readonly Pick<CreatorWorld, 'id' | 'status'>[],
  ): Promise<Map<string, { status: string; audience: WorldAudience }>> {
    const out = new Map<string, { status: string; audience: WorldAudience }>()
    if (!worlds.length) return out
    const rows = await db.many<{ id: string; status: string; audience: string | null }>(
      `SELECT w.id, w.status, s.audience
         FROM creator_worlds w
         LEFT JOIN shares s ON s.service = $1 AND s.kind = $2 AND s.resource_id = w.id COLLATE "C"
        WHERE w.id = ANY($3::text[])`,
      ['games', 'world', worlds.map((w) => String(w.id))],
    )
    for (const row of rows) {
      const status = String(row.status)
      const audience = row.audience
      out.set(String(row.id), {
        status,
        audience:
          audience !== null && AUDIENCES.includes(audience)
            ? (audience as WorldAudience)
            : status === 'published'
              ? 'public'
              : 'private',
      })
    }
    return out
  }
  return {
    async audienceOf(world) {
      if (!world) return 'private'
      const now = (await audiences([world])).get(world.id)
      if (!now) return 'private'
      // A world no longer published is open to nobody, whatever an older share row says: unpublishing narrows the row
      // only when the platform takes the change, so a stale Everyone (or link) row of a draft never opens or counts it,
      // even for a caller still holding its published copy. Specific people / Only me stay as stored.
      return now.status !== 'published' && (now.audience === 'public' || now.audience === 'link')
        ? 'private'
        : now.audience
    },
    async publicIds(worlds) {
      const out = new Set<string>()
      for (const [id, now] of await audiences(worlds))
        if (now.status === 'published' && now.audience === 'public') out.add(id)
      return out
    },
  }
}

/**
 * A creator world's name in OpenVibe.Media's view store (openvibe-shared ov-views.js), the one every card and page of
 * the world carries, here and on any other site: `games:world:<id>`, the kind its share card already names. Only a
 * world that is everyone's is counted and shown: published, and its share audience Everyone. A draft, a taken-down
 * world, or a published one its owner narrowed to Only me / Specific people / the link (the sheet changes the audience
 * and leaves the status) gets null, and the card or page that draws it carries no ref, no count and no open. An unknown
 * audience (null: not read, or the read failed) counts as not everyone's.
 */
export function worldViewRef(
  world: Pick<CreatorWorld, 'id' | 'status'>,
  audience: WorldAudience | null,
): string | null {
  return world.status === 'published' && audience === 'public' && CREATOR_WORLD_ID.test(world.id)
    ? `games:world:${world.id}`
    : null
}

/**
 * The ids among `worlds` that are everyone's now, in one read of their stored share rows (`createWorldAudiences`).
 * Without a reader the audiences are not known, and a failed read knows none: either way nothing is counted. A missing
 * reader never makes a published world public.
 */
export async function everyonesWorlds(
  worlds: readonly Pick<CreatorWorld, 'id' | 'status'>[],
  audiences?: Pick<WorldAudiences, 'publicIds'> | null,
): Promise<ReadonlySet<string>> {
  const published = worlds.filter((w) => w.status === 'published')
  if (!published.length || !audiences) return new Set()
  try {
    return await audiences.publicIds(published)
  } catch {
    return new Set()
  }
}
