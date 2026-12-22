-- The one .NET-era catalog row the Go migrations build on: the habit
-- category "physical" with the id it has in the live database.
-- family/0003_habit_catalog renames it and adds the catalog tasks to it, so
-- a new database ends up with the same category id as the live one.
-- (The .NET seed's old "Su içmək" task is left out: 0003 retires it anyway.)
-- Skipped, like 0000, on a database the .NET backend created.

INSERT INTO public.habit_categories (id, key, title, icon, is_deleted)
VALUES ('ab07c76d-4d60-46fa-be0b-3deda661c4c0', 'physical', 'Fiziki Sağlamlıq', 'water', false)
ON CONFLICT (id) DO NOTHING;
