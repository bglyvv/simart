-- Exam module: exams and live quizzes, classes, assignments, attempts,
-- answers and quiz session results. Owned by the exam service. Links to other
-- services' tables (children, teachers, admins) are plain uuids checked in
-- code, never foreign keys, so the services' migrations stay independent.

CREATE TABLE exams (
    id                 uuid        PRIMARY KEY,
    kind               text        NOT NULL CHECK (kind IN ('exam', 'quiz')),
    owner_type         text        NOT NULL CHECK (owner_type IN ('admin', 'teacher')),
    owner_id           uuid        NOT NULL,
    title              text        NOT NULL,
    description        text        NOT NULL DEFAULT '',
    time_limit_minutes integer     NULL,
    status             text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
    created_at         timestamptz NOT NULL,
    updated_at         timestamptz NOT NULL,
    is_deleted         boolean     NOT NULL DEFAULT false,
    deleted_at         timestamptz NULL
);
CREATE INDEX ix_exams_owner ON exams (owner_type, owner_id) WHERE NOT is_deleted;

CREATE TABLE exam_questions (
    id                 uuid    PRIMARY KEY,
    exam_id            uuid    NOT NULL REFERENCES exams (id) ON DELETE CASCADE,
    position           integer NOT NULL,
    type               text    NOT NULL CHECK (type IN ('single', 'multiple', 'open')),
    text               text    NOT NULL,
    points             integer NOT NULL,
    time_limit_seconds integer NULL,
    model_answer       text    NOT NULL DEFAULT ''
);
CREATE INDEX ix_exam_questions_exam ON exam_questions (exam_id, position);

CREATE TABLE exam_options (
    id          uuid    PRIMARY KEY,
    question_id uuid    NOT NULL REFERENCES exam_questions (id) ON DELETE CASCADE,
    position    integer NOT NULL,
    text        text    NOT NULL,
    is_correct  boolean NOT NULL
);
CREATE INDEX ix_exam_options_question ON exam_options (question_id, position);

CREATE TABLE classes (
    id         uuid        PRIMARY KEY,
    teacher_id uuid        NOT NULL,
    name       text        NOT NULL,
    join_code  text        NOT NULL,
    created_at timestamptz NOT NULL,
    is_deleted boolean     NOT NULL DEFAULT false,
    deleted_at timestamptz NULL
);
CREATE UNIQUE INDEX ux_classes_join_code ON classes (join_code);
CREATE INDEX ix_classes_teacher ON classes (teacher_id) WHERE NOT is_deleted;

CREATE TABLE class_members (
    class_id  uuid        NOT NULL REFERENCES classes (id) ON DELETE CASCADE,
    child_id  uuid        NOT NULL,
    joined_at timestamptz NOT NULL,
    PRIMARY KEY (class_id, child_id)
);
CREATE INDEX ix_class_members_child ON class_members (child_id);

CREATE TABLE exam_assignments (
    id         uuid        PRIMARY KEY,
    exam_id    uuid        NOT NULL REFERENCES exams (id) ON DELETE CASCADE,
    class_id   uuid        NULL REFERENCES classes (id) ON DELETE CASCADE,
    min_age    integer     NULL,
    max_age    integer     NULL,
    due_at     timestamptz NULL,
    created_at timestamptz NOT NULL
);
CREATE INDEX ix_exam_assignments_exam ON exam_assignments (exam_id);
CREATE INDEX ix_exam_assignments_class ON exam_assignments (class_id);

CREATE TABLE exam_attempts (
    id            uuid        PRIMARY KEY,
    assignment_id uuid        NOT NULL REFERENCES exam_assignments (id) ON DELETE CASCADE,
    child_id      uuid        NOT NULL,
    started_at    timestamptz NOT NULL,
    submitted_at  timestamptz NULL,
    status        text        NOT NULL CHECK (status IN ('in_progress', 'pending_review', 'graded')),
    score         numeric(8,2) NULL,
    max_score     integer     NOT NULL,
    xp_awarded    integer     NULL,
    UNIQUE (assignment_id, child_id)
);
CREATE INDEX ix_exam_attempts_child ON exam_attempts (child_id);

CREATE TABLE exam_answers (
    id             uuid        PRIMARY KEY,
    attempt_id     uuid        NOT NULL REFERENCES exam_attempts (id) ON DELETE CASCADE,
    question_id    uuid        NOT NULL REFERENCES exam_questions (id) ON DELETE CASCADE,
    option_ids     uuid[]      NOT NULL DEFAULT '{}',
    text_answer    text        NOT NULL DEFAULT '',
    points_awarded numeric(8,2) NULL,
    feedback       text        NOT NULL DEFAULT '',
    graded_at      timestamptz NULL,
    UNIQUE (attempt_id, question_id)
);

CREATE TABLE quiz_sessions (
    id         uuid        PRIMARY KEY,
    exam_id    uuid        NOT NULL REFERENCES exams (id) ON DELETE CASCADE,
    host_type  text        NOT NULL,
    host_id    uuid        NOT NULL,
    pin        text        NOT NULL,
    started_at timestamptz NOT NULL,
    ended_at   timestamptz NULL
);
CREATE INDEX ix_quiz_sessions_host ON quiz_sessions (host_type, host_id);

CREATE TABLE quiz_players (
    id         uuid    PRIMARY KEY,
    session_id uuid    NOT NULL REFERENCES quiz_sessions (id) ON DELETE CASCADE,
    nickname   text    NOT NULL,
    score      integer NOT NULL,
    rank       integer NOT NULL
);
CREATE INDEX ix_quiz_players_session ON quiz_players (session_id);
