-- phase: expand
-- A creator world's script the sandbox turned off (plan card 85, GAMES-02): over its time per tick, its memory or its
-- stack, or failing again and again. One row per script, the latest stop: /worlds shows it to the owner while the world
-- still has that exact script (`fingerprint` is a hash of its id, entry, code and budgets), with a button that puts
-- back the newest kept version without it. Removing the world removes its rows.
CREATE TABLE IF NOT EXISTS creator_world_script_stops (
    world_id       text COLLATE "C" NOT NULL REFERENCES creator_worlds (id) ON DELETE CASCADE,
    script_id      text COLLATE "C" NOT NULL,
    script_version text NOT NULL,
    fingerprint    text COLLATE "C" NOT NULL,
    reason         text NOT NULL,
    stopped_at     bigint NOT NULL,
    PRIMARY KEY (world_id, script_id)
);
