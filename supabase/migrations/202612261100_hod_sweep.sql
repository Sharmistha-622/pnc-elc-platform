-- ============================================================================
-- Head of department: the sweep, and the triggers that keep it standing
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   1. `public.apply_hod_sweep(department)`: writes the reporting lines that
--      `public.hod_claim_set` (202612261000) says a head would claim. Each
--      claimed person gets `manager_id` = the head of their *own* team (which
--      is the same head, reached by inheritance, for a headless sub-team) and
--      `manager_source = 'department_head'`. A line somebody set deliberately
--      is never touched. Returns how many people moved, and writes one
--      `employee_audit_log` row for each of them.
--   2. Three triggers that keep that true as the data changes:
--      - `departments_hod_sweep`: a department's head was set or cleared, or
--        it was nested somewhere else, so a headless team inherits a
--        different head.
--      - `employees_hod_claim`:   someone joined, moved team, or came back.
--      - `employees_hod_vacate`:  a head left, or moved out of the team they
--                                 head, so that team has no head again.
--   3. A one-time clearing of any department whose recorded head had already
--      left before this ran. `employees_hod_vacate` only fires on a future
--      status change, so nothing else would ever clear them.
--
-- WHY
--   `manager_id` is what `public.manages()` reads, and `manages()` is what RLS
--   uses to decide who may open whose confirmation, appraisal and peer
--   feedback. So the rule for filling it is written once, in the database,
--   next to the read-only rule that previews it — what a screen shows and what
--   a save does cannot drift apart.
--
-- RLS: no new table and no policy change.
--   - `apply_hod_sweep` is `security definer` because it writes
--     `employee_audit_log`, which no session may insert into
--     (202611071090_server_written_logs.sql). It therefore checks the caller
--     itself: only Super Admin and PnC Admin (`teamStructure` in
--     src/lib/role-constants.ts), never an OAuth client token. It also answers
--     where there is no session (SQL Editor, this migration), and from inside
--     a trigger, where the write that fired it has already passed the
--     policies on `departments` or `employees`. EXECUTE is revoked from every
--     session role as well: nothing calls it directly, and that check stands
--     down inside a trigger, so a session that could execute it could attach
--     it to a table of its own and sweep any department as the owner.
--   - The three trigger functions are `security definer` for the same audit
--     write, and because the person who may edit an employee record is not
--     always the person who may edit `departments`. Their caller check is the
--     policy on the write that fires them — which only holds while nobody
--     else can attach them to a table of their own, so EXECUTE is revoked
--     from every session role on all three. The triggers created here keep
--     firing regardless: EXECUTE is checked when a trigger is created, not
--     when it fires.
--   - All four set `search_path`.
--
-- Safe to re-run: every function and trigger is replaced in place, the sweep
-- is idempotent (it only writes a line that is actually different), and the
-- one-time clearing matches nothing once it has run.
--
-- Check after applying:
--   -- nobody manages themselves (expect zero rows)
--   select id, name from public.employees where manager_id = id;
--   -- no department is headed by somebody who has left (expect zero rows)
--   select d.name from public.departments d join public.employees e
--     on e.id = d.head_of_department_id where e.status <> 'active';
--   -- what a head is responsible for, before and after
--   select manager_source, count(*) from public.employees group by 1;
--   -- re-applying the same head moves nobody (expect 0)
--   select public.apply_hod_sweep('<department id>');
-- ============================================================================

begin;

-------------------------------------------------------------------------
-- 1. The sweep
-------------------------------------------------------------------------
create or replace function public.apply_hod_sweep(p_department_id uuid) returns integer
  language plpgsql volatile security definer
  set search_path = public
  as $$
declare
  v_head uuid;
  v_department text;
  v_moved integer := 0;
begin
  -- This writes `manager_id`, which RLS trusts through `manages()`, so it
  -- answers only the roles that shape teams. See the RLS note at the top.
  if auth.uid() is not null
     and pg_trigger_depth() = 0
     and not (public.has_role('super_admin', 'pnc_admin') and not public.is_oauth_client_token()) then
    raise exception 'Only Super Admin and PnC Admin may apply a head of department.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_department_id is null then
    return 0;
  end if;

  select d.name into v_department from public.departments d where d.id = p_department_id;
  if not found then
    return 0;
  end if;

  v_head := public.department_head_for(p_department_id);

  with claimed as (
    select c.employee_id
      from public.hod_claim_set(p_department_id, v_head) c
     where c.claimed
  ),
  -- Each person's new manager is the head of their *own* team, so a headless
  -- sub-team and the team above it both resolve in this one pass.
  target as (
    select e.id, e.name, e.email,
           e.manager_id as from_manager_id,
           public.department_head_for(e.department_id) as to_manager_id
      from public.employees e
      join claimed on claimed.employee_id = e.id
  ),
  moved as (
    update public.employees e
       set manager_id = t.to_manager_id,
           manager_source = 'department_head',
           updated_at = now()
      from target t
     where e.id = t.id
       and e.manager_id is distinct from t.to_manager_id
    returning e.id, t.name, t.email, t.from_manager_id, t.to_manager_id
  )
  insert into public.employee_audit_log (
    employee_id, employee_email, employee_name, actor_type, module, action,
    description, entity_type, entity_id, changes
  )
  select m.id, m.email, m.name, 'system', 'employee',
         'employee.manager_set_by_department_head',
         case
           when m.to_manager_id is null
             then format('%s no longer has a manager: %s has no head of department.',
                         m.name, v_department)
           else format('%s now reports to %s, the head of %s.',
                       m.name, h.name, v_department)
         end,
         'employee', m.id::text,
         jsonb_build_object('manager_id',
           jsonb_build_object('from', m.from_manager_id, 'to', m.to_manager_id))
    from moved m
    left join public.employees h on h.id = m.to_manager_id;

  get diagnostics v_moved = row_count;
  return v_moved;
end
$$;

comment on function public.apply_hod_sweep(uuid) is
  'Writes the reporting lines a department head claims (hod_claim_set), audits each move, and returns how many people moved.';

-- Nobody but the owner may call it. Nothing in the app calls it directly —
-- it is reached only through the three triggers below — and its own role
-- check stands down inside a trigger, so a session that could execute it
-- could attach it to a table of its own and sweep any department as the
-- owner. `authenticated` and `service_role` are named because Supabase's
-- default privileges grant execute on every new function in `public` to all
-- three. The triggers below keep firing: EXECUTE is checked when a trigger is
-- created, not when it fires.
revoke all on function public.apply_hod_sweep(uuid) from public, anon, authenticated, service_role;

-------------------------------------------------------------------------
-- 2. A department's head was set or cleared, or the team moved
-------------------------------------------------------------------------
create or replace function public.departments_hod_sweep() returns trigger
  language plpgsql security definer
  set search_path = public
  as $$
begin
  -- Re-saving the same head sweeps again and moves nobody, by design: the
  -- sweep only writes a line that is actually different.
  perform public.apply_hod_sweep(new.id);
  return null;
end
$$;

-- Nobody may attach this to a table of their own. It runs as the owner and
-- writes `employees`, so a new trigger on a table the caller controls would
-- be an RLS bypass. `authenticated` and `service_role` are named too, because
-- Supabase's default privileges grant execute on every new function in
-- `public` to all three. Existing triggers keep firing: EXECUTE is checked
-- when a trigger is created, not when it fires.
revoke all on function public.departments_hod_sweep() from public, anon, authenticated, service_role;

-- `parent_id` as well as `head_of_department_id`: a headless team inherits
-- the head of the department above it, so nesting it somewhere else changes
-- who its people report to just as surely as naming a head does. On insert
-- too, for a team created with a head already on it. A column list is safe
-- here — unlike on `employees` — because the sweep writes `employees` and
-- never `departments`, so it cannot re-enter through its own write.
drop trigger if exists departments_hod_sweep on public.departments;
create trigger departments_hod_sweep
  after insert or update of head_of_department_id, parent_id on public.departments
  for each row execute function public.departments_hod_sweep();

-------------------------------------------------------------------------
-- 3. Someone joined, moved team, or came back
-------------------------------------------------------------------------
create or replace function public.employees_hod_claim() returns trigger
  language plpgsql security definer
  set search_path = public
  as $$
declare
  v_head uuid;
  v_head_name text;
  v_department text;
  v_claimed boolean;
begin
  -- Only a real change of team, or of whether they are here at all, is
  -- interesting: someone re-activated inside a headed team has not moved, and
  -- is claimed on that status change alone. This is also the recursion guard:
  -- the write at the end of this function, and `apply_hod_sweep`'s, set
  -- `manager_id` and `manager_source` and leave `department_id` and `status`
  -- alone, so they stop here. The trigger cannot carry an
  -- `update of department_id, status` column list instead, because a move is
  -- often written as `team` alone and `employees_sync_department`
  -- (202611111500_team_tree.sql) derives `department_id` from it in a BEFORE
  -- trigger — a column list reads the statement, not the row, and would miss
  -- every such move.
  if tg_op = 'UPDATE'
     and new.department_id is not distinct from old.department_id
     and new.status is not distinct from old.status then
    return null;
  end if;

  if new.status is distinct from 'active' then
    return null;
  end if;

  if new.department_id is null then
    -- In no team at all. A line a head set no longer applies; a deliberate
    -- one stands. `manager_source` stays as it is: nobody chose this.
    if new.manager_source is distinct from 'department_head' then
      return null;
    end if;
    v_head := null;
  else
    v_head := public.department_head_for(new.department_id);
    select c.claimed into v_claimed
      from public.hod_claim_set(new.department_id, v_head) c
     where c.employee_id = new.id;
    if not coalesce(v_claimed, false) then
      return null;
    end if;
    select d.name into v_department from public.departments d where d.id = new.department_id;
  end if;

  if new.manager_id is not distinct from v_head then
    return null;
  end if;

  -- This write leaves `department_id` alone, so the guard at the top of this
  -- function stops it firing again. The probe asserts that.
  update public.employees
     set manager_id = v_head,
         manager_source = 'department_head',
         updated_at = now()
   where id = new.id;

  select e.name into v_head_name from public.employees e where e.id = v_head;

  insert into public.employee_audit_log (
    employee_id, employee_email, employee_name, actor_type, module, action,
    description, entity_type, entity_id, changes
  )
  values (
    new.id, new.email, new.name, 'system', 'employee',
    'employee.manager_set_by_department_head',
    case
      when v_head is not null
        then format('%s now reports to %s, the head of %s.', new.name, v_head_name, v_department)
      when new.department_id is null
        then format('%s no longer has a manager: they are in no team.', new.name)
      else format('%s no longer has a manager: %s has no head of department.', new.name, v_department)
    end,
    'employee', new.id::text,
    jsonb_build_object('manager_id',
      jsonb_build_object('from', new.manager_id, 'to', v_head))
  );

  return null;
end
$$;

revoke all on function public.employees_hod_claim() from public, anon, authenticated, service_role;

drop trigger if exists employees_hod_claim on public.employees;
create trigger employees_hod_claim
  after insert or update on public.employees
  for each row execute function public.employees_hod_claim();

-------------------------------------------------------------------------
-- 4. A head left, or moved out of the team they head
-------------------------------------------------------------------------
create or replace function public.employees_hod_vacate() returns trigger
  language plpgsql security definer
  set search_path = public
  as $$
begin
  if new.status is distinct from 'active' then
    -- They have left: every team they head is headless again.
    update public.departments
       set head_of_department_id = null, updated_at = now()
     where head_of_department_id = new.id;
  elsif old.department_id is not null
    and new.department_id is distinct from old.department_id then
    -- They moved out of the team they headed. Heading a team you were never
    -- in is allowed and untouched; only leaving the one you were in clears it.
    update public.departments
       set head_of_department_id = null, updated_at = now()
     where head_of_department_id = new.id
       and id = old.department_id;
  end if;

  -- Each cleared department fires `departments_hod_sweep`, which re-points
  -- its people at whatever head is left above them.
  return null;
end
$$;

revoke all on function public.employees_hod_vacate() from public, anon, authenticated, service_role;

-- `when` rather than `update of status, department_id`: a move is often
-- written as `team` alone, and `employees_sync_department` derives
-- `department_id` from it before this runs. A column list would miss that;
-- the `when` clause reads the finished row. It also keeps this off every
-- unrelated update, including the sweep's own writes.
drop trigger if exists employees_hod_vacate on public.employees;
create trigger employees_hod_vacate
  after update on public.employees
  for each row
  when (new.status is distinct from old.status
        or new.department_id is distinct from old.department_id)
  execute function public.employees_hod_vacate();

-------------------------------------------------------------------------
-- 5. Heads who had already left
-------------------------------------------------------------------------
-- `employees_hod_vacate` only fires on a status change from here on, so a
-- department recorded as headed by somebody who left before this migration
-- would keep claiming people for a person who is gone. Clear those now; the
-- trigger above re-sweeps each one. Matches nothing on a second run.
update public.departments d
   set head_of_department_id = null, updated_at = now()
 where d.head_of_department_id is not null
   and exists (
     select 1 from public.employees e
      where e.id = d.head_of_department_id
        and e.status is distinct from 'active'
   );

commit;
