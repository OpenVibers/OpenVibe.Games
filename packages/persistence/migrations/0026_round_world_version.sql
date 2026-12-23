-- phase: expand
-- The world version of each recorded round (plan card 85, GAMES-02): the content digest the room ran when the round
-- finished, the same one a client must match in hello. A round's board can then say which version each score was
-- played on. Rows recorded before this column stay null ("version not recorded"), never a guessed version.
ALTER TABLE game_round_results ADD COLUMN IF NOT EXISTS world_version text COLLATE "C";
