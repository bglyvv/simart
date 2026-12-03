-- A start time for an assigned exam: before it, children see the exam as
-- upcoming (with a countdown in the last 24 hours) and can't open it.

ALTER TABLE exam_assignments ADD COLUMN starts_at timestamptz NULL;
