-- ===========================================================================
-- RLS probe: who can read what, asserted.
-- ---------------------------------------------------------------------------
-- Run by scripts/rls-probe.sh against a scratch database that has the
-- Supabase shim and every core migration applied. Seeds a small cast, then
-- reads each sensitive table as each persona — exactly as PostgREST would,
-- with `request.jwt.claims` set and the session role switched — and fails on
-- the first answer that disagrees with the matrix in docs/rbac.md.
--
-- `allow` means the persona sees at least one row; `deny` means it sees none
-- (filtered out, or refused outright).
-- ===========================================================================
\set ON_ERROR_STOP on
set client_min_messages = warning;

-------------------------------------------------------------------------
-- The cast
-------------------------------------------------------------------------
-- M manages R. X is R's peer reviewer. Everyone else is a role holder.
insert into public.employees (id, name, email, employee_type, joining_date, status, manager_id, is_alumni) values
  ('00000000-0000-0000-0000-00000000000a', 'M Manager', 'm@navgurukul.org', 'fte', '2025-01-01', 'active', null, false),
  ('00000000-0000-0000-0000-00000000000b', 'R Report',  'r@navgurukul.org', 'fte', '2026-06-01', 'active', '00000000-0000-0000-0000-00000000000a', true),
  ('00000000-0000-0000-0000-00000000000c', 'X Peer',    'x@navgurukul.org', 'fte', '2025-01-01', 'active', null, false),
  -- G has left: their record is exited; their account still carries a stored role.
  ('00000000-0000-0000-0000-00000000000d', 'G Gone',    'g@navgurukul.org', 'fte', '2024-01-01', 'exited', null, false);

-- One seniority level, so "allow" can mean "sees at least one row".
insert into public.seniority_levels (name, rank, description)
  values ('Probe Level', 1, 'probe');

insert into public.employee_profiles (employee_id, contact_number, id_proof_number)
  values ('00000000-0000-0000-0000-00000000000b', '+91 90000 00000', 'ID-NUMBER-R');

insert into public.confirmations (id, employee_id, status)
  values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000b', 'pending');

insert into public.peer_feedback (confirmation_id, peer_employee_id, peer_name, response_status, feedback_text)
  values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-00000000000c', 'X Peer', 'submitted', 'written feedback about R');

insert into public.onboarding_records (candidate_name, personal_email, designation, joining_date, invitation_token, ctc)
  values ('A Candidate', 'candidate@example.com', 'Associate', '2026-11-01', 'probe-token', '₹60,000 / month');

insert into public.offboarding_cases (id, employee_id, exit_type, proposed_lwd, reason)
  values ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000000c', 'resignation', '2026-12-31', 'probe');
insert into public.offboarding_fnf (offboarding_id, net_payable_estimate)
  values ('00000000-0000-0000-0000-0000000000e1', '₹1,00,000');

insert into public.candidate_letters (candidate_name, template_name, letter_type, employee_type_name, content)
  values ('A Candidate', 'Offer', 'offer', 'FTE', 'Your CTC is ₹60,000 per month');

insert into public.email_provider_config (id) values ('probe') on conflict do nothing;
insert into public.mail_account_credentials (account_id, refresh_token) values ('probe', 'probe-token') on conflict do nothing;

-- A review cycle for R: R reflects, M (R's manager) reviews, X is a peer.
insert into public.review_cycles (id, kind, employee_id, manager_id, period_key, stage)
  values ('00000000-0000-0000-0000-0000000000d1', 'confirmation', '00000000-0000-0000-0000-00000000000b',
          '00000000-0000-0000-0000-00000000000a', 'confirmation', 'decision_recorded');
insert into public.review_participants (cycle_id, role, employee_id, status) values
  ('00000000-0000-0000-0000-0000000000d1', 'self',    '00000000-0000-0000-0000-00000000000b', 'submitted'),
  ('00000000-0000-0000-0000-0000000000d1', 'manager', '00000000-0000-0000-0000-00000000000a', 'submitted'),
  ('00000000-0000-0000-0000-0000000000d1', 'peer',    '00000000-0000-0000-0000-00000000000c', 'submitted');
insert into public.review_decisions (cycle_id, decision, note)
  values ('00000000-0000-0000-0000-0000000000d1', 'confirm', 'manager note about R');
insert into public.review_events (cycle_id, kind) values ('00000000-0000-0000-0000-0000000000d1', 'opened');

insert into public.audit_log (table_name, record_id, action)
  values ('employees', '00000000-0000-0000-0000-00000000000b', 'update');

-- DPDP: one published notice (every staff member reads it), one draft
-- (privacy roles only), and a check result.
insert into public.dpdp_notices (notice_type, language, version, status, title, published_at, published_by, publish_reason) values
  ('employee', 'en', 1, 'published', 'Employee privacy notice', now(), 'probe', 'probe'),
  ('candidate', 'en', 1, 'draft', 'Candidate privacy notice', null, null, null);
insert into public.dpdp_check_results (check_id, status) values ('DPDP-01', 'pass');
-- R asked for an access summary and nominated someone.
insert into public.privacy_requests (principal_type, principal_ref, request_type, channel, due_at)
  values ('employee', '00000000-0000-0000-0000-00000000000b', 'access', 'app', now() + interval '30 days');
insert into public.privacy_nominations (principal_type, principal_ref, nominee_name)
  values ('employee', '00000000-0000-0000-0000-00000000000b', 'N Nominee');
-- A legal hold on R, and a retention run report.
insert into public.dpdp_legal_holds (subject_type, subject_ref, reason, review_date, placed_by)
  values ('employee', '00000000-0000-0000-0000-00000000000b', 'probe hold reason', current_date + 90, 'probe');
insert into public.retention_runs (mode, status) values ('dry_run', 'ok');
-- An incident under investigation.
insert into public.privacy_incidents (title, detected_at, recorded_by)
  values ('Probe incident', now() - interval '2 hours', 'probe');
-- R acknowledged the employee notice.
insert into public.consent_records (principal_type, principal_ref, record_type, notice_type, notice_language, notice_version, channel)
  values ('employee', '00000000-0000-0000-0000-00000000000b', 'acknowledgment', 'employee', 'en', 1, 'app');

-------------------------------------------------------------------------
-- Helpers
-------------------------------------------------------------------------
-- Rows visible in a table to whoever is asking; -1 when refused outright.
create function pg_temp.visible(p_table text) returns bigint
  language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I', p_table) into n;
  return n;
exception when insufficient_privilege then
  return -1;
end $$;

create table pg_temp.failures (persona text, tbl text, expected text, got bigint);
grant all on pg_temp.failures to anon, authenticated;

create function pg_temp.expect(p_persona text, p_table text, p_expected text) returns void
  language plpgsql as $$
declare n bigint := pg_temp.visible(p_table);
begin
  if (p_expected = 'allow' and n <= 0) or (p_expected = 'deny' and n > 0) then
    insert into pg_temp.failures values (p_persona, p_table, p_expected, n);
  end if;
end $$;


-------------------------------------------------------------------------
-- The matrix, as expectations
-------------------------------------------------------------------------
-- One row per persona: how it signs in, the role stored for it, the role its
-- token claims, and what it should see. The database must trust the stored
-- role, never the token's copy.
create table pg_temp.cast_list (
  persona text, email text, stored_role text, token_role text, db_role text,
  id uuid default gen_random_uuid()
);
insert into pg_temp.cast_list (persona, email, stored_role, token_role, db_role) values
  ('anon',            null,                    null,             null,            'anon'),
  ('outsider',        'someone@gmail.com',     'super_admin',    'super_admin',   'authenticated'),
  -- Demoted since their token was issued: it still says super_admin.
  ('stale token',     'stale@navgurukul.org',  'employee',       'super_admin',   'authenticated'),
  ('employee (R)',    'r@navgurukul.org',      'employee',       'employee',      'authenticated'),
  ('peer (X)',        'x@navgurukul.org',      'employee',       'employee',      'authenticated'),
  ('manager (M)',     'm@navgurukul.org',      'manager',        'manager',       'authenticated'),
  ('pnc_ops',         'ops@navgurukul.org',    'pnc_ops',        'pnc_ops',       'authenticated'),
  ('pnc_admin',       'pa@navgurukul.org',     'pnc_admin',      'pnc_admin',     'authenticated'),
  ('fin_admin',       'fa@navgurukul.org',     'fin_admin',      'fin_admin',     'authenticated'),
  ('fin_ops',         'fo@navgurukul.org',     'fin_ops',        'fin_ops',       'authenticated'),
  ('exec_view',       'ex@navgurukul.org',     'exec_view',      'exec_view',     'authenticated'),
  ('platform_admin',  'plat@navgurukul.org',   'platform_admin', 'platform_admin','authenticated'),
  ('platform_ops',    'plops@navgurukul.org',  'platform_ops',   'platform_ops',  'authenticated'),
  ('super_admin',     'sa@navgurukul.org',     'super_admin',    'super_admin',   'authenticated'),
  -- Exit: access ended on the account (the app's path), and an exited record
  -- with nothing else (the database's own backstop). Both see nothing.
  ('access ended',    'left@navgurukul.org',   'pnc_admin',      'pnc_admin',     'authenticated'),
  ('exited record',   'g@navgurukul.org',      'pnc_admin',      'pnc_admin',     'authenticated'),
  ('banned',          'ban@navgurukul.org',    'super_admin',    'super_admin',   'authenticated');

-- Their accounts, as Supabase Auth would hold them.
insert into auth.users (id, email, raw_app_meta_data)
  select id, email, jsonb_build_object('role', stored_role)
    from pg_temp.cast_list where email is not null;

update auth.users set raw_app_meta_data = raw_app_meta_data
       || '{"access_ended_at": "2026-11-07T00:00:00Z"}'::jsonb
 where email = 'left@navgurukul.org';
update auth.users set banned_until = now() + interval '1 day' where email = 'ban@navgurukul.org';

-- Become a persona the way PostgREST does: claims first, then the role.
create function pg_temp.claims(p_email text) returns text
  language sql as $$
  select json_build_object(
    'sub', c.id, 'email', c.email, 'role', 'authenticated',
    'app_metadata', json_build_object('role', c.token_role)
  )::text
  from pg_temp.cast_list c where c.email = p_email
$$;

create table pg_temp.expectations (tbl text, allow text[]);
insert into pg_temp.expectations values
  -- Service-role only: no session of any kind.
  ('onboarding_records',     '{}'),
  ('salary_structures',      '{}'),
  -- Employee records: the org-wide general roles, and each person their own
  -- row (and a manager their reports). "stale token" has no row of its own.
  ('employees',              '{"employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  -- The directory: colleagues' names for all staff, not the internet and not outsiders.
  ('directory',              '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  -- The seniority levels: every staff member reads the list, because every
  -- chart and picker shows it. Not the internet, and not an outsider.
  ('seniority_levels',       '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  -- Identity: the person, and identity: edit roles. Not their manager, not
  -- Finance, not leadership, not the platform team.
  ('employee_profiles',      '{"employee (R)",pnc_ops,pnc_admin,super_admin}'),
  -- The confirmation: the pipeline roles, R's manager, R, and the peer.
  -- Fin Admin reads outcomes for reports.
  ('confirmations',          '{"employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,exec_view,super_admin}'),
  -- Feedback text: never the subject, never Finance or the platform team.
  -- (pnc_ops is a known, documented residual — see the migration.)
  ('peer_feedback',          '{"peer (X)","manager (M)",pnc_admin,exec_view,super_admin}'),
  -- Who was asked and who answered, never the text: PnC Ops reads this.
  ('peer_feedback_status',   '{"manager (M)",pnc_ops,pnc_admin,exec_view,super_admin}'),
  -- Full and final is salary.
  ('offboarding_fnf',        '{pnc_admin,fin_admin,super_admin}'),
  ('offboarding_cases',      '{pnc_ops,pnc_admin,fin_admin,super_admin}'),
  -- Letters quote CTC.
  ('candidate_letters',      '{pnc_admin,fin_admin,super_admin}'),
  -- Provider secrets: config editors.
  ('email_provider_config',  '{platform_admin,super_admin}'),
  -- Mail account credentials: the service role only, no session at all.
  ('mail_account_credentials', '{}'),
  ('audit_log',              '{pnc_admin,platform_admin,platform_ops,super_admin}'),
  -- Review cycles: the review roles, R's manager and R. Not the peer: a peer
  -- sees only their own form. Not Finance, not the platform team.
  ('review_cycles',          '{"employee (R)","manager (M)",pnc_ops,pnc_admin,exec_view,super_admin}'),
  -- Who was asked and whether they answered: as the cycle, plus each
  -- participant for their own row.
  ('review_participants',    '{"employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,exec_view,super_admin}'),
  -- The decision and the manager's note: written feedback. Never R, never the
  -- peer, never PnC Ops (status only).
  ('review_decisions',       '{"manager (M)",pnc_admin,exec_view,super_admin}'),
  ('review_events',          '{"manager (M)",pnc_ops,pnc_admin,exec_view,super_admin}'),
  ('review_cycle_settings',  '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  -- Lookups: staff read; the internet and outsiders do not.
  ('ng_locations',           '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  ('indian_states',          '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  -- DPDP & Privacy: configuration and counts to the four privacy roles.
  ('dpdp_settings',          '{pnc_admin,platform_admin,exec_view,super_admin}'),
  ('dpdp_retention_rules',   '{pnc_admin,platform_admin,exec_view,super_admin}'),
  ('dpdp_attestations',      '{pnc_admin,platform_admin,exec_view,super_admin}'),
  ('dpdp_check_results',     '{pnc_admin,platform_admin,exec_view,super_admin}'),
  -- What every staff member is shown: the published notice, the purposes,
  -- the processors, and the contact and periods.
  ('dpdp_notices',           '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  ('dpdp_consent_purposes',  '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  ('dpdp_processors',        '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  ('dpdp_public_settings',   '{"stale token","employee (R)","peer (X)","manager (M)",pnc_ops,pnc_admin,fin_admin,fin_ops,exec_view,platform_admin,platform_ops,super_admin}'),
  -- Consent records: the person, and the privacy case roles. Not their
  -- manager, not the platform team, not Exec View.
  ('consent_records',        '{"employee (R)",pnc_admin,super_admin}'),
  ('privacy_requests',       '{"employee (R)",pnc_admin,super_admin}'),
  ('privacy_nominations',    '{"employee (R)",pnc_admin,super_admin}'),
  -- Legal holds name people: the privacy case roles only, never the subject.
  ('dpdp_legal_holds',       '{pnc_admin,super_admin}'),
  -- Incidents: the privacy case roles only.
  ('privacy_incidents',      '{pnc_admin,super_admin}'),
  ('retention_runs',         '{pnc_admin,platform_admin,exec_view,super_admin}');

-------------------------------------------------------------------------
-- Run it
-------------------------------------------------------------------------
do $$
declare
  c record;
  i int;
  -- Read before switching role: the personas cannot read these tables.
  tbls text[] := array(select tbl from pg_temp.expectations order by tbl);
  allows text[] := array(select array_to_string(allow, '|') from pg_temp.expectations order by tbl);
begin
  for c in select * from pg_temp.cast_list loop
    perform set_config('request.jwt.claims',
      case when c.email is null then '' else pg_temp.claims(c.email) end, false);
    execute format('set role %I', c.db_role);
    for i in 1 .. array_length(tbls, 1) loop
      perform pg_temp.expect(
        c.persona, tbls[i],
        case when c.persona = any (string_to_array(allows[i], '|')) then 'allow' else 'deny' end
      );
    end loop;
    reset role;
  end loop;
end $$;

-------------------------------------------------------------------------
-- How much of the directory each person sees
-------------------------------------------------------------------------
-- R and X see their own record only; M sees their own and R's. In the
-- directory everyone sees every name and every work email: that was decided
-- on 21 Dec 2026 (202612251200_directory_work_email.sql), because the work
-- address is as open inside the organisation as the Workspace address book it
-- comes from. What stays shut is the `employees` table itself, which is why
-- the first four checks still differ from the last four.
create function pg_temp.seen_as(p_email text, p_sql text) returns bigint
  language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claims', pg_temp.claims(p_email), false);
  set local role authenticated;
  execute p_sql into n;
  reset role;
  return n;
end $$;

do $$
declare
  checks text[][] := array[
    ['r@navgurukul.org', 'select count(*) from public.employees', '1', 'employee (R) reads only their own record'],
    ['x@navgurukul.org', 'select count(*) from public.employees', '1', 'peer (X) reads only their own record'],
    ['m@navgurukul.org', 'select count(*) from public.employees', '2', 'manager (M) reads their own and their report''s'],
    ['ops@navgurukul.org', 'select count(*) from public.employees', '4', 'pnc_ops reads every record'],
    ['r@navgurukul.org', 'select count(*) from public.directory', '4', 'employee (R) sees every name'],
    ['r@navgurukul.org', 'select count(*) from public.directory where email is not null', '4', 'employee (R) sees every work email'],
    ['x@navgurukul.org', 'select count(*) from public.directory where email is not null', '4', 'peer (X) sees every work email'],
    ['m@navgurukul.org', 'select count(*) from public.directory where email is not null', '4', 'manager (M) sees every work email'],
    -- The widening is the directory's alone: the table behind it is as shut
    -- as it was, so no email arrives by reading `employees` directly.
    ['x@navgurukul.org', 'select count(*) from public.employees where email is not null', '1', 'peer (X) still reads one row of the employees table']
  ];
  got bigint;
begin
  for i in 1 .. array_length(checks, 1) loop
    begin
      got := pg_temp.seen_as(checks[i][1], checks[i][2]);
    exception when insufficient_privilege then
      got := -1;
    end;
    if got <> checks[i][3]::bigint then
      insert into pg_temp.failures values (checks[i][1], checks[i][4], checks[i][3], got);
    end if;
  end loop;
end $$;
reset role;

-------------------------------------------------------------------------
-- Writes that must not land
-------------------------------------------------------------------------
-- The account takeover: an employee writes their own email onto a colleague's
-- record, after which `current_employee_id()` would resolve to that colleague.
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('x@navgurukul.org'), false); end $$;
set role authenticated;
update public.employees set email = 'x@navgurukul.org' where id = '00000000-0000-0000-0000-00000000000b';
reset role;
do $$
begin
  if (select email from public.employees where id = '00000000-0000-0000-0000-00000000000b') <> 'r@navgurukul.org' then
    insert into pg_temp.failures values ('peer (X)', 'employees', 'cannot rewrite a colleague''s email', 1);
  end if;
end $$;

-- No session moves a review: R cannot mark their own decision accepted, or
-- their manager's form answered, or reset a reminder clock.
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('r@navgurukul.org'), false); end $$;
set role authenticated;
do $$
begin
  update public.review_cycles set stage = 'closed' where id = '00000000-0000-0000-0000-0000000000d1';
  insert into pg_temp.failures values ('employee (R)', 'review_cycles', 'update refused', 1);
exception when insufficient_privilege then
  null;
end $$;
do $$
begin
  update public.review_participants set status = 'submitted', reminder_count = 0;
  insert into pg_temp.failures values ('employee (R)', 'review_participants', 'update refused', 1);
exception when insufficient_privilege then
  null;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('pa@navgurukul.org'), false); end $$;
set role authenticated;
do $$
begin
  insert into public.review_decisions (cycle_id, decision, note) values ('00000000-0000-0000-0000-0000000000d1', 'confirm', 'x');
  insert into pg_temp.failures values ('pnc_admin', 'review_decisions', 'insert refused (writes go through the app)', 1);
exception when insufficient_privilege or unique_violation then
  null;
end $$;
reset role;

-- A location's state is data management's to set: Platform Ops cannot move a
-- location to another state (it would change everyone's PT there), PnC Admin
-- can. Nobody edits the states themselves; that is a migration's job.
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('plops@navgurukul.org'), false); end $$;
set role authenticated;
update public.ng_locations set state_code = 'GA' where name = 'Pune';
reset role;
do $$
begin
  if (select state_code from public.ng_locations where name = 'Pune') is distinct from 'MH' then
    insert into pg_temp.failures values ('platform_ops', 'ng_locations', 'cannot change a location''s state', 1);
  end if;
end $$;
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('pa@navgurukul.org'), false); end $$;
set role authenticated;
update public.ng_locations set state_code = 'GA' where name = 'Navigo Pune';
do $$
begin
  insert into public.indian_states (code, name, kind) values ('ZZ', 'Injected', 'state');
  insert into pg_temp.failures values ('pnc_admin', 'indian_states', 'insert refused', 1);
exception when insufficient_privilege then
  null;
end $$;
reset role;
do $$
begin
  if (select state_code from public.ng_locations where name = 'Navigo Pune') is distinct from 'GA' then
    insert into pg_temp.failures values ('pnc_admin', 'ng_locations', 'can set a location''s state', 0);
  end if;
end $$;

-- PnC Ops nominates peers; only the peer and P&C admins change a feedback row.
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('ops@navgurukul.org'), false); end $$;
set role authenticated;
update public.peer_feedback set feedback_text = 'rewritten';
insert into public.peer_feedback (id, confirmation_id, peer_name, response_status)
  values ('00000000-0000-0000-0000-0000000000f9', '00000000-0000-0000-0000-0000000000c1', 'Nominated', 'pending');
reset role;
do $$
begin
  if exists (select 1 from public.peer_feedback where feedback_text = 'rewritten') then
    insert into pg_temp.failures values ('pnc_ops', 'peer_feedback', 'feedback text unchanged', 1);
  end if;
  if not exists (select 1 from public.peer_feedback where id = '00000000-0000-0000-0000-0000000000f9') then
    insert into pg_temp.failures values ('pnc_ops', 'peer_feedback', 'can nominate a peer', 0);
  end if;
end $$;

-- anon cannot create a candidate.
do $$ begin perform set_config('request.jwt.claims', '', false); end $$;
set role anon;
do $$
begin
  insert into public.onboarding_records (candidate_name, personal_email, designation, joining_date, invitation_token)
    values ('Injected', 'x@example.com', 'x', '2026-01-01', 'injected');
  insert into pg_temp.failures values ('anon', 'onboarding_records', 'insert refused', 1);
exception when insufficient_privilege then
  null;
end $$;
reset role;

-- Platform Admin cannot read form answers through the forms policies.
do $$ begin perform set_config('request.jwt.claims', pg_temp.claims('plat@navgurukul.org'), false); end $$;
set role authenticated;
do $$
declare allowed boolean;
begin
  -- Before the split, answers were readable by anyone who can manage forms.
  if to_regprocedure('public.can_read_form_answers()') is null then
    execute 'select public.can_manage_forms()' into allowed;
  else
    execute 'select public.can_read_form_answers()' into allowed;
  end if;
  if allowed then
    insert into pg_temp.failures values ('platform_admin', 'form_answers', 'cannot read answers', 1);
  end if;
end $$;
reset role;

-- anon holds no grant on anything in public.
do $$
begin
  if exists (
    select 1 from information_schema.role_table_grants
     where grantee = 'anon' and table_schema = 'public'
  ) then
    insert into pg_temp.failures values ('anon', '(any)', 'no table grants', 1);
  end if;
end $$;

-- No table in public has RLS off.
do $$
declare t text;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
  loop
    insert into pg_temp.failures values ('(schema)', t, 'rls enabled', 0);
  end loop;
end $$;

-- Nesting one team inside another is Super Admin and PnC Admin only
-- (`departments_parent_roles`). Platform Admin keeps the lookup list it has
-- always maintained — the name, description and archived flag — and is
-- refused the one column that decides the shape of the organisation.
do $$
declare
  probe record;
  parent uuid := (select id from public.departments where name = 'CEO Office');
  child uuid := (select id from public.departments where name = 'Finance');
  refused boolean;
begin
  for probe in
    select * from (values
      ('platform_admin', 'plat@navgurukul.org', false),
      ('platform_ops',   'plops@navgurukul.org', false),
      ('pnc_ops',        'ops@navgurukul.org',  false),
      ('employee (R)',   'r@navgurukul.org',    false),
      ('pnc_admin',      'pa@navgurukul.org',   true),
      ('super_admin',    'sa@navgurukul.org',   true)
    ) as t(persona, email, may)
  loop
    perform set_config('request.jwt.claims', pg_temp.claims(probe.email), false);
    execute 'set role authenticated';
    refused := false;
    begin
      update public.departments set parent_id = parent where id = child;
      -- A policy that filters the row out changes nothing and raises nothing.
      if not found then refused := true; end if;
    exception when insufficient_privilege then
      refused := true;
    end;
    execute 'reset role';
    update public.departments set parent_id = null where id = child;

    if refused = probe.may then
      insert into pg_temp.failures values (
        probe.persona, 'departments.parent_id',
        case when probe.may then 'may nest teams' else 'refused' end, 0);
    end if;
  end loop;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claims', '', false); end $$;

-- Maintaining the seniority levels is Super Admin and PnC Admin only
-- ("people roles write"). Platform Admin maintains the other lookup lists
-- and is refused this one: how senior someone is counted is P&C's.
do $$
declare
  probe record;
  refused boolean;
begin
  for probe in
    select * from (values
      ('platform_admin', 'plat@navgurukul.org', false),
      ('platform_ops',   'plops@navgurukul.org', false),
      ('pnc_ops',        'ops@navgurukul.org',  false),
      ('fin_admin',      'fa@navgurukul.org',   false),
      ('employee (R)',   'r@navgurukul.org',    false),
      ('pnc_admin',      'pa@navgurukul.org',   true),
      ('super_admin',    'sa@navgurukul.org',   true)
    ) as t(persona, email, may)
  loop
    perform set_config('request.jwt.claims', pg_temp.claims(probe.email), false);
    execute 'set role authenticated';
    refused := false;
    begin
      update public.seniority_levels set description = 'changed by ' || probe.persona
       where name = 'Probe Level';
      if not found then refused := true; end if;
    exception when insufficient_privilege then
      refused := true;
    end;
    execute 'reset role';

    if refused = probe.may then
      insert into pg_temp.failures values (
        probe.persona, 'seniority_levels (write)',
        case when probe.may then 'may maintain the list' else 'refused' end, 0);
    end if;
  end loop;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claims', '', false); end $$;

-- Nobody but those two can add a level either, and nobody at all can insert
-- one without a session.
do $$
declare refused boolean := false;
begin
  perform set_config('request.jwt.claims', pg_temp.claims('plat@navgurukul.org'), false);
  execute 'set role authenticated';
  begin
    insert into public.seniority_levels (name, rank) values ('Platform Admin Level', 99);
    if not found then refused := true; end if;
  exception when insufficient_privilege then
    refused := true;
  end;
  execute 'reset role';
  if not refused then
    insert into pg_temp.failures values ('platform_admin', 'seniority_levels (insert)', 'refused', 1);
  end if;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claims', '', false); end $$;

-- Direct updates to `employees.manager_id` are restricted to Super Admin and
-- PnC Admin (`employees_manager_id_roles`). PnC Ops and Fin Admin keep
-- ordinary directory and exit updates on `employees`, while internal and
-- service contexts remain exempt.
do $$
declare
  probe record;
  target uuid := '00000000-0000-0000-0000-00000000000b';
  orig_mgr uuid := '00000000-0000-0000-0000-00000000000a';
  new_mgr uuid := '00000000-0000-0000-0000-00000000000c';
  refused boolean;
  raised_42501 boolean;
  ordinary_ok boolean;
begin
  for probe in
    select * from (values
      ('pnc_ops',      'ops@navgurukul.org', false, true,  true),
      ('fin_admin',    'fa@navgurukul.org',  false, true,  true),
      ('employee (R)', 'r@navgurukul.org',   false, false, false),
      ('pnc_admin',    'pa@navgurukul.org',  true,  false, true),
      ('super_admin',  'sa@navgurukul.org',  true,  false, true)
    ) as t(persona, email, may_mgr, expect_42501, may_ordinary)
  loop
    perform set_config('request.jwt.claims', pg_temp.claims(probe.email), false);
    execute 'set role authenticated';
    refused := false;
    raised_42501 := false;
    begin
      update public.employees set manager_id = new_mgr where id = target;
      if not found then refused := true; end if;
    exception when insufficient_privilege then
      refused := true;
      raised_42501 := true;
    end;

    ordinary_ok := false;
    if probe.may_ordinary then
      begin
        update public.employees set designation = 'Probe Role' where id = target;
        if found then ordinary_ok := true; end if;
      exception when insufficient_privilege then
        ordinary_ok := false;
      end;
    end if;
    execute 'reset role';

    if probe.may_mgr and (refused or (select manager_id from public.employees where id = target) is distinct from new_mgr) then
      insert into pg_temp.failures values (probe.persona, 'employees.manager_id', 'may update reporting line', 0);
    elsif not probe.may_mgr and (not refused or (select manager_id from public.employees where id = target) is distinct from orig_mgr) then
      insert into pg_temp.failures values (probe.persona, 'employees.manager_id', 'refused', 1);
    elsif probe.expect_42501 and not raised_42501 then
      insert into pg_temp.failures values (probe.persona, 'employees.manager_id', 'refused with 42501', 0);
    end if;

    if probe.may_ordinary and not ordinary_ok then
      insert into pg_temp.failures values (probe.persona, 'employees.designation', 'may update ordinary column', 0);
    end if;

    update public.employees set manager_id = orig_mgr, designation = null where id = target;
  end loop;

  -- Service-role and internal database contexts remain allowed.
  perform set_config('request.jwt.claims', '', false);
  execute 'set role service_role';
  refused := false;
  begin
    update public.employees set manager_id = new_mgr where id = target;
    if not found then refused := true; end if;
  exception when insufficient_privilege then
    refused := true;
  end;
  execute 'reset role';
  if refused or (select manager_id from public.employees where id = target) is distinct from new_mgr then
    insert into pg_temp.failures values ('service_role', 'employees.manager_id', 'may update reporting line', 0);
  end if;

  -- Internal database context (owner/migration role) restores the original manager.
  refused := false;
  begin
    update public.employees set manager_id = orig_mgr where id = target;
    if not found then refused := true; end if;
  exception when insufficient_privilege then
    refused := true;
  end;
  if refused or (select manager_id from public.employees where id = target) is distinct from orig_mgr then
    insert into pg_temp.failures values ('(internal)', 'employees.manager_id', 'may update reporting line', 0);
  end if;
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claims', '', false); end $$;

-- OAuth 2.1 client tokens (#258): even when the token belongs to Super Admin,
-- carrying `client_id` restricts the session to reading the directory,
-- departments and seniority levels, and consuming its own MCP rate limit.
-- Every non-directory table and every write is refused.
do $$
declare
  sa_id uuid := (select id from auth.users where email = 'sa@navgurukul.org');
  r_id uuid := (select id from auth.users where email = 'r@navgurukul.org');
  oauth_sa_claims text := json_build_object(
    'sub', sa_id,
    'email', 'sa@navgurukul.org',
    'role', 'authenticated',
    'client_id', 'probe-oauth-client',
    'app_metadata', json_build_object('role', 'super_admin')
  )::text;
  oauth_r_claims text := json_build_object(
    'sub', r_id,
    'email', 'r@navgurukul.org',
    'role', 'authenticated',
    'client_id', 'probe-oauth-client',
    'app_metadata', json_build_object('role', 'employee')
  )::text;
  t text;
  n bigint;
  refused boolean;
  verdict jsonb;
begin
  perform set_config('request.jwt.claims', oauth_sa_claims, false);
  execute 'set role authenticated';

  -- Allowed reads for an OAuth client token:
  foreach t in array array['directory', 'departments', 'seniority_levels'] loop
    n := pg_temp.visible(t);
    if n <= 0 then
      insert into pg_temp.failures values ('oauth super_admin', t, 'allow', n);
    end if;
  end loop;

  -- Denied reads for an OAuth client token (even as Super Admin):
  foreach t in array array[
    'employees', 'employee_profiles', 'documents', 'candidate_letters',
    'confirmations', 'peer_feedback', 'peer_feedback_status',
    'offboarding_cases', 'offboarding_fnf', 'email_provider_config',
    'audit_log', 'review_cycles', 'review_participants', 'review_decisions',
    'review_events', 'dpdp_settings', 'dpdp_retention_rules',
    'consent_records', 'privacy_requests', 'privacy_nominations',
    'dpdp_legal_holds', 'privacy_incidents', 'retention_runs'
  ] loop
    n := pg_temp.visible(t);
    if n > 0 then
      insert into pg_temp.failures values ('oauth super_admin', t, 'deny', n);
    end if;
  end loop;

  -- Writes to departments and seniority_levels are refused for OAuth client tokens:
  refused := false;
  begin
    insert into public.seniority_levels (name, rank) values ('OAuth Injected Level', 98);
    if not found then refused := true; end if;
  exception when insufficient_privilege then
    refused := true;
  end;
  if not refused then
    insert into pg_temp.failures values ('oauth super_admin', 'seniority_levels (write)', 'refused', 1);
  end if;

  refused := false;
  begin
    update public.departments set description = 'oauth write' where name = 'Finance';
    if not found then refused := true; end if;
  exception when insufficient_privilege then
    refused := true;
  end;
  if not refused then
    insert into pg_temp.failures values ('oauth super_admin', 'departments (write)', 'refused', 1);
  end if;

  execute 'reset role';

  -- Rate limiting RPC works for an active employee's OAuth client token, and
  -- refuses the 61st call in the same minute:
  perform set_config('request.jwt.claims', oauth_r_claims, false);
  execute 'set role authenticated';
  for i in 1 .. 60 loop
    verdict := public.consume_mcp_rate_limit();
    if coalesce((verdict ->> 'allowed')::boolean, false) is not true then
      insert into pg_temp.failures values ('oauth employee (R)', 'consume_mcp_rate_limit (<=60)', 'allowed', i);
      exit;
    end if;
  end loop;
  verdict := public.consume_mcp_rate_limit();
  if coalesce((verdict ->> 'allowed')::boolean, true) is not false then
    insert into pg_temp.failures values ('oauth employee (R)', 'consume_mcp_rate_limit (61st)', 'throttled', 1);
  end if;
  execute 'reset role';
end $$;
reset role;
do $$ begin perform set_config('request.jwt.claims', '', false); end $$;

-------------------------------------------------------------------------
-- Verdict
-------------------------------------------------------------------------
select persona, tbl, expected, got from pg_temp.failures order by tbl, persona;

do $$
declare n int := (select count(*) from pg_temp.failures);
begin
  if n > 0 then
    raise exception 'RLS probe: % expectation(s) failed (listed above)', n;
  end if;
  raise notice 'RLS probe: every persona sees exactly what the matrix allows.';
end $$;
