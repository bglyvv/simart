-- Partner self-signup with admin approval, and partner password reset
-- (2026-12-22).
--
-- partners is a .NET-era table (id, name, email, password_hash, created_at).
-- A partner who signs up at POST /api/partners/signup starts 'pending' and can
-- log in only once an admin approves ('active'); 'rejected' is the admin's
-- "no". The six demo partners (and any partner made before this) become
-- 'active' through the default, so nothing changes for them, and the
-- partners service (which only reads partners.name) is unaffected.
--
-- phone and business_type come from the signup form; NULL for older rows.
-- business_type is a slug checked in code (bookstore, cafe, bank, toy_store,
-- education, entertainment, other), not here, so the list can grow without a
-- migration. There is no deactivation for partners.
ALTER TABLE partners
    ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
        CONSTRAINT ck_partners_status CHECK (status IN ('pending', 'active', 'rejected')),
    ADD COLUMN IF NOT EXISTS phone         text        NULL,
    ADD COLUMN IF NOT EXISTS business_type text        NULL,
    ADD COLUMN IF NOT EXISTS reviewed_at   timestamptz NULL,
    ADD COLUMN IF NOT EXISTS reviewed_by   uuid        NULL;

-- Email uniqueness among partners is enforced by the signup transaction
-- (advisory lock on the lower-cased email plus a check), not by an index:
-- an index could fail on existing rows that differ only by case.

-- A reset token now belongs to exactly one of a parent, a child account, a
-- teacher or a partner. Older code never writes partner_id, so it still
-- passes the widened check.
ALTER TABLE password_reset_tokens
    ADD COLUMN IF NOT EXISTS partner_id uuid NULL REFERENCES partners (id) ON DELETE CASCADE;

ALTER TABLE password_reset_tokens DROP CONSTRAINT IF EXISTS ck_password_reset_tokens_owner;
ALTER TABLE password_reset_tokens
    ADD CONSTRAINT ck_password_reset_tokens_owner
        CHECK (num_nonnulls(parent_id, child_id, teacher_id, partner_id) = 1);

CREATE INDEX IF NOT EXISTS ix_password_reset_tokens_partner_id ON password_reset_tokens (partner_id);
