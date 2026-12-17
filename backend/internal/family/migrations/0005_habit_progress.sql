-- Habits done in parts (the water habit fills over 8 taps), decided with the
-- user on 2026-12-17. Only the 'physical' ("Sağlam həyat və gigiyena") catalog
-- habits get counts and animated icons; every other task keeps
-- target_count 1 and anim_icon NULL. Partial progress is kept per child per
-- day in habit_progress; XP is paid once, when a habit reaches its count.
ALTER TABLE habit_tasks ADD COLUMN IF NOT EXISTS target_count int NOT NULL DEFAULT 1;
ALTER TABLE habit_tasks ADD COLUMN IF NOT EXISTS anim_icon text NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_habit_tasks_target_count') THEN
        ALTER TABLE habit_tasks ADD CONSTRAINT ck_habit_tasks_target_count CHECK (target_count BETWEEN 1 AND 20);
    END IF;
END $$;

-- Matched by title within the live 'physical' category (idempotent).
UPDATE habit_tasks t
SET target_count = v.target_count, anim_icon = v.anim_icon
FROM (VALUES
    ('Su içməyi unutmuram', 8, 'droplet'),
    ('Dişlərimi fırçalayıram', 2, 'tooth'),
    ('Sağlam qidalanıram', 5, 'apple'),
    ('Hərəkətdə oluram', 3, 'run'),
    ('Sabaha hazırlaşıram', 3, 'backpack'),
    ('Yuxu rejimimə əməl edirəm', 1, 'moon'),
    ('Əşyalarımı yerinə qoyuram', 1, 'toybox'),
    ('Ekran vaxtıma riayət edirəm', 1, 'screen')
) AS v (title, target_count, anim_icon),
habit_categories c
WHERE t.category_id = c.id AND c.key = 'physical' AND NOT c.is_deleted
  AND t.family_id IS NULL AND NOT t.is_deleted AND t.title = v.title;

CREATE TABLE IF NOT EXISTS habit_progress (
    child_id uuid NOT NULL,
    task_id uuid NOT NULL,
    log_date date NOT NULL,
    count int NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (child_id, task_id, log_date)
);
