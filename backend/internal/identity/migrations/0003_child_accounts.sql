-- Separate child and parent accounts (2026-12-21).
--
-- A child can now have its own login (email + password) and links to a
-- parent with an invite code. Children created the old way (by a parent,
-- no login) keep email/password_hash NULL and work as before.

ALTER TABLE children
    ADD COLUMN IF NOT EXISTS email         text NULL,  -- stored trimmed and lower-case
    ADD COLUMN IF NOT EXISTS password_hash text NULL,  -- ASP.NET Identity PBKDF2, like parents
    ADD COLUMN IF NOT EXISTS invite_code   text NULL;  -- 8 chars, no dash; only children with a login

ALTER TABLE parents
    ADD COLUMN IF NOT EXISTS invite_code text NULL;    -- set at signup; older parents get one lazily

-- A family emptied by a link ("retired") is soft-deleted like a deactivated
-- one, but marked so the admin's "deactivated" list and reactivate skip it.
ALTER TABLE families
    ADD COLUMN IF NOT EXISTS retired_at  timestamptz NULL,
    ADD COLUMN IF NOT EXISTS merged_into uuid        NULL;

-- One email = one active account. Within each table the indexes enforce it;
-- across parents and children the signup transactions take an advisory lock
-- on the email and check both tables.
CREATE UNIQUE INDEX IF NOT EXISTS ux_parents_email_active
    ON parents (lower(email)) WHERE NOT is_deleted;
CREATE UNIQUE INDEX IF NOT EXISTS ux_children_email_active
    ON children (lower(email)) WHERE email IS NOT NULL AND NOT is_deleted;

CREATE UNIQUE INDEX IF NOT EXISTS ux_parents_invite_code
    ON parents (invite_code) WHERE invite_code IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_children_invite_code
    ON children (invite_code) WHERE invite_code IS NOT NULL;

-- A reset token belongs to a parent or to a child account, never both.
ALTER TABLE password_reset_tokens
    ALTER COLUMN parent_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS child_id uuid NULL REFERENCES children (id) ON DELETE CASCADE;
ALTER TABLE password_reset_tokens
    ADD CONSTRAINT ck_password_reset_tokens_owner CHECK ((parent_id IS NULL) <> (child_id IS NULL));
CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_child_id ON password_reset_tokens (child_id);
