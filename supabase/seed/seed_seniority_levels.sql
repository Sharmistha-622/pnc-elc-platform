-- ============================================================================
-- Seed: made-up seniority levels, for a DEV project only
-- ----------------------------------------------------------------------------
-- NEVER run this on production. Ashwini (P&C) decides the real list, and it
-- is entered through Data Management → Seniority levels, not by a migration.
--
-- Needs migration 202612251100_seniority_levels.sql. Run it in the dev
-- project's SQL Editor to have something to pick from while testing.
--
--   1  Leadership
--   2  Principal
--   3  Lead
--   4  Senior
--   5  Associate
--   6  Apprentice
--
-- These are invented placeholders, not NavGurukul's levels, and none of them
-- stands for a pay band.
--
-- Safe to re-run: levels are added only when missing, by name.
--
-- To put the seed people from seed_team_tree.sql on a level, run the block at
-- the end (commented out).
-- ============================================================================

begin;

insert into public.seniority_levels (name, rank, description) values
  ('Leadership', 1, 'Seed level: sets direction for the organisation'),
  ('Principal',  2, 'Seed level: sets direction for an area'),
  ('Lead',       3, 'Seed level: leads a team'),
  ('Senior',     4, 'Seed level: works independently and guides others'),
  ('Associate',  5, 'Seed level: works independently'),
  ('Apprentice', 6, 'Seed level: learning the work')
on conflict (name) do nothing;

commit;

-- ----------------------------------------------------------------------------
-- Optional: put the seed_team_tree.sql people on a level.
-- ----------------------------------------------------------------------------
-- update public.employees e set seniority_level_id = s.id
--   from public.seniority_levels s
--  where s.name = 'Lead' and lower(e.email) in ('varun.iyer@example.com', 'dev.malhotra@example.com');
-- update public.employees e set seniority_level_id = s.id
--   from public.seniority_levels s
--  where s.name = 'Senior' and lower(e.email) in ('aarti.menon@example.com', 'ritika.das@example.com');
-- update public.employees e set seniority_level_id = s.id
--   from public.seniority_levels s
--  where s.name = 'Associate' and lower(e.email) in ('ishita.bose@example.com', 'kabir.sethi@example.com');
-- update public.employees e set seniority_level_id = s.id
--   from public.seniority_levels s
--  where s.name = 'Apprentice' and lower(e.email) in ('neha.kulkarni@example.com', 'tanvi.joshi@example.com');
