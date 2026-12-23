-- phase: expand
-- A remix's credit names the version it copied (plan card 85, GAMES-02): the source world's published version number
-- (migration 0024) when the copied map was that version, so the world page can say "Remix of X (version N)" and a
-- later change to X does not blur which map the remix started from. NULL for remixes made before this column, and
-- for an owner's copy of a world that was not published.
ALTER TABLE creator_worlds ADD COLUMN IF NOT EXISTS remixed_from_version integer;
