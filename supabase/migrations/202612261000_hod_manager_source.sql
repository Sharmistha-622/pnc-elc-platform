-- ============================================================================
-- Head of department: who chose a reporting line, and who a head would claim
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   1. `employees.manager_source`: who decided a person's `manager_id`.
--      `department_head` means it follows the head of their department;
--      `explicit` means somebody set it, and it is never overwritten. Every
--      existing row becomes `explicit`, so no reporting line moves when this
--      is applied.
--   2. `public.department_head_for(department)`: the department's head, or
--      the nearest ancestor's when it has none of its own.
--   3. `public.hod_claim_set(department, head)`: the active employees that
--      head would be responsible for (the department and its headless
--      sub-teams), and whether each would be claimed or skipped, and why.
--
--   This file only reads. Nothing here changes a `manager_id`.
--
-- WHY
--   A head of department is to be the default manager of everyone in it,
--   without undoing a reporting line set deliberately. The rule is written
--   once, here, so that what a screen previews is what a write does.
--
-- RLS: no new table and no policy change. Both functions are
-- `security definer`, so they check the caller themselves:
--   - `department_head_for` answers staff, who can already read `departments`;
--   - `hod_claim_set` answers Super Admin and PnC Admin (`teamStructure` in
--     src/lib/role-constants.ts), and never an OAuth client token.
-- Both also answer inside a trigger, where the write that fired it has already
-- been allowed, and where there is no session (service role, SQL Editor).
-- Anyone else gets null or no rows. `anon` cannot execute either.
--
-- Safe to re-run: the column and constraint are added only when missing, and
-- the functions are replaced in place.
--
-- Check after applying:
--   -- every row is explicit until a head is applied (expect one row)
--   select manager_source, count(*) from public.employees group by 1;
--   -- a department's head, inherited or its own
--   select id, name, public.department_head_for(id) from public.departments;
--   -- what that head would claim, and what would be skipped
--   select * from public.hod_claim_set(
--     '<department id>', public.department_head_for('<department id>'));
-- ============================================================================

begin;

alter table public.employees add column if not exists manager_source text not null default 'explicit';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'employees_manager_source_check') then
    alter table public.employees
      add constraint employees_manager_source_check
      check (manager_source in ('department_head', 'explicit'));
  end if;
end $$;

comment on column public.employees.manager_source is
  'Who decided manager_id: department_head (follows the head) or explicit (set deliberately; never overwritten).';

-- The head of this department, or of the nearest ancestor that has one.
create or replace function public.department_head_for(p_department_id uuid) returns uuid
  language sql stable security definer
  set search_path = public
  as $$
  -- The tree is at most four levels; the bound only stops a walk through
  -- data that is already cyclic.
  with recursive up(head_id, parent_id, depth) as (
    select d.head_of_department_id, d.parent_id, 1
      from public.departments d where d.id = p_department_id
    union all
    select d.head_of_department_id, d.parent_id, up.depth + 1
      from public.departments d join up on d.id = up.parent_id
     where up.depth < 64
  )
  select up.head_id from up
   where up.head_id is not null
     and (auth.uid() is null or pg_trigger_depth() > 0 or public.is_staff())
   order by up.depth
   limit 1
$$;

-- Everyone `p_new_head` would head if this department had that head, and
-- what would happen to each.
create or replace function public.hod_claim_set(p_department_id uuid, p_new_head uuid)
  returns table (
    employee_id uuid,
    employee_name text,
    current_manager_id uuid,
    claimed boolean,
    skip_reason text
  )
  language sql stable security definer
  set search_path = public
  as $$
  with recursive
  -- This department, and each sub-team down to the first with a head of its own.
  covered(id, depth) as (
    select d.id, 1 from public.departments d where d.id = p_department_id
    union all
    select d.id, covered.depth + 1
      from public.departments d join covered on d.parent_id = covered.id
     where d.head_of_department_id is null and covered.depth < 64
  ),
  -- Everyone above the new head. Claiming one of them would close a loop.
  above(id, depth) as (
    select e.manager_id, 1 from public.employees e where e.id = p_new_head
    union all
    select e.manager_id, above.depth + 1
      from public.employees e join above on e.id = above.id
     where above.depth < 64
  ),
  members as (
    select e.id, e.name, e.manager_id, e.manager_source,
           case
             when e.id = p_new_head then 'is_the_head'
             when exists (select 1 from above where above.id = e.id) then 'manages_the_head'
             when e.manager_source <> 'department_head' and e.manager_id is not null then 'explicit'
           end as reason
      from public.employees e
     where e.status = 'active'
       and e.department_id in (select covered.id from covered)
  )
  select m.id, m.name, m.manager_id, m.reason is null, m.reason
    from members m
   where auth.uid() is null
      or pg_trigger_depth() > 0
      or (public.has_role('super_admin', 'pnc_admin') and not public.is_oauth_client_token())
   order by m.name, m.id
$$;

revoke all on function public.department_head_for(uuid) from public, anon;
grant execute on function public.department_head_for(uuid) to authenticated, service_role;
revoke all on function public.hod_claim_set(uuid, uuid) from public, anon;
grant execute on function public.hod_claim_set(uuid, uuid) to authenticated, service_role;

commit;
