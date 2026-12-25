-- phase: migrate
-- Plan card 85 (GAMES-02): a world already published before migration 0024 had no version rows, so its first save
-- afterwards became version 1 and the map players had was lost. Such a world keeps the map players have now as
-- version 1, so its next save becomes version 2 and the public baseline stays restorable. Running it again changes
-- nothing (only worlds still at version 0 are touched). Numbered 0031: main took 0026 and 0028, open pull requests use
-- 0029 and 0030, and the runner refuses a migration numbered below one already applied.
INSERT INTO creator_world_versions (world_id, version, revision, title, map, published_at)
SELECT id, 1, revision, title, map, GREATEST(published_at, updated_at) FROM creator_worlds
WHERE status = 'published' AND version = 0
ON CONFLICT (world_id, version) DO NOTHING;
UPDATE creator_worlds w SET version = 1
WHERE w.status = 'published' AND w.version = 0
  AND EXISTS (SELECT 1 FROM creator_world_versions v WHERE v.world_id = w.id AND v.version = 1);
