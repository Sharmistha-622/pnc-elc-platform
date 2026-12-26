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

rollback;
