import { CREATOR_WORLD_ID } from '@openvibe/content'
import type { CreatorWorld } from '@openvibe/persistence'
import type { WorldSharing } from './sharing.js'

/** A world's audience on its Share sheet (worlds/sharing.ts): Everyone, Anyone with the link, Specific people, Only me. */
export type WorldAudience = 'public' | 'link' | 'people' | 'private'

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
 * The ids among `worlds` that are everyone's now, in one read of their share rows. Without sharing (no platform) there
 * are no rows and a world's status is its audience, as in `audienceOf`; a failed read names none, so nothing is counted.
 */
export async function everyonesWorlds(
  worlds: readonly Pick<CreatorWorld, 'id' | 'status'>[],
  sharing?: Pick<WorldSharing, 'publicIds'> | null,
): Promise<ReadonlySet<string>> {
  const published = worlds.filter((w) => w.status === 'published')
  if (!published.length) return new Set()
  if (!sharing) return new Set(published.map((w) => w.id))
  try {
    return await sharing.publicIds(published)
  } catch {
    return new Set()
  }
}
