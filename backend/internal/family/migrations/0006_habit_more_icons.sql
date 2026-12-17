-- Animated icons for the 15 learning and social catalog habits (approved by
-- the user on 2026-12-17), so every catalog habit has its own icon. Matched by
-- title within the live category; target_count is left alone. Idempotent.
UPDATE habit_tasks t
SET anim_icon = v.anim_icon
FROM (VALUES
    ('learning', 'Mütaliə vaxtım', 'book'),
    ('learning', 'Dərs vaxtımı planlayıram', 'clock'),
    ('learning', 'Günümü planlaşdırıram', 'checklist'),
    ('learning', 'Yeni məlumat kəşf edirəm', 'magnifier'),
    ('learning', 'Öyrəndiyimi izah edirəm', 'speech'),
    ('learning', 'Suallar verirəm', 'question'),
    ('learning', 'Yeni bacarıq məşq edirəm', 'puzzle'),
    ('learning', 'Səhvimdən öyrənirəm', 'bulb'),
    ('social', 'Hisslərimi ifadə edirəm', 'heart'),
    ('social', 'Kömək edirəm', 'hands'),
    ('social', 'Paylaşmağı öyrənirəm', 'gift'),
    ('social', 'Birlikdə oynayıram', 'ball'),
    ('social', 'Yaradıram', 'palette'),
    ('social', 'Təbiəti müşahidə edirəm', 'leaf'),
    ('social', 'Yeni oyun sınayıram', 'dice')
) AS v (cat_key, title, anim_icon),
habit_categories c
WHERE t.category_id = c.id AND c.key = v.cat_key AND NOT c.is_deleted
  AND t.family_id IS NULL AND NOT t.is_deleted AND t.title = v.title;
