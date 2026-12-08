-- Game time: a game starts when the child opens it and ends when it's
-- completed. Opening a game creates a session (it also uses up that game's one
-- play of the day); completing it writes the game_results row, which keeps
-- the start so the time taken can be shown.
CREATE TABLE IF NOT EXISTS game_sessions (
    id uuid PRIMARY KEY,
    child_id uuid NOT NULL,
    game_id uuid NOT NULL,
    difficulty text NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
    started_at timestamptz NOT NULL,
    finished_at timestamptz NULL,
    result_id uuid NULL
);
CREATE INDEX IF NOT EXISTS ix_game_sessions_child_started ON game_sessions (child_id, started_at DESC);
ALTER TABLE game_results ADD COLUMN IF NOT EXISTS started_at timestamptz NULL;
