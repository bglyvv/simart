-- When the video itself went live on YouTube (not when it was added to a
-- playlist), for "newest first" lists. NULL when it isn't known yet: the
-- service fills missing dates from YouTube at start-up.
ALTER TABLE videos ADD COLUMN IF NOT EXISTS published_at timestamptz NULL;
