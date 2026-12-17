-- Multiple-choice questions on admin catalog habits (family_id IS NULL).
-- A habit with questions is completed only when every question is answered
-- exactly right (the selected options equal the correct ones). Saving a
-- task's questions replaces them wholesale (delete + insert), so nothing else
-- may reference these rows. Answers are never stored.
CREATE TABLE IF NOT EXISTS habit_task_questions (
    id uuid PRIMARY KEY,
    task_id uuid NOT NULL REFERENCES habit_tasks (id) ON DELETE CASCADE,
    position int NOT NULL,
    text text NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_habit_task_questions_task ON habit_task_questions (task_id, position);

CREATE TABLE IF NOT EXISTS habit_task_question_options (
    id uuid PRIMARY KEY,
    question_id uuid NOT NULL REFERENCES habit_task_questions (id) ON DELETE CASCADE,
    position int NOT NULL,
    text text NOT NULL,
    is_correct boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS ix_habit_task_question_options_question ON habit_task_question_options (question_id, position);
