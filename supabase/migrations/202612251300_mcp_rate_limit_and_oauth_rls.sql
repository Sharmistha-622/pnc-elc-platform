-- ============================================================================
-- Org-directory MCP connector: rate limiting and OAuth client token scoping
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   1. `public.mcp_request_counts` + `public.consume_mcp_rate_limit()`:
--      Fixed-window call counters per active employee (60 calls/minute,
--      1,000 calls/day) for `/api/mcp` (#258). Serverless instances share no
--      memory, so the counter lives in Postgres. Direct writes to the table
--      are closed to sessions; `consume_mcp_rate_limit()` takes no limit
--      arguments and only increments the caller's own counter, pruning rows
--      older than two days on write.
--
--   2. `public.is_oauth_client_token()` + restrictive RLS policies:
--      Tokens minted by Supabase Auth's OAuth 2.1 server carry a `client_id`
--      claim in `auth.jwt()`, whereas ordinary first-party web sessions do
--      not. Restrictive policies (`as restrictive`) ensure a session carrying
--      `client_id` can read only `public.directory`, `public.departments`,
--      `public.seniority_levels` and its own `mcp_request_counts` rows — and
--      cannot write any table or read non-directory tables (`employees`,
--      `employee_profiles`, `documents`, `candidate_letters`, reviews,
--      offboarding, audit logs or privacy cases), whatever role the user
--      holds.
--
-- RLS: enabled on `mcp_request_counts` in this migration (`own counts` select
-- policy using `current_employee_id()`, never `using (true)` and never `to
-- public`). `anon` receives no grants on the table or functions.
--
-- Safe to re-run: table and constraints use `if not exists`, functions and
-- views use `create or replace`, and every policy is dropped before creation.
--
-- Check after applying:
--   -- 1. RLS is enabled on mcp_request_counts (expect t)
--   select relrowsecurity from pg_class where oid = 'public.mcp_request_counts'::regclass;
--   -- 2. anon holds nothing, and authenticated cannot write mcp_request_counts directly
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'mcp_request_counts';
--   -- 3. Every non-directory base table carries the restrictive OAuth policy
--   select count(*) from pg_policies
--    where schemaname = 'public' and policyname = 'no oauth client tokens'
--      and permissive = 'RESTRICTIVE';
-- ============================================================================

begin;

-------------------------------------------------------------------------
-- 1. OAuth client token detection
-------------------------------------------------------------------------
create or replace function public.is_oauth_client_token() returns boolean
  language sql stable
  as $$
  select coalesce(nullif(btrim(auth.jwt() ->> 'client_id'), '') is not null, false)
$$;

revoke all on function public.is_oauth_client_token() from anon, public;
grant execute on function public.is_oauth_client_token() to authenticated, service_role;

-------------------------------------------------------------------------
-- 2. Fixed-window rate limiting per active employee
-------------------------------------------------------------------------
create table if not exists public.mcp_request_counts (
  employee_id uuid not null references public.employees(id) on delete cascade,
  window_kind text not null,
  window_start timestamptz not null,
  request_count integer not null default 1,
  primary key (employee_id, window_kind, window_start)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mcp_request_counts_window_kind_check') then
    alter table public.mcp_request_counts
      add constraint mcp_request_counts_window_kind_check check (window_kind in ('minute', 'day'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'mcp_request_counts_count_positive') then
    alter table public.mcp_request_counts
      add constraint mcp_request_counts_count_positive check (request_count >= 1);
  end if;
end $$;

alter table public.mcp_request_counts enable row level security;

drop policy if exists "own counts" on public.mcp_request_counts;
create policy "own counts" on public.mcp_request_counts
  for select to authenticated
  using (employee_id = public.current_employee_id());

revoke all on public.mcp_request_counts from anon;
revoke insert, update, delete, truncate on public.mcp_request_counts from authenticated;
grant select on public.mcp_request_counts to authenticated;

create or replace function public.consume_mcp_rate_limit() returns jsonb
  language plpgsql
  security definer
  set search_path = public
  as $$
declare
  v_emp_id uuid;
  v_status text;
  v_now timestamptz := now();
  v_min_start timestamptz := date_trunc('minute', v_now);
  v_day_start timestamptz := date_trunc('day', v_now);
  v_min_count integer;
  v_day_count integer;
  v_retry_after integer;
begin
  if not public.is_staff() then
    raise exception 'Not permitted to use the org-directory connector.'
      using errcode = 'insufficient_privilege';
  end if;

  v_emp_id := public.current_employee_id();
  if v_emp_id is null then
    raise exception 'No active employee record matches this account.'
      using errcode = 'insufficient_privilege';
  end if;

  select e.status into v_status from public.employees e where e.id = v_emp_id;
  if v_status is distinct from 'active' then
    raise exception 'No active employee record matches this account.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Prune expired windows for this employee so the table never grows unbounded.
  delete from public.mcp_request_counts
   where employee_id = v_emp_id
     and window_start < v_now - interval '2 days';

  insert into public.mcp_request_counts (employee_id, window_kind, window_start, request_count)
    values (v_emp_id, 'minute', v_min_start, 1)
    on conflict (employee_id, window_kind, window_start)
    do update set request_count = public.mcp_request_counts.request_count + 1
    returning request_count into v_min_count;

  insert into public.mcp_request_counts (employee_id, window_kind, window_start, request_count)
    values (v_emp_id, 'day', v_day_start, 1)
    on conflict (employee_id, window_kind, window_start)
    do update set request_count = public.mcp_request_counts.request_count + 1
    returning request_count into v_day_count;

  if v_min_count > 60 then
    v_retry_after := greatest(1, ceil(extract(epoch from (v_min_start + interval '1 minute' - v_now)))::integer);
    return jsonb_build_object('allowed', false, 'window', 'minute', 'retry_after', v_retry_after);
  end if;

  if v_day_count > 1000 then
    v_retry_after := greatest(1, ceil(extract(epoch from (v_day_start + interval '1 day' - v_now)))::integer);
    return jsonb_build_object('allowed', false, 'window', 'day', 'retry_after', v_retry_after);
  end if;

  return jsonb_build_object('allowed', true, 'retry_after', 0);
end
$$;

revoke all on function public.consume_mcp_rate_limit() from anon, public;
grant execute on function public.consume_mcp_rate_limit() to authenticated, service_role;

-------------------------------------------------------------------------
-- 3. Restrictive RLS policies for OAuth client tokens
-------------------------------------------------------------------------
-- Every non-directory table refuses sessions carrying `client_id`. On the two
-- lookup tables the directory connector reads alongside `public.directory`
-- (`departments` and `seniority_levels`), reads remain open to staff while
-- writes are refused for OAuth client tokens.
do $$
declare
  t text;
begin
  for t in
    select tablename from pg_tables
     where schemaname = 'public'
       and tablename not in ('departments', 'seniority_levels', 'mcp_request_counts')
  loop
    execute format('drop policy if exists "no oauth client tokens" on public.%I', t);
    execute format(
      'create policy "no oauth client tokens" on public.%I as restrictive for all to authenticated using (not public.is_oauth_client_token()) with check (not public.is_oauth_client_token())',
      t
    );
  end loop;

  foreach t in array array['departments', 'seniority_levels'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists "no oauth client inserts" on public.%I', t);
      execute format(
        'create policy "no oauth client inserts" on public.%I as restrictive for insert to authenticated with check (not public.is_oauth_client_token())',
        t
      );
      execute format('drop policy if exists "no oauth client updates" on public.%I', t);
      execute format(
        'create policy "no oauth client updates" on public.%I as restrictive for update to authenticated using (not public.is_oauth_client_token()) with check (not public.is_oauth_client_token())',
        t
      );
      execute format('drop policy if exists "no oauth client deletes" on public.%I', t);
      execute format(
        'create policy "no oauth client deletes" on public.%I as restrictive for delete to authenticated using (not public.is_oauth_client_token())',
        t
      );
    end if;
  end loop;

  if to_regclass('storage.objects') is not null then
    drop policy if exists "no oauth client tokens" on storage.objects;
    create policy "no oauth client tokens" on storage.objects as restrictive
      for all to authenticated
      using (not public.is_oauth_client_token())
      with check (not public.is_oauth_client_token());
  end if;
end $$;

-- Owner-rights view over peer_feedback: refuse OAuth client tokens here too,
-- keeping the exact column list and order from 202611111200.
create or replace view public.peer_feedback_status as
  select f.id, f.confirmation_id, f.peer_employee_id, f.response_status, f.submitted_at, f.created_at,
         f.peer_name
    from public.peer_feedback f
   where not public.is_oauth_client_token()
     and (
       public.has_role('super_admin', 'pnc_admin', 'pnc_ops', 'exec_view')
       or public.manages_confirmation(f.confirmation_id)
     );
revoke all on public.peer_feedback_status from anon;
grant select on public.peer_feedback_status to authenticated;

-- Security-definer form request helper: refuse OAuth client tokens as well.
create or replace function public.open_form_request(p_request_id uuid) returns void
  language plpgsql
  security definer
  set search_path = public
  as $$
begin
  if public.is_oauth_client_token() then
    raise exception 'OAuth client tokens cannot modify form requests.'
      using errcode = 'insufficient_privilege';
  end if;

  update public.form_requests
     set opened_at = coalesce(opened_at, now()),
         status = case when status = 'pending' then 'opened' else status end
   where id = p_request_id
     and respondent_employee_id = public.current_employee_id()
     and status in ('pending', 'opened', 'started');
end $$;

revoke all on function public.open_form_request(uuid) from anon, public;
grant execute on function public.open_form_request(uuid) to authenticated, service_role;

commit;
