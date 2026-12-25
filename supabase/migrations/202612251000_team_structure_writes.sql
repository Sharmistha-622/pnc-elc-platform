-- ============================================================================
-- Nesting a team is not lookup data: only Super Admin and PnC Admin may do it
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   Refuses any write that sets or changes `public.departments.parent_id`
--   unless the caller is Super Admin or PnC Admin.
--
--   `departments` carries the "data management writes" policy from
--   202610241000_lockdown_rls.sql, which also admits Platform Admin. That is
--   right for a lookup list — a department's name, description and archived
--   flag — and wrong for `parent_id`, which decides which part of the
--   organisation a team sits in. Narrowing the whole policy would take the
--   lookup list away from the role that maintains it, so the column is
--   narrowed instead, here, by a trigger.
--
--   This is the database's half of the same rule the app applies as the
--   `teamStructure` feature (src/lib/role-constants.ts), checked in
--   `POST`/`PATCH /api/departments` and in `updateUserAllocations`. It is here
--   because the anon key is in every browser bundle: a signed-in Platform
--   Admin could otherwise call PostgREST directly and nest teams without ever
--   touching the route that refuses them.
--
--   A caller with no session role at all — the service-role client, a
--   migration, a seed — is not refused. Those paths already bypass RLS
--   altogether, so refusing them here would add no safety and would break
--   `supabase/seed/seed_team_tree.sql`; the app guards them with `guard()`
--   before it ever reaches for the service-role client.
--
--   `departments_check_tree` (202611111500_team_tree.sql) still refuses a
--   cycle and a fifth level for everyone, this trigger included.
--
-- RLS: no new table and no policy change. The new function is not
-- `security definer`; `current_app_role()`, which it reaches through
-- `has_role()`, already is.
--
-- Safe to re-run: the function is replaced in place and the trigger is
-- dropped before it is created.
--
-- Check after applying:
--   -- the trigger is attached, and fires only for parent_id (expect one row)
--   select tgname, pg_get_triggerdef(oid) from pg_trigger
--    where tgrelid = 'public.departments'::regclass and tgname = 'departments_parent_roles';
--   -- as a signed-in Platform Admin this must raise, and as PnC Admin it must not:
--   --   update public.departments set parent_id = null where parent_id is not null;
-- ============================================================================

begin;

create or replace function public.departments_parent_roles() returns trigger
  language plpgsql
  set search_path = public
  as $$
declare
  parent_changed boolean;
begin
  if tg_op = 'INSERT' then
    parent_changed := new.parent_id is not null;
  else
    parent_changed := new.parent_id is distinct from old.parent_id;
  end if;

  -- No session role: the service-role client, a migration or a seed. Those
  -- already bypass RLS, and the app checks `teamStructure` before using them.
  if not parent_changed or public.current_app_role() is null then
    return new;
  end if;

  if not public.has_role('super_admin', 'pnc_admin') then
    raise exception 'Only Super Admin and PnC Admin can nest one team inside another.'
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end
$$;

drop trigger if exists departments_parent_roles on public.departments;
create trigger departments_parent_roles
  before insert or update of parent_id on public.departments
  for each row execute function public.departments_parent_roles();

commit;
