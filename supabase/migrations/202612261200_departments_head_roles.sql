-- ============================================================================
-- Naming a team's head is not lookup data: only Super Admin and PnC Admin
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   Refuses any write that sets or changes
--   `public.departments.head_of_department_id` unless the caller is Super
--   Admin or PnC Admin.
--
--   `departments` carries the "data management writes" policy from
--   202610241000_lockdown_rls.sql, which also admits Platform Admin. That is
--   right for a lookup list — a department's name, description and archived
--   flag — and wrong for its head. A head is the default manager of everyone
--   in the team and of every headless team under it
--   (202612261100_hod_sweep.sql), and `manager_id` is what `public.manages()`
--   reads, which is what RLS uses to decide who may open whose confirmation,
--   appraisal and peer feedback. Whoever may name a head may therefore
--   redirect who reads sensitive performance data — which is exactly what
--   Platform Admin is never to be able to do
--   (src/lib/rbac/createUserWithRole.ts). Narrowing the whole policy would
--   take the lookup list away from the role that maintains it, so the column
--   is narrowed instead, here, by a trigger, as
--   202612251000_team_structure_writes.sql narrows `parent_id`.
--
--   This is the database's half of the rule the app applies as the
--   `teamStructure` feature (src/lib/role-constants.ts). The handler check is
--   not enough on its own: the anon key is in every browser bundle, so a
--   signed-in Platform Admin can `PATCH /rest/v1/departments` through
--   PostgREST and never touch the route that refuses them — naming a head
--   with no preview of who it moves and no audit of who asked for it.
--
--   A caller with no session role at all — the service-role client, a
--   migration, a seed — is not refused. Those paths already bypass RLS, so
--   refusing them here would add no safety and would break the seeds; the app
--   guards them with `guard()` before it reaches for the service-role client.
--
--   Nor is a write the database makes itself. `employees_hod_vacate`
--   (202612261100) clears a head who has left or moved team, and the roles
--   that may write `employees` are not the roles that may shape teams — Fin
--   Admin closing an exit case is the ordinary case, and refusing it would
--   leave the department headed by somebody who is gone. That trigger runs as
--   the owner, so the exemption is "the caller is not a session role", which
--   an attacker cannot borrow: a trigger function they create runs as them,
--   never as the owner.
--
-- RLS: no new table and no policy change. The new function is not
-- `security definer`; `current_app_role()`, which it reaches through
-- `has_role()`, already is. It sets `search_path`.
--
-- Safe to re-run: the function is replaced in place and the trigger is
-- dropped before it is created.
--
-- Check after applying:
--   -- the trigger is attached, and fires only for the head (expect one row)
--   select tgname, pg_get_triggerdef(oid) from pg_trigger
--    where tgrelid = 'public.departments'::regclass and tgname = 'departments_head_roles';
--   -- as a signed-in Platform Admin this must raise, and as PnC Admin it must not:
--   --   update public.departments set head_of_department_id = null
--   --    where head_of_department_id is not null;
--   -- and no department is left headed by somebody who has gone (expect zero rows)
--   select d.name from public.departments d join public.employees e
--     on e.id = d.head_of_department_id where e.status <> 'active';
-- ============================================================================

begin;

create or replace function public.departments_head_roles() returns trigger
  language plpgsql
  set search_path = public
  as $$
declare
  head_changed boolean;
begin
  if tg_op = 'INSERT' then
    head_changed := new.head_of_department_id is not null;
  else
    head_changed := new.head_of_department_id is distinct from old.head_of_department_id;
  end if;

  if not head_changed then
    return new;
  end if;

  -- No session role: the service-role client, a migration or a seed. Or a
  -- write the database makes itself, as the owner — `employees_hod_vacate`
  -- taking a headship away from somebody who has left. See the note at the
  -- top for both.
  if public.current_app_role() is null
     or current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if not public.has_role('super_admin', 'pnc_admin') then
    raise exception 'Only Super Admin and PnC Admin can set a department''s head.'
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end
$$;

drop trigger if exists departments_head_roles on public.departments;
create trigger departments_head_roles
  before insert or update of head_of_department_id on public.departments
  for each row execute function public.departments_head_roles();

commit;
