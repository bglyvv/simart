-- Live lessons: a teacher teaches one of their classes with a shared
-- whiteboard and voice. The live part (who is present, hands, permissions,
-- connection setup, the board) is in memory; the database keeps the lesson
-- itself and the board screenshots. Owned by the lesson service; teachers and
-- classes are other services' tables, linked by plain uuids checked in code.

CREATE TABLE lessons (
    id         uuid        PRIMARY KEY,
    teacher_id uuid        NOT NULL,
    class_id   uuid        NOT NULL,
    title      text        NOT NULL,
    started_at timestamptz NOT NULL,
    ended_at   timestamptz NULL
);
CREATE INDEX ix_lessons_teacher ON lessons (teacher_id, started_at DESC);
CREATE INDEX ix_lessons_class ON lessons (class_id, started_at DESC);
CREATE INDEX ix_lessons_live ON lessons (teacher_id) WHERE ended_at IS NULL;

-- Board screenshots: one when the lesson ends, and one before each clear.
CREATE TABLE lesson_boards (
    id         uuid        PRIMARY KEY,
    lesson_id  uuid        NOT NULL REFERENCES lessons (id) ON DELETE CASCADE,
    position   integer     NOT NULL,
    png        bytea       NOT NULL,
    created_at timestamptz NOT NULL
);
CREATE INDEX ix_lesson_boards_lesson ON lesson_boards (lesson_id, position);
