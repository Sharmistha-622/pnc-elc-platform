-- ============================================================================
-- Restrict direct updates to `employees.manager_id` to Super Admin and PnC Admin
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   Enforces that only Super Admin and PnC Admin may update
--   `public.employees.manager_id` directly from `anon` or `authenticated`
--   database sessions.
--
--   The existing `employees` UPDATE RLS policy ("pnc and exits update" in
--   202610241000_lockdown_rls.sql) remains intact so PnC Ops and Fin Admin
--   continue updating ordinary directory and exit columns. This BEFORE UPDATE
--   trigger narrows only changes to `manager_id` (`NEW.manager_id IS DISTINCT
--   FROM OLD.manager_id`), raising SQLSTATE 42501 for other session roles.
--
--   Internal and service database contexts (`current_user NOT IN ('anon',
--   'authenticated')`), including service-role flows, migrations, seeds, and
--   database triggers, are exempt.
--
-- RLS: no new table and no policy change. The trigger function runs with
-- invoker rights (`security invoker`, default) and sets `search_path = public`.
--
-- Safe to re-run: the function is replaced in place and the trigger is
-- dropped before it is created.
--
-- Check after applying:
--   -- 1. The trigger is attached to public.employees for updates of manager_id (expect one row)
--   select tgname, pg_get_triggerdef(oid) from pg_trigger
--    where tgrelid = 'public.employees'::regclass and tgname = 'employees_manager_id_roles';
--   -- 2. As an authenticated session, updating manager_id succeeds for super_admin and
--   --    pnc_admin and raises 42501 for other roles; ordinary column updates remain allowed
--   --    per the existing UPDATE policy.
-- ============================================================================

begin;

create or replace function public.employees_manager_id_roles() returns trigger
  language plpgsql
  set search_path = public
  as $$
begin
  if new.manager_id is not distinct from old.manager_id then
    return new;
  end if;

  -- Exempt internal and service database contexts (service_role, migrations,
  -- seeds, and security-definer helpers).
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if not public.has_role('super_admin', 'pnc_admin') then
    raise exception 'Only Super Admin and PnC Admin may update reporting lines'
      using errcode = '42501';
  end if;

  return new;
end
$$;

drop trigger if exists employees_manager_id_roles on public.employees;
create trigger employees_manager_id_roles
  before update of manager_id on public.employees
  for each row execute function public.employees_manager_id_roles();

commit;
