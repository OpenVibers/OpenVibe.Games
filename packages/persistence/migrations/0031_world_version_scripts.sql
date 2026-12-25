-- phase: expand
-- A published version of a creator world keeps its scripts too (plan card 85, GAMES-02): saving a published world's
-- scripts is a new version, a version names the scripts players ran with it, and putting a version back puts its
-- scripts back with its map. NULL is a version kept before this column: its scripts were not recorded, and putting it
-- back leaves the world's scripts as they are.
-- Numbered 0031, not 0027: main applied 0028 first, the runner refuses a migration older than an applied one, and an
-- open pull request already uses 0029.
ALTER TABLE creator_world_versions ADD COLUMN IF NOT EXISTS scripts jsonb;
