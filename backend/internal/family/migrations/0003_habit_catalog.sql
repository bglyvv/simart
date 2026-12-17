-- The admin habit catalog approved by the user on 2026-12-17: three
-- categories (physical, learning, social) with 23 tasks.
--   * the existing 'physical' category is renamed (key and icon kept);
--   * the old admin task 'Su içmək (4/4 stəkan)' is soft-deleted (its
--     completions and XP rows are left as they are);
--   * missing categories and tasks are inserted with fixed ids, each only when
--     no non-deleted row with the same key (category) or the same title in
--     that category (admin task) exists, so a rerun or a fresh database never
--     duplicates anything.
-- Generated from habits_spec.json by a script; titles and notes are copied
-- byte-for-byte.

UPDATE habit_categories SET title = 'Sağlam həyat və gigiyena', icon = 'water'
WHERE key = 'physical' AND NOT is_deleted;

UPDATE habit_tasks SET is_deleted = true, deleted_at = now()
WHERE id = '5d9894ec-bd13-44e8-b071-d110f3043701' AND family_id IS NULL AND NOT is_deleted;

INSERT INTO habit_categories (id, key, title, icon, is_deleted)
SELECT 'e5e39f11-7b59-530d-84da-f4247140748a', 'physical', 'Sağlam həyat və gigiyena', 'water', false
WHERE NOT EXISTS (SELECT 1 FROM habit_categories WHERE key = 'physical' AND NOT is_deleted)
ON CONFLICT (id) DO NOTHING;

INSERT INTO habit_categories (id, key, title, icon, is_deleted)
SELECT '043eb4bd-6956-5b9c-9e56-90f5a506a441', 'learning', 'Öyrənmə və müstəqillik', 'books', false
WHERE NOT EXISTS (SELECT 1 FROM habit_categories WHERE key = 'learning' AND NOT is_deleted)
ON CONFLICT (id) DO NOTHING;

INSERT INTO habit_categories (id, key, title, icon, is_deleted)
SELECT '867b16f0-a3e9-5547-8552-28d820a691c5', 'social', 'Sosial-emosional inkişaf və yaradıcılıq', 'palette', false
WHERE NOT EXISTS (SELECT 1 FROM habit_categories WHERE key = 'social' AND NOT is_deleted)
ON CONFLICT (id) DO NOTHING;

INSERT INTO habit_tasks (id, category_id, title, note, xp_value, family_id, is_deleted)
SELECT v.id, c.id, v.title, v.note, v.xp, NULL, false
FROM (VALUES
    ('61e70caa-48e0-5deb-afe2-a021028757eb'::uuid, 'physical', 'Dişlərimi fırçalayıram', 'Səhər və axşam dişlərini fırçalamaqla ağız boşluğunun gündəlik gigiyenasına diqqət yetirmək. Təkrarlanma: hər gün.', 3),
    ('dbae6fd5-76ee-52d0-9e8e-5ff569ed2ffe'::uuid, 'physical', 'Yuxu rejimimə əməl edirəm', 'Ailə ilə razılaşdırılmış vaxtda yatmağa hazırlaşmaq və yaşına uyğun müddətdə yatmaq. Təkrarlanma: hər gün.', 3),
    ('66b0fc4c-caa9-52fc-bd70-422eaa238477'::uuid, 'physical', 'Su içməyi unutmuram', 'Gün ərzində müntəzəm su içmək. Tətbiqdə konkret miqdar uşağın yaşına və ehtiyacına uyğun müəyyənləşdirilməlidir. Təkrarlanma: hər gün.', 3),
    ('2e3308c8-d149-55bb-87b5-d3a891c7d398'::uuid, 'physical', 'Sağlam qidalanıram', 'Gündəlik qidalanmada meyvə və tərəvəz kimi faydalı qidalara yer vermək. Təkrarlanma: hər gün.', 3),
    ('362e574a-f40f-593f-942a-9d408d34bbad'::uuid, 'physical', 'Hərəkətdə oluram', 'Gəzinti, oyun, rəqs və ya idman kimi yaşa uyğun fiziki fəaliyyətlə məşğul olmaq. Təkrarlanma: hər gün.', 3),
    ('4075a9e2-d96b-581a-860c-ac199afb0b2a'::uuid, 'physical', 'Əşyalarımı yerinə qoyuram', 'Oyun və ya dərs bitdikdən sonra istifadə etdiyi əşyaları toplamaq və yerinə qoymaq. Təkrarlanma: hər gün.', 3),
    ('89c9ae15-1203-5857-97c7-1b39df8f9504'::uuid, 'physical', 'Ekran vaxtıma riayət edirəm', 'Valideynlə razılaşdırılmış telefon, planşet və televizor vaxtına əməl etmək. Təkrarlanma: ailə ilə razılaşdırılmış rejim üzrə.', 3),
    ('02471e05-86e1-52b1-8440-c638fb4a293a'::uuid, 'physical', 'Sabaha hazırlaşıram', 'Məktəb günlərində çantasını, geyimini və lazım olan əşyalarını əvvəlcədən hazırlamaq. Təkrarlanma: məktəb günlərində', 3),
    ('22502f65-6bdb-582b-ba2b-e2e4547fc7e7'::uuid, 'learning', 'Mütaliə vaxtım', 'Dərslikdən kənar yaşına və marağına uyğun bədii, elmi-kütləvi və ya ensiklopedik kitab oxumaq. Təkrarlanma: hər gün və ya həftədə bir neçə dəfə.', 3),
    ('e337832c-a981-5499-a9d2-3492cb4ec822'::uuid, 'learning', 'Dərs vaxtımı planlayıram', 'Məktəb tapşırıqlarını yerinə yetirmək üçün uyğun vaxt müəyyənləşdirmək və işləri ardıcıllıqla tamamlamaq. Təkrarlanma: məktəb günlərində.', 3),
    ('af4f43d7-4334-5f4e-a1b2-bb2b61566bcd'::uuid, 'learning', 'Günümü planlaşdırıram', 'Gün ərzində görəcəyi əsas işləri müəyyənləşdirmək və tamamladıqca qeyd etmək. Təkrarlanma: hər gün.', 3),
    ('1a1218e7-47a7-5530-b4b7-2747bd599e46'::uuid, 'learning', 'Yeni məlumat kəşf edirəm', 'Maraqlandığı mövzu haqqında kitabdan və ya etibarlı mənbədən yeni məlumat tapmaq. Təkrarlanma: həftədə 2–3 dəfə.', 5),
    ('cf592594-8e26-5a71-bb5a-5639b99e450e'::uuid, 'learning', 'Öyrəndiyimi izah edirəm', 'Oxuduğu və ya öyrəndiyi məlumatı valideyninə, dostuna və ya ailə üzvünə öz sözləri ilə danışmaq. Təkrarlanma: həftədə 2–3 dəfə.', 5),
    ('4bd9adf7-925c-549b-bd85-745b1aa7bb1f'::uuid, 'learning', 'Suallar verirəm', 'Oxuduğu, gördüyü və ya öyrəndiyi mövzu ilə bağlı “niyə?” və “necə?” sualları vermək. Təkrarlanma: mütəmadi, öyrənmə zamanı.', 3),
    ('98a441c4-24cc-5ed4-8ce0-d88cae0527dd'::uuid, 'learning', 'Yeni bacarıq məşq edirəm', 'Xarici dil, məntiq, kodlaşdırma, musiqi və ya başqa maraq sahəsi üzrə məşq etmək. Təkrarlanma: həftədə 2–3 dəfə.', 5),
    ('56e0b7e7-e9c3-563f-9ec0-aa2fe5054605'::uuid, 'learning', 'Səhvimdən öyrənirəm', 'Çətinliklə qarşılaşdıqda nəyin alınmadığını və növbəti dəfə nəyi fərqli edə biləcəyini düşünmək. Təkrarlanma: fəaliyyətdən sonra və ya həftəlik.', 5),
    ('00da3c75-23ca-5bbc-854a-fd1c828e084c'::uuid, 'social', 'Hisslərimi ifadə edirəm', 'Nə hiss etdiyini sözlərlə ifadə etmək və lazım gəldikdə böyüklərdən dəstək istəmək. Təkrarlanma: mütəmadi, gündəlik ünsiyyətdə.', 3),
    ('9b3347cb-8940-5d86-868f-e07b2736f402'::uuid, 'social', 'Kömək edirəm', 'Ailə üzvünə və ya dostuna uyğun, kiçik bir işdə könüllü kömək göstərmək. Təkrarlanma: həftədə bir neçə dəfə.', 5),
    ('db55e5bc-d26f-5707-8c2b-2dac54b21e70'::uuid, 'social', 'Paylaşmağı öyrənirəm', 'Birgə oyun və fəaliyyət zamanı əşyaları növbə ilə istifadə etmək və başqalarının ehtiyacını nəzərə almaq. Təkrarlanma: oyun və ünsiyyət zamanı.', 3),
    ('d5d00cfc-efdb-515b-b47a-088f9b5dc254'::uuid, 'social', 'Birlikdə oynayıram', 'Ailə üzvü və ya dostla qaydalı, yaradıcı və ya hərəkətli oyunda iştirak etmək. Təkrarlanma: həftədə 2–3 dəfə.', 5),
    ('eba76501-9838-5486-b667-ed5ea21c349a'::uuid, 'social', 'Yaradıram', 'Rəsm, əl işi, musiqi, konstruksiya və ya başqa yaradıcı fəaliyyətlə məşğul olmaq. Təkrarlanma: həftədə 2–3 dəfə.', 5),
    ('7b1b2a03-497a-59b0-b8ed-836e33431bd3'::uuid, 'social', 'Təbiəti müşahidə edirəm', 'Gəzinti zamanı bitkiləri, heyvanları, hava və ətraf mühitdəki dəyişiklikləri müşahidə etmək. Təkrarlanma: həftədə 1–2 dəfə.', 5),
    ('1eaa6a2e-c853-5365-a8c6-5f0d6037be6b'::uuid, 'social', 'Yeni oyun sınayıram', 'Yeni qaydalı oyun və ya təxəyyülə əsaslanan oyun öyrənmək və oynamaq. Təkrarlanma: həftədə 1–2 dəfə.', 5)
) AS v (id, cat_key, title, note, xp)
CROSS JOIN LATERAL (
    SELECT id FROM habit_categories
    WHERE key = v.cat_key AND NOT is_deleted
    ORDER BY id LIMIT 1
) AS c
WHERE NOT EXISTS (
    SELECT 1 FROM habit_tasks t
    WHERE t.category_id = c.id AND t.family_id IS NULL AND NOT t.is_deleted AND t.title = v.title
)
ON CONFLICT (id) DO NOTHING;
