-- Teacher messaging: one-to-one chats between a teacher and a student, and
-- groups a teacher creates from students in their classes. Owned by the chat
-- service. Teachers, children and classes are other services' tables, linked
-- by plain uuids checked in code (no foreign keys), like the exam module.

CREATE TABLE chat_conversations (
    id                    uuid        PRIMARY KEY,
    kind                  text        NOT NULL CHECK (kind IN ('direct', 'group')),
    teacher_id            uuid        NOT NULL,
    -- direct chats only: the student
    child_id              uuid        NULL,
    -- groups only
    title                 text        NOT NULL DEFAULT '',
    -- groups only: students read but can't write
    teacher_only          boolean     NOT NULL DEFAULT false,
    -- the teacher's read position (the conversation has one teacher)
    teacher_last_read_seq bigint      NOT NULL DEFAULT 0,
    created_at            timestamptz NOT NULL,
    is_deleted            boolean     NOT NULL DEFAULT false,
    deleted_at            timestamptz NULL,
    CHECK ((kind = 'direct') = (child_id IS NOT NULL))
);
CREATE UNIQUE INDEX ux_chat_direct ON chat_conversations (teacher_id, child_id) WHERE kind = 'direct';
CREATE INDEX ix_chat_conversations_teacher ON chat_conversations (teacher_id) WHERE NOT is_deleted;

-- The students in a conversation (a direct chat has exactly one).
CREATE TABLE chat_members (
    conversation_id uuid        NOT NULL REFERENCES chat_conversations (id) ON DELETE CASCADE,
    child_id        uuid        NOT NULL,
    added_at        timestamptz NOT NULL,
    last_read_seq   bigint      NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, child_id)
);
CREATE INDEX ix_chat_members_child ON chat_members (child_id);

CREATE TABLE chat_messages (
    seq             bigserial   PRIMARY KEY,
    id              uuid        NOT NULL UNIQUE,
    conversation_id uuid        NOT NULL REFERENCES chat_conversations (id) ON DELETE CASCADE,
    sender_type     text        NOT NULL CHECK (sender_type IN ('teacher', 'child')),
    sender_id       uuid        NOT NULL,
    body            text        NOT NULL,
    created_at      timestamptz NOT NULL,
    -- removed by the teacher (moderation); the text is no longer shown
    deleted_at      timestamptz NULL
);
CREATE INDEX ix_chat_messages_conversation ON chat_messages (conversation_id, seq);
