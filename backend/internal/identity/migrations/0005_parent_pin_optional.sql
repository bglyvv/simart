-- Parent PIN is optional (2026-12-22).
--
-- The family gate was removed, so signup no longer asks for a PIN. A parent
-- who signs up without one has pin_hash NULL. children.pin_hash is already
-- nullable. Dropping NOT NULL is safe for code that still always writes a
-- PIN, and is a no-op when run again.
ALTER TABLE parents
    ALTER COLUMN pin_hash DROP NOT NULL;
