-- Result visibility and the exam panel's focus tracking.
--
-- Exams: show_results_immediately = false keeps the score, points, correct
-- answers, feedback and XP hidden from children until the author declares
-- the results (results_released_at).
-- Quizzes: quiz_reveal_each shows the correct answer and points after each
-- question; quiz_reveal_end shows the podium and an answer review at the end
-- (otherwise the host declares them).
-- Attempts: focus_violations counts how often a child left the full-screen
-- exam panel (tab switch, other app, leaving full screen).

ALTER TABLE exams ADD COLUMN show_results_immediately boolean NOT NULL DEFAULT true;
ALTER TABLE exams ADD COLUMN results_released_at timestamptz NULL;
ALTER TABLE exams ADD COLUMN quiz_reveal_each boolean NOT NULL DEFAULT true;
ALTER TABLE exams ADD COLUMN quiz_reveal_end boolean NOT NULL DEFAULT true;

ALTER TABLE exam_attempts ADD COLUMN focus_violations integer NOT NULL DEFAULT 0;
