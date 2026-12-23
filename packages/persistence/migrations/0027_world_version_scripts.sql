-- phase: expand
-- A published version of a creator world keeps its scripts too (plan card 85, GAMES-02): saving a published world's
-- scripts is a new version, a version names the scripts players ran with it, and putting a version back puts its
-- scripts back with its map. NULL is a version kept before this column: its scripts were not recorded, and putting it
-- back leaves the world's scripts as they are.
ALTER TABLE creator_world_versions ADD COLUMN IF NOT EXISTS scripts jsonb;
