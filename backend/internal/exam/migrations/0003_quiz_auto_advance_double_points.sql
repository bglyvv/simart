-- Live quiz options: move on to the next question by itself once the time is
-- up (after a short look at the results), and questions worth double points.

ALTER TABLE exams ADD COLUMN quiz_auto_advance boolean NOT NULL DEFAULT false;
ALTER TABLE exam_questions ADD COLUMN double_points boolean NOT NULL DEFAULT false;
