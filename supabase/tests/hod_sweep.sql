-- ===========================================================================
-- Head-of-department probe: who inherits a head, who a head would claim, and
-- who may ask, asserted.
-- ---------------------------------------------------------------------------
-- Run by scripts/rls-probe.sh after every core migration is applied. Works
-- inside a transaction it rolls back, so it leaves nothing behind for the
-- RLS probe that follows. Fails on the first rule the database does not hold.
-- ===========================================================================
\set ON_ERROR_STOP on
set client_min_messages = warning;

begin;

-- Probe Org > Probe Sub (no head of its own) and Probe Sub Headed (its own head).
insert into public.departments (id, name) values
  ('00000000-0000-0000-0000-0000000000e1', 'Probe Org');
insert into public.departments (id, name, parent_id) values
  ('00000000-0000-0000-0000-0000000000e2', 'Probe Sub',        '00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-0000000000e3', 'Probe Sub Headed', '00000000-0000-0000-0000-0000000000e1');

-- head, a plain member, a pinned member, a headless sub-team's member, the
-- head's own manager, a member of the headed sub-team, and someone who left.
insert into public.employees (id, name, email, employee_type, joining_date, is_alumni, status, department_id, manager_id, manager_source) values
  ('00000000-0000-0000-0000-00000000ea01', 'Probe Head',      'probe.head@example.com',      'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea05', 'explicit'),
  ('00000000-0000-0000-0000-00000000ea02', 'Probe Plain',     'probe.plain@example.com',     'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e1', null, 'explicit'),
  ('00000000-0000-0000-0000-00000000ea03', 'Probe Pinned',    'probe.pinned@example.com',    'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea05', 'explicit'),
  ('00000000-0000-0000-0000-00000000ea04', 'Probe SubKid',    'probe.subkid@example.com',    'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e2', null, 'explicit'),
  ('00000000-0000-0000-0000-00000000ea05', 'Probe Boss',      'probe.boss@example.com',      'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e1', null, 'explicit'),
  ('00000000-0000-0000-0000-00000000ea06', 'Probe HeadedKid', 'probe.headedkid@example.com', 'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e3', null, 'explicit'),
  ('00000000-0000-0000-0000-00000000ea07', 'Probe Leaver',    'probe.leaver@example.com',    'fte', '2026-01-01', false, 'exited', '00000000-0000-0000-0000-0000000000e1', null, 'explicit');

update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea01'
 where id = '00000000-0000-0000-0000-0000000000e1';
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea04'
 where id = '00000000-0000-0000-0000-0000000000e3';

-- A record written without saying who chose the manager counts as deliberate.
do $$
declare
  got text;
begin
  insert into public.employees (id, name, email, employee_type, joining_date, is_alumni, status)
  values ('00000000-0000-0000-0000-00000000ea08', 'Probe Unsaid', 'probe.unsaid@example.com', 'fte', '2026-01-01', false, 'active')
  returning manager_source into got;
  if got is distinct from 'explicit' then
    raise exception 'hod probe: manager_source defaulted to %, not explicit', got;
  end if;
end $$;

do $$
declare
  refused boolean := false;
begin
  begin
    update public.employees set manager_source = 'guesswork' where id = '00000000-0000-0000-0000-00000000ea02';
  exception when check_violation then
    refused := true;
  end;
  if not refused then
    raise exception 'hod probe: an unknown manager_source was allowed';
  end if;
end $$;

-- department_head_for: own head wins; a headless child inherits; a headed child does not.
do $$
begin
  if public.department_head_for('00000000-0000-0000-0000-0000000000e1') is distinct from '00000000-0000-0000-0000-00000000ea01'::uuid then
    raise exception 'hod probe: a department did not get its own head';
  end if;
end $$;

do $$
begin
  if public.department_head_for('00000000-0000-0000-0000-0000000000e2') is distinct from '00000000-0000-0000-0000-00000000ea01'::uuid then
    raise exception 'hod probe: a headless sub-team did not inherit its parent''s head';
  end if;
end $$;

do $$
begin
  if public.department_head_for('00000000-0000-0000-0000-0000000000e3') is distinct from '00000000-0000-0000-0000-00000000ea04'::uuid then
    raise exception 'hod probe: a headed sub-team did not keep its own head';
  end if;
end $$;

do $$
begin
  if public.department_head_for(null) is not null then
    raise exception 'hod probe: no department still had a head';
  end if;
end $$;

-- hod_claim_set(Probe Org, Probe Head). One rule per block.
create function pg_temp.claim_row(p_employee_id uuid) returns text
  language sql as $$
  select coalesce(
    (select c.claimed::text || ' ' || coalesce(c.skip_reason, '-')
       from public.hod_claim_set('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea01') c
      where c.employee_id = p_employee_id),
    'absent')
$$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea02');
begin
  if got <> 'true -' then
    raise exception 'hod probe: a member with no manager was not claimed (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea04');
begin
  if got <> 'true -' then
    raise exception 'hod probe: a headless sub-team''s member was not claimed (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea01');
begin
  if got <> 'false is_the_head' then
    raise exception 'hod probe: the head was not skipped as is_the_head (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea05');
begin
  if got <> 'false manages_the_head' then
    raise exception 'hod probe: the head''s manager was not skipped as manages_the_head (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea03');
begin
  if got <> 'false explicit' then
    raise exception 'hod probe: a deliberately set manager was not skipped as explicit (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea06');
begin
  if got <> 'absent' then
    raise exception 'hod probe: a headed sub-team''s member was returned (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea07');
begin
  if got <> 'absent' then
    raise exception 'hod probe: an exited employee was returned (got %)', got;
  end if;
end $$;

-- A manager the department head supplied earlier is claimable again.
do $$
declare
  got text;
begin
  update public.employees
     set manager_id = '00000000-0000-0000-0000-00000000ea05', manager_source = 'department_head'
   where id in ('00000000-0000-0000-0000-00000000ea02', '00000000-0000-0000-0000-00000000ea04');
  got := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea02') || ', '
      || pg_temp.claim_row('00000000-0000-0000-0000-00000000ea04');
  if got <> 'true -, true -' then
    raise exception 'hod probe: a manager set by a department head was not claimable (got %)', got;
  end if;
end $$;

-- A reporting loop already in the data must not hang the walk up from the head.
do $$
declare
  got text;
begin
  update public.employees set manager_id = '00000000-0000-0000-0000-00000000ea01'
   where id = '00000000-0000-0000-0000-00000000ea05';
  got := pg_temp.claim_row('00000000-0000-0000-0000-00000000ea05');
  if got <> 'false manages_the_head' then
    raise exception 'hod probe: a looped reporting line was misread (got %)', got;
  end if;
end $$;

-- Who may ask. Both functions run with the owner's rights, so they check the
-- caller themselves. Invented accounts; the organisation domain is what gives
-- an account a role at all.
insert into auth.users (id, email, raw_app_meta_data) values
  ('00000000-0000-0000-0000-00000000fa01', 'hod-probe-admin@navgurukul.org',     '{"role": "pnc_admin"}'),
  ('00000000-0000-0000-0000-00000000fa02', 'hod-probe-staff@navgurukul.org',     '{"role": "employee"}'),
  ('00000000-0000-0000-0000-00000000fa03', 'hod-probe-candidate@navgurukul.org', '{"role": "candidate"}'),
  ('00000000-0000-0000-0000-00000000fa04', 'hod-probe-outsider@example.com',     '{"role": "pnc_admin"}');

-- How many rows of the claim set, and whether a head, an account gets.
create function pg_temp.seen_by(p_sub text, p_client_id text default null) returns text
  language plpgsql as $$
declare
  rows_seen bigint;
  head_seen boolean;
begin
  perform set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'client_id', p_client_id))::text, true);
  set local role authenticated;
  select count(*) into rows_seen
    from public.hod_claim_set('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea01');
  head_seen := public.department_head_for('00000000-0000-0000-0000-0000000000e1') is not null;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return (rows_seen > 0)::text || ' ' || head_seen::text;
end $$;

do $$
declare
  got text := pg_temp.seen_by('00000000-0000-0000-0000-00000000fa01');
begin
  if got <> 'true true' then
    raise exception 'hod probe: PnC Admin could not read the claim set and head (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.seen_by('00000000-0000-0000-0000-00000000fa02');
begin
  if got <> 'false true' then
    raise exception 'hod probe: an employee should get the head and no claim set (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.seen_by('00000000-0000-0000-0000-00000000fa03');
begin
  if got <> 'false false' then
    raise exception 'hod probe: a candidate was answered (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.seen_by('00000000-0000-0000-0000-00000000fa04');
begin
  if got <> 'false false' then
    raise exception 'hod probe: an account outside the organisation was answered (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.seen_by('00000000-0000-0000-0000-00000000fa01', 'probe-client');
begin
  if got <> 'false true' then
    raise exception 'hod probe: a connector token read the claim set (got %)', got;
  end if;
end $$;

-- From inside a trigger the functions answer whoever made the write: a role
-- that may edit a record but not shape teams must not see its head as "none".
create temp table hod_probe_fired (head uuid, members bigint);
grant insert on hod_probe_fired to authenticated;
create function pg_temp.hod_probe_trigger() returns trigger
  language plpgsql as $$
begin
  insert into hod_probe_fired
  select public.department_head_for('00000000-0000-0000-0000-0000000000e1'),
         (select count(*) from public.hod_claim_set('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea01'));
  return new;
end $$;
create temp table hod_probe_poke (n int);
grant insert on hod_probe_poke to authenticated;
create trigger hod_probe_poke after insert on hod_probe_poke
  for each row execute function pg_temp.hod_probe_trigger();

do $$
declare
  got record;
begin
  perform set_config('request.jwt.claims',
    '{"sub": "00000000-0000-0000-0000-00000000fa03", "role": "authenticated"}', true);
  set local role authenticated;
  insert into hod_probe_poke values (1);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  select * into got from hod_probe_fired;
  if got.head is null or got.members = 0 then
    raise exception 'hod probe: the functions did not answer from inside a trigger';
  end if;
end $$;

-- The service key: no session, and not a superuser, so it needs its own grant.
do $$
declare
  rows_seen bigint;
  head_seen uuid;
begin
  perform set_config('request.jwt.claims', '', true);
  set local role service_role;
  select count(*) into rows_seen
    from public.hod_claim_set('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea01');
  head_seen := public.department_head_for('00000000-0000-0000-0000-0000000000e1');
  reset role;
  if rows_seen = 0 or head_seen is null then
    raise exception 'hod probe: the service role was not answered';
  end if;
end $$;

-- anon may not call either function at all.
do $$
begin
  if has_function_privilege('anon', 'public.department_head_for(uuid)', 'execute')
     or has_function_privilege('anon', 'public.hod_claim_set(uuid, uuid)', 'execute') then
    raise exception 'hod probe: anon may execute a head-of-department function';
  end if;
end $$;

-- ===========================================================================
-- The sweep: what apply_hod_sweep and its three triggers actually write.
-- ---------------------------------------------------------------------------
-- The rules above left the fixture mid-experiment (a deliberate reporting
-- loop among others), and building the fixture itself now fires the sweep.
-- Put the seven people back as they were declared, so each rule below starts
-- from the state its comment describes. Departments keep their heads:
-- Probe Org -> Probe Head, Probe Sub Headed -> Probe SubKid, Probe Sub none.
-- ===========================================================================
update public.employees set manager_id = '00000000-0000-0000-0000-00000000ea05', manager_source = 'explicit'
 where id in ('00000000-0000-0000-0000-00000000ea01', '00000000-0000-0000-0000-00000000ea03');
update public.employees set manager_id = null, manager_source = 'explicit'
 where id in ('00000000-0000-0000-0000-00000000ea02', '00000000-0000-0000-0000-00000000ea04',
              '00000000-0000-0000-0000-00000000ea05', '00000000-0000-0000-0000-00000000ea06',
              '00000000-0000-0000-0000-00000000ea07');
-- Counting audit rows is how several rules below detect a double write.
delete from public.employee_audit_log where action = 'employee.manager_set_by_department_head';

-- A person's reporting line, as one readable string.
create function pg_temp.line(p_employee_id uuid) returns text
  language sql as $$
  select coalesce(e.manager_id::text, 'none') || ' ' || e.manager_source
    from public.employees e where e.id = p_employee_id
$$;

-- How many times the sweep has moved this person.
create function pg_temp.sweep_logs(p_employee_id uuid) returns bigint
  language sql as $$
  select count(*) from public.employee_audit_log a
   where a.employee_id = p_employee_id
     and a.action = 'employee.manager_set_by_department_head'
$$;

-- The sweep writes manager_id and manager_source. If either were in
-- employees_hod_claim's `update of` list, its own write would fire it again.
do $$
declare
  watched text;
begin
  select coalesce(
           (select string_agg(a.attname, ',' order by a.attname)
              from pg_attribute a
             where a.attrelid = t.tgrelid
               and a.attnum = any (t.tgattr::int2[])),
           'every column')
    into watched
    from pg_trigger t
   where t.tgrelid = 'public.employees'::regclass
     and t.tgname = 'employees_hod_claim';
  if watched is distinct from 'department_id' then
    raise exception 'hod probe: employees_hod_claim watches % — a sweep write would re-fire it', watched;
  end if;
end $$;

-- Sweep one: Probe Org gets its head.
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea01'
 where id = '00000000-0000-0000-0000-0000000000e1';

-- The matrix case: a reporting line somebody set stands through an HOD change.
do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea03');
begin
  if got <> '00000000-0000-0000-0000-00000000ea05 explicit' then
    raise exception 'hod probe: the sweep overwrote a deliberately set manager (got %)', got;
  end if;
end $$;

-- A member with no manager is claimed, and is marked as following the head.
do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea02');
begin
  if got <> '00000000-0000-0000-0000-00000000ea01 department_head' then
    raise exception 'hod probe: a member with no manager was not swept to the head (got %)', got;
  end if;
end $$;

-- The head keeps their own manager, and nobody is left managing themselves.
do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea01');
  loops bigint;
begin
  if got <> '00000000-0000-0000-0000-00000000ea05 explicit' then
    raise exception 'hod probe: the sweep changed the head''s own manager (got %)', got;
  end if;
  select count(*) into loops from public.employees where manager_id = id;
  if loops <> 0 then
    raise exception 'hod probe: % employees manage themselves after the sweep', loops;
  end if;
end $$;

-- Probe Boss manages the head, so the sweep must not point them at the head.
do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea05');
begin
  if got <> 'none explicit' then
    raise exception 'hod probe: the head''s own manager was claimed (got %)', got;
  end if;
end $$;

-- Probe Sub has no head of its own, so Probe Org's head claims its people.
do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea04');
begin
  if got <> '00000000-0000-0000-0000-00000000ea01 department_head' then
    raise exception 'hod probe: a headless sub-team''s member was not swept to the parent''s head (got %)', got;
  end if;
end $$;

-- Probe Sub Headed has its own head, so that sweep left its people alone.
do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea06');
begin
  if got <> 'none explicit' then
    raise exception 'hod probe: a headed sub-team''s member was taken by the parent''s head (got %)', got;
  end if;
end $$;

-- One audit row per person moved, and none for anyone who was not. More than
-- one for a moved person would mean the sweep's write fired a trigger again.
do $$
declare
  got text;
begin
  got := pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea02') || ' '
      || pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea04') || ' '
      || pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea01') || ' '
      || pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea03') || ' '
      || pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea05');
  if got <> '1 1 0 0 0' then
    raise exception 'hod probe: the sweep audited moved/unmoved people as % (want 1 1 0 0 0)', got;
  end if;
end $$;

-- What that audit row says: the system moved them, and it names the
-- department, the new manager, and the line it replaced.
do $$
declare
  a public.employee_audit_log%rowtype;
begin
  select * into a from public.employee_audit_log
   where employee_id = '00000000-0000-0000-0000-00000000ea02'
     and action = 'employee.manager_set_by_department_head';
  if a.actor_type <> 'system' or a.module <> 'employee'
     or a.entity_type <> 'employee' or a.entity_id <> '00000000-0000-0000-0000-00000000ea02' then
    raise exception 'hod probe: the sweep''s audit row was filed as % / % / % %',
      a.actor_type, a.module, a.entity_type, a.entity_id;
  end if;
  if a.description not like '%Probe Head%' or a.description not like '%Probe Org%' then
    raise exception 'hod probe: the sweep''s audit row names neither the head nor the department: %', a.description;
  end if;
  if a.changes -> 'manager_id' ->> 'from' is not null
     or a.changes -> 'manager_id' ->> 'to' <> '00000000-0000-0000-0000-00000000ea01' then
    raise exception 'hod probe: the sweep''s audit row recorded the change as %', a.changes;
  end if;
end $$;

-- Sweep two: Probe Sub Headed gets its own head, who sits in another team.
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea04'
 where id = '00000000-0000-0000-0000-0000000000e3';

do $$
declare
  got text := pg_temp.line('00000000-0000-0000-0000-00000000ea06');
begin
  if got <> '00000000-0000-0000-0000-00000000ea04 department_head' then
    raise exception 'hod probe: a sub-team''s own head did not claim its member (got %)', got;
  end if;
end $$;

-- Heading a team you are not a member of is allowed, and does not move you
-- into it, nor change the line the team above gave you.
do $$
declare
  got text;
begin
  select coalesce(e.department_id::text, 'none') || ' ' || pg_temp.line(e.id)
    into got
    from public.employees e where e.id = '00000000-0000-0000-0000-00000000ea04';
  if got <> '00000000-0000-0000-0000-0000000000e2 00000000-0000-0000-0000-00000000ea01 department_head' then
    raise exception 'hod probe: the head of another team was moved into it (got %)', got;
  end if;
  if public.department_head_for('00000000-0000-0000-0000-0000000000e3')
       is distinct from '00000000-0000-0000-0000-00000000ea04'::uuid then
    raise exception 'hod probe: a head who sits in another team stopped heading this one';
  end if;
end $$;

-- Saving the same head again moves nobody, and audits nobody twice.
do $$
declare
  again integer;
  logged bigint;
begin
  again := public.apply_hod_sweep('00000000-0000-0000-0000-0000000000e3');
  update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea04'
   where id = '00000000-0000-0000-0000-0000000000e3';
  logged := pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea06');
  if again <> 0 or logged <> 1 then
    raise exception 'hod probe: re-saving the same head moved % people and left % audit rows', again, logged;
  end if;
  if public.apply_hod_sweep('00000000-0000-0000-0000-0000000000e1') <> 0 then
    raise exception 'hod probe: re-sweeping an unchanged department moved somebody';
  end if;
end $$;

-- Clearing a sub-team's own head moves its people up to the head above them,
-- not to nobody.
do $$
declare
  got text;
begin
  update public.departments set head_of_department_id = null
   where id = '00000000-0000-0000-0000-0000000000e3';
  got := pg_temp.line('00000000-0000-0000-0000-00000000ea06');
  if got <> '00000000-0000-0000-0000-00000000ea01 department_head' then
    raise exception 'hod probe: clearing a sub-team''s head did not move its member up (got %)', got;
  end if;
end $$;

-- Clearing the top department's head leaves nobody above, so the people it
-- claimed have no manager — and are still marked as following the head.
do $$
declare
  claimed_line text;
  skipped_line text;
  pinned_line text;
begin
  update public.departments set head_of_department_id = null
   where id = '00000000-0000-0000-0000-0000000000e1';
  claimed_line := pg_temp.line('00000000-0000-0000-0000-00000000ea02');
  skipped_line := pg_temp.line('00000000-0000-0000-0000-00000000ea05');
  pinned_line  := pg_temp.line('00000000-0000-0000-0000-00000000ea03');
  if claimed_line <> 'none department_head' then
    raise exception 'hod probe: clearing the top head left a claimed member at % (want none department_head)', claimed_line;
  end if;
  if skipped_line <> 'none explicit' then
    raise exception 'hod probe: clearing the top head rewrote an unclaimed member to % ', skipped_line;
  end if;
  if pinned_line <> '00000000-0000-0000-0000-00000000ea05 explicit' then
    raise exception 'hod probe: clearing the top head disturbed a deliberate line (got %)', pinned_line;
  end if;
end $$;

-- A new active employee in a headed department starts under that head.
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea01'
 where id = '00000000-0000-0000-0000-0000000000e1';

do $$
declare
  got text;
  logged bigint;
begin
  insert into public.employees (id, name, email, employee_type, joining_date, is_alumni, status, department_id)
  values ('00000000-0000-0000-0000-00000000ea09', 'Probe Newcomer', 'probe.newcomer@example.com',
          'fte', '2026-01-01', false, 'active', '00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.line('00000000-0000-0000-0000-00000000ea09');
  logged := pg_temp.sweep_logs('00000000-0000-0000-0000-00000000ea09');
  if got <> '00000000-0000-0000-0000-00000000ea01 department_head' or logged <> 1 then
    raise exception 'hod probe: a new employee got % with % audit rows', got, logged;
  end if;
end $$;

-- Moving to a team with a head of its own re-points them at that head.
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea04'
 where id = '00000000-0000-0000-0000-0000000000e3';

do $$
declare
  got text;
begin
  update public.employees set department_id = '00000000-0000-0000-0000-0000000000e3'
   where id = '00000000-0000-0000-0000-00000000ea09';
  got := pg_temp.line('00000000-0000-0000-0000-00000000ea09');
  if got <> '00000000-0000-0000-0000-00000000ea04 department_head' then
    raise exception 'hod probe: moving to a headed sub-team did not re-point the line (got %)', got;
  end if;
end $$;

-- Out of every team: the head that set the line no longer applies.
do $$
declare
  got text;
begin
  update public.employees set department_id = null
   where id = '00000000-0000-0000-0000-00000000ea09';
  got := pg_temp.line('00000000-0000-0000-0000-00000000ea09');
  if got <> 'none department_head' then
    raise exception 'hod probe: leaving every team left a manager behind (got %)', got;
  end if;
end $$;

-- A head who exits stops heading their department, and it is swept again.
do $$
declare
  still_head uuid;
  got text;
begin
  update public.employees set status = 'exited'
   where id = '00000000-0000-0000-0000-00000000ea04';
  select head_of_department_id into still_head
    from public.departments where id = '00000000-0000-0000-0000-0000000000e3';
  got := pg_temp.line('00000000-0000-0000-0000-00000000ea06');
  if still_head is not null then
    raise exception 'hod probe: a department kept a head who had left';
  end if;
  if got <> '00000000-0000-0000-0000-00000000ea01 department_head' then
    raise exception 'hod probe: a head leaving did not re-sweep their department (got %)', got;
  end if;
end $$;

-- A department with nobody in it sweeps cleanly.
do $$
declare
  moved integer;
begin
  insert into public.departments (id, name, parent_id)
  values ('00000000-0000-0000-0000-0000000000e4', 'Probe Empty', '00000000-0000-0000-0000-0000000000e1');
  moved := public.apply_hod_sweep('00000000-0000-0000-0000-0000000000e4');
  if moved <> 0 then
    raise exception 'hod probe: an empty department moved % people', moved;
  end if;
end $$;

-- Who may run the sweep. It writes manager_id, which RLS reads through
-- manages(), so a signed-in account that may not shape teams must be refused.
create function pg_temp.sweep_as(p_sub text, p_client_id text default null) returns text
  language plpgsql as $$
declare
  got integer;
begin
  perform set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'client_id', p_client_id))::text, true);
  set local role authenticated;
  begin
    got := public.apply_hod_sweep('00000000-0000-0000-0000-0000000000e1');
  exception when insufficient_privilege then
    got := -1;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return got::text;
end $$;

do $$
declare
  got text := pg_temp.sweep_as('00000000-0000-0000-0000-00000000fa01');
begin
  if got <> '0' then
    raise exception 'hod probe: PnC Admin could not run the sweep (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.sweep_as('00000000-0000-0000-0000-00000000fa02');
begin
  if got <> '-1' then
    raise exception 'hod probe: an employee was allowed to re-point a department (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.sweep_as('00000000-0000-0000-0000-00000000fa03');
begin
  if got <> '-1' then
    raise exception 'hod probe: a candidate was allowed to re-point a department (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.sweep_as('00000000-0000-0000-0000-00000000fa04');
begin
  if got <> '-1' then
    raise exception 'hod probe: an account outside the organisation ran the sweep (got %)', got;
  end if;
end $$;

do $$
declare
  got text := pg_temp.sweep_as('00000000-0000-0000-0000-00000000fa01', 'probe-client');
begin
  if got <> '-1' then
    raise exception 'hod probe: a connector token ran the sweep (got %)', got;
  end if;
end $$;

do $$
begin
  if has_function_privilege('anon', 'public.apply_hod_sweep(uuid)', 'execute') then
    raise exception 'hod probe: anon may run the head-of-department sweep';
  end if;
end $$;

rollback;
