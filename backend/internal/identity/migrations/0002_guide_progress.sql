-- The robot guide tour's "already seen" state, per person on the account:
-- the family's parent and each child. One row per person; a PUT overwrites
-- it (latest write wins). No row means the person never finished or skipped
-- the tour. subject_id is a parents.id or children.id (by subject), so there
-- is no foreign key; family_id is kept for the per-family read.
CREATE TABLE IF NOT EXISTS guide_progress (
    subject    text        NOT NULL CHECK (subject IN ('parent', 'child')),
    subject_id uuid        NOT NULL,
    family_id  uuid        NOT NULL,
    version    integer     NOT NULL CHECK (version BETWEEN 1 AND 1000),
    status     text        NOT NULL CHECK (status IN ('completed', 'skipped')),
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (subject, subject_id)
);

CREATE INDEX IF NOT EXISTS ix_guide_progress_family ON guide_progress (family_id);
