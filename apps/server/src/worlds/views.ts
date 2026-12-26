import { CREATOR_WORLD_ID } from '@openvibe/content'
import type { CreatorWorld } from '@openvibe/persistence'

/**
 * A creator world's name in OpenVibe.Media's view store (openvibe-shared ov-views.js), the one every card and page of
 * the world carries, here and on any other site: `games:world:<id>`, the kind its share card already names. Only a
 * published world is everyone's, so only it is counted and shown; a draft or a taken-down world gets null, and the page
 * that draws it carries no ref, no count and no open.
 */
export function worldViewRef(world: Pick<CreatorWorld, 'id' | 'status'>): string | null {
  return world.status === 'published' && CREATOR_WORLD_ID.test(world.id)
    ? `games:world:${world.id}`
    : null
}
