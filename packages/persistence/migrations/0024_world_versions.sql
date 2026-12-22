-- phase: expand
-- Versions of a published creator world (plan card 85, GAMES-02): each time what players get changes (the world is
-- published, or its map is saved while published) the map is kept as the next numbered version, so a page can say
-- which version people play, a recording can name the map it ran, and the owner can put an earlier one back.
-- creator_worlds.version is the newest version's number (0 for a world never published). The store keeps the last
-- ten versions of each world; removing the world removes them.
ALTER TABLE creator_worlds ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS creator_world_versions (
    world_id     text COLLATE "C" NOT NULL REFERENCES creator_worlds (id) ON DELETE CASCADE,
    version      integer NOT NULL,
    revision     text COLLATE "C" NOT NULL,
    title        text NOT NULL,
    map          jsonb NOT NULL,
    published_at bigint NOT NULL,
    PRIMARY KEY (world_id, version)
);
-- A world already published before this migration keeps the map players have now as version 1, so its first save
-- afterwards becomes version 2 and the public baseline stays restorable. Running it again changes nothing.
INSERT INTO creator_world_versions (world_id, version, revision, title, map, published_at)
SELECT id, 1, revision, title, map, GREATEST(published_at, updated_at) FROM creator_worlds
WHERE status = 'published' AND version = 0
ON CONFLICT (world_id, version) DO NOTHING;
UPDATE creator_worlds w SET version = 1
WHERE w.status = 'published' AND w.version = 0
  AND EXISTS (SELECT 1 FROM creator_world_versions v WHERE v.world_id = w.id AND v.version = 1);
