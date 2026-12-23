-- Signatures for the shared inbox: each admin's own one with their settings,
-- and one that belongs to the inbox. Owned by the mail service. Admins are
-- identity's table, linked by plain uuids from the token (no foreign key).

CREATE TABLE mail_admin_signatures (
    admin_id          uuid        PRIMARY KEY,
    body              text        NOT NULL DEFAULT '' CHECK (char_length(body) <= 2000),
    default_signature text        NOT NULL DEFAULT 'none' CHECK (default_signature IN ('personal', 'shared', 'none')),
    use_in_replies    boolean     NOT NULL DEFAULT true,
    updated_at        timestamptz NOT NULL
);

CREATE TABLE mail_shared_signature (
    -- always true, so there can only be one row
    only_row   boolean     PRIMARY KEY DEFAULT true CHECK (only_row),
    body       text        NOT NULL DEFAULT '' CHECK (char_length(body) <= 2000),
    updated_at timestamptz NOT NULL,
    updated_by uuid        NOT NULL
);
