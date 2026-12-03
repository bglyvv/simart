-- Teacher accounts (the exam module's authors besides the admin). Created by
-- the admin; there is no public signup.
CREATE TABLE teachers (
    id            uuid        PRIMARY KEY,
    full_name     text        NOT NULL,
    email         text        NOT NULL,
    password_hash text        NOT NULL,
    created_at    timestamptz NOT NULL,
    is_deleted    boolean     NOT NULL DEFAULT false,
    deleted_at    timestamptz NULL,
    deleted_by    uuid        NULL
);

-- One account per email, deactivated ones included (reactivate instead).
CREATE UNIQUE INDEX ux_teachers_email ON teachers (email);
