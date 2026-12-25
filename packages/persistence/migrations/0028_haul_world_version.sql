-- phase: expand
-- The world version of each Scraplandia haul (plan card 85, GAMES-02): the content digest the room ran at the moment
-- of the extraction, the same one a client must match in hello, so a haul names the version it was made on. Hauls
-- recorded before this column stay null ("version not recorded"), never a guessed version. Numbered 0028 because open
-- pull requests already use 0026 and 0027; the runner allows a gap and refuses a duplicate.
ALTER TABLE game_hauls ADD COLUMN IF NOT EXISTS world_version text COLLATE "C";
