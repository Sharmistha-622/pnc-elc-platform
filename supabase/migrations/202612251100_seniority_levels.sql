-- ============================================================================
-- Seniority levels: how senior someone is, as an ordered list P&C maintains
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   1. `public.seniority_levels`: the list itself. A name, and a `rank` that
--      orders it, 1 being the most senior. Both unique, so two levels can
--      never share a name or a position. Archived rather than deleted, like
--      every other lookup list here.
--   2. `public.employees.seniority_level_id`: the one level a person holds,
--      or none. `on delete set null`, so removing a level never removes a
--      person.
--   3. `public.directory` gains the level's id, name and rank, so every staff
--      session can read how senior a colleague is, the way it already reads
--      their team and designation. New columns go last: `create or replace
--      view` may only append.
--
-- WHAT THIS IS NOT
--   This is an ORG SENIORITY LEVEL, for decision rights and for reading the
--   shape of the organisation. It is NOT a pay band, a grade or anything a
--   salary is computed from. Nothing salary-linked belongs in core: it lives
--   in the vault (docs/vault-inventory.md). If the levels ever come to stand
--   for pay, they move, and this migration is the wrong place for them.
--
-- RLS: enabled on the new table in this migration. Staff read the list,
-- because every chart and every picker shows it; Super Admin and PnC Admin
-- write it. That is narrower than the `masterData` the other lookup lists
-- carry, and deliberately so: departments, campuses and employment types are
-- reference data the platform team maintains, while how senior someone is
-- counted is the people side of the house. The app calls the same line
-- `seniorityLevels` (src/lib/role-constants.ts).
-- `has_role()` and `is_staff()`, never `using (true)` and never `to public`.
--
-- No seed. Ashwini (P&C) decides what the levels are called and how many
-- there are. `supabase/seed/seed_seniority_levels.sql` has made-up ones for a
-- DEV project only.
--
-- Safe to re-run: the table, the column, the constraints and the index are
-- created only when missing, the policies are dropped before they are
-- created, and the view is replaced in place.
--
-- Check after applying:
--   -- the list is readable by staff and writable by two roles (expect 2 rows)
--   select policyname, cmd, qual from pg_policies
--    where schemaname = 'public' and tablename = 'seniority_levels';
--   -- RLS is on (expect t)
--   select relrowsecurity from pg_class where oid = 'public.seniority_levels'::regclass;
--   -- anon holds nothing, and authenticated cannot delete (expect no anon row,
--   -- and no DELETE for authenticated)
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'seniority_levels';
--   -- the directory carries the level (expect three rows)
--   select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'directory'
--      and column_name in ('seniority_level_id', 'seniority_level', 'seniority_rank');
--   -- no employee points at a level that is gone (expect zero rows)
--   select e.id from public.employees e
--    where e.seniority_level_id is not null
--      and not exists (select 1 from public.seniority_levels s where s.id = e.seniority_level_id);
-- ============================================================================

begin;

-------------------------------------------------------------------------
-- 1. The list
-------------------------------------------------------------------------
create table if not exists public.seniority_levels (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  rank integer not null,
  description text,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'seniority_levels_name_key') then
    alter table public.seniority_levels add constraint seniority_levels_name_key unique (name);
  end if;
  -- Deferrable so that reordering the list in one statement works: a
  -- non-deferrable unique index is checked row by row, which refuses a swap
  -- of two ranks halfway through. Initially immediate, so an ordinary
  -- duplicate is still refused at the end of the statement that made it.
  if not exists (select 1 from pg_constraint where conname = 'seniority_levels_rank_key') then
    alter table public.seniority_levels
      add constraint seniority_levels_rank_key unique (rank) deferrable initially immediate;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seniority_levels_rank_positive') then
    alter table public.seniority_levels
      add constraint seniority_levels_rank_positive check (rank >= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'seniority_levels_name_not_blank') then
    alter table public.seniority_levels
      add constraint seniority_levels_name_not_blank check (nullif(btrim(name), '') is not null);
  end if;
end $$;

alter table public.seniority_levels enable row level security;

drop policy if exists "staff read" on public.seniority_levels;
create policy "staff read" on public.seniority_levels for select to authenticated
  using (public.is_staff());

drop policy if exists "people roles write" on public.seniority_levels;
create policy "people roles write" on public.seniority_levels for all to authenticated
  using (public.has_role('super_admin', 'pnc_admin'))
  with check (public.has_role('super_admin', 'pnc_admin'));

-- Supabase grants every new table in `public` to the API roles. anon is
-- taken off it (202610241000_lockdown_rls.sql does the same for everything
-- else), and `authenticated` is left with no way to delete a level: a delete
-- would silently clear the level off everyone holding it, through
-- `on delete set null`. Archiving is an update, which is what the screen does.
revoke all on public.seniority_levels from anon;
revoke delete, truncate on public.seniority_levels from authenticated;
grant select, insert, update on public.seniority_levels to authenticated;

-------------------------------------------------------------------------
-- 2. The level on a person
-------------------------------------------------------------------------
alter table public.employees add column if not exists seniority_level_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'employees_seniority_level_id_fkey') then
    alter table public.employees
      add constraint employees_seniority_level_id_fkey
      foreign key (seniority_level_id) references public.seniority_levels(id) on delete set null;
  end if;
end $$;

create index if not exists idx_employees_seniority_level on public.employees(seniority_level_id);

-------------------------------------------------------------------------
-- 3. The directory carries it
-------------------------------------------------------------------------
-- The view runs with the owner's rights and filters itself with `is_staff()`,
-- so the join reads the list whatever the caller's own policies say. Nothing
-- about who sees which row changes here: the three new columns follow the
-- same rule as the team and the designation already on every row.
create or replace view public.directory as
  select e.id, e.name, e.team, e.team_id, e.employee_type_id, e.status, e.manager_id,
         case
           when e.id = public.current_employee_id()
             or e.id = public.current_manager_id()
             or public.manages(e.id)
           then e.email
         end as email,
         e.department_id,
         e.designation,
         e.seniority_level_id,
         sl.name as seniority_level,
         sl.rank as seniority_rank
    from public.employees e
    left join public.seniority_levels sl on sl.id = e.seniority_level_id
   where public.is_staff();
revoke all on public.directory from anon;
grant select on public.directory to authenticated;

commit;
