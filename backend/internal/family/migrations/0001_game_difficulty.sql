-- Adaptive mini-games: each result records the level it was played at.
-- game_results is a .NET-era table; older rows stay NULL (played before
-- levels existed; the level logic counts them at the child's current level).
ALTER TABLE game_results ADD COLUMN IF NOT EXISTS difficulty text NULL
    CHECK (difficulty IN ('easy', 'medium', 'hard'));
CREATE INDEX IF NOT EXISTS ix_game_results_child_played ON game_results (child_id, played_at DESC);
