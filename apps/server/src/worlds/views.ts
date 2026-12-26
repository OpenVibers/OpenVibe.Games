import { CREATOR_WORLD_ID } from '@openvibe/content'
import type { CreatorWorld } from '@openvibe/persistence'
import type { Db } from 'openvibe-sdk/db'

/** A world's audience on its Share sheet (worlds/sharing.ts): Everyone, Anyone with the link, Specific people, Only me. */
export type WorldAudience = 'public' | 'link' | 'people' | 'private'

const AUDIENCES: readonly string[] = ['public', 'link', 'people', 'private']

/**
 * The stored share audiences of creator worlds, read straight from the `shares` table (migration 0021). It needs no
 * platform client: the rows stay in the database when Games restarts without `OV_OAUTH_CLIENT_SECRET` and sharing is
 * off, and an owner's Only me still holds then. A world with no row falls back to its status (published → Everyone,
 * else Only me), as the share sheet registers it.
 */
export interface WorldAudiences {
  audienceOf(world: Pick<CreatorWorld, 'id' | 'status'> | null): Promise<WorldAudience>
  /** The ids among these worlds whose audience is Everyone, in one read. */
  publicIds(worlds: readonly Pick<CreatorWorld, 'id' | 'status'>[]): Promise<Set<string>>
}

export function createWorldAudiences(db: Pick<Db, 'many'>): WorldAudiences {
  async function audiences(
    worlds: readonly Pick<CreatorWorld, 'id' | 'status'>[],
  ): Promise<Map<string, WorldAudience>> {
    const out = new Map<string, WorldAudience>()
    if (!worlds.length) return out
    const rows = await db.many<{ resource_id: string; audience: string }>(
      'SELECT resource_id, audience FROM shares WHERE service = $1 AND kind = $2 AND resource_id = ANY($3::text[])',
      ['games', 'world', worlds.map((w) => String(w.id))],
    )
    const stored = new Map(rows.map((r) => [String(r.resource_id), r.audience]))
    for (const world of worlds) {
      const audience = stored.get(String(world.id))
      out.set(
        world.id,
        audience !== undefined && AUDIENCES.includes(audience)
          ? (audience as WorldAudience)
          : world.status === 'published'
            ? 'public'
            : 'private',
      )
    }
    return out
  }
  return {
    async audienceOf(world) {
      if (!world) return 'private'
      return (await audiences([world])).get(world.id) ?? 'private'
    },
    async publicIds(worlds) {
      const out = new Set<string>()
      for (const [id, audience] of await audiences(worlds)) if (audience === 'public') out.add(id)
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
