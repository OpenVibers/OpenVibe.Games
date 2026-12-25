-- phase: expand
-- A surf run's receipt (plan card 163): which runtime timed the run and which compiled map it ran, so a browser
-- run is never compared with a run from another engine (the native Source build) or with an older layout of the map.
-- Every row before this migration was timed by this server, so the runtime default is true for them; their map
-- digest is unknown (NULL), and their receipt says so instead of guessing.
ALTER TABLE surf_runs ADD COLUMN IF NOT EXISTS runtime text NOT NULL DEFAULT 'openvibe-browser';
ALTER TABLE surf_runs ADD COLUMN IF NOT EXISTS map_digest text;
