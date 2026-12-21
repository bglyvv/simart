-- Child's school (2026-12-21).
--
-- children.school is the plain school name: picked from the region's list
-- in the frontend, or typed after "Digər". Optional: NULL when not given.
-- Stored trimmed, at most 200 characters (checked by the service).
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS school text NULL;

-- A profile-change request can also change the school. school_change says
-- whether it does; new_school is the new value (NULL = clear it).
ALTER TABLE child_profile_change_requests
    ADD COLUMN IF NOT EXISTS school_change boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS new_school    text    NULL;
