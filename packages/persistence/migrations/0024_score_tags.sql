-- phase: expand
-- Plan card 85 (GAMES-02): each round result and haul names the world version it was played on (the content digest
-- the server ran) and the season it finished in (GAMES_SEASON; null outside a season and for older rows).
ALTER TABLE game_round_results ADD COLUMN world_version text COLLATE "C", ADD COLUMN season text COLLATE "C";
ALTER TABLE game_hauls ADD COLUMN world_version text COLLATE "C", ADD COLUMN season text COLLATE "C";
CREATE INDEX game_round_results_season ON game_round_results (game_id, season) WHERE season IS NOT NULL;
CREATE INDEX game_hauls_season ON game_hauls (season) WHERE season IS NOT NULL;
