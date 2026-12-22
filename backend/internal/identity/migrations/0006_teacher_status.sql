-- Teacher self-signup with admin approval (2026-12-22).
--
-- A teacher who signs up at POST /api/teachers/signup starts as 'pending'
-- and can log in only once an admin approves ('active'). 'rejected' is the
-- admin's "no". Every existing teacher was created by the admin and becomes
-- 'active' through the default, and the admin-create INSERT (which doesn't
-- name the column) keeps creating active teachers, so code deployed before
-- this change behaves exactly as before.
--
-- Deactivation (is_deleted) stays a separate switch on top of the status:
-- a deactivated teacher can't log in whatever the status, and reactivating
-- brings back the status it had.
--
-- school is an optional free-text field from the signup form, so the admin
-- can tell who is asking. reviewed_at/reviewed_by record the last approve or
-- reject. IF NOT EXISTS makes a re-run a no-op.
ALTER TABLE teachers
    ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
        CONSTRAINT ck_teachers_status CHECK (status IN ('pending', 'active', 'rejected')),
    ADD COLUMN IF NOT EXISTS school      text        NULL,
    ADD COLUMN IF NOT EXISTS reviewed_at timestamptz NULL,
    ADD COLUMN IF NOT EXISTS reviewed_by uuid        NULL;
