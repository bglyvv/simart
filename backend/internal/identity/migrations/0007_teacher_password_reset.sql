-- Teacher password reset by email (2026-12-22).
--
-- A reset token now belongs to exactly one of a parent, a child account or a
-- teacher. The new column is nullable, and code deployed before this change
-- only ever writes parent_id or child_id, which still satisfies the widened
-- check, so it keeps working unchanged.
ALTER TABLE password_reset_tokens
    ADD COLUMN IF NOT EXISTS teacher_id uuid NULL REFERENCES teachers (id) ON DELETE CASCADE;

ALTER TABLE password_reset_tokens DROP CONSTRAINT IF EXISTS ck_password_reset_tokens_owner;
ALTER TABLE password_reset_tokens
    ADD CONSTRAINT ck_password_reset_tokens_owner
        CHECK (num_nonnulls(parent_id, child_id, teacher_id) = 1);

CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_teacher_id ON password_reset_tokens (teacher_id);
