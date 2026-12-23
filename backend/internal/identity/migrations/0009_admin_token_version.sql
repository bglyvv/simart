-- Admin accounts managed by admins (2026-12-23).
--
-- token_version goes into every admin token. Deactivating an admin or
-- changing a password raises it, and tokens issued at a lower version are
-- refused (internal/platform/auth/revoke.go). Tokens from before this change
-- carry no version, which counts as 0, so they stay valid until then.
--
-- Deactivation uses the existing is_deleted / deleted_at / deleted_by. Older
-- code ignores the new column and its INSERTs get the default.
ALTER TABLE admins ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

-- Email uniqueness among admins (any case, deactivated included) is enforced
-- under an advisory lock when an admin is created, not by an index: an index
-- could fail on existing rows that differ only by case.
