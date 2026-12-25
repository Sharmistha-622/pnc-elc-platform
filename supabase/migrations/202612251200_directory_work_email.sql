-- ============================================================================
-- The directory shows a colleague's work email to every staff member
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   `public.directory` returns `e.email` for every row a staff session reads.
--   Until now it returned an email only for the viewer themselves, their
--   manager and their direct reports, and null for everyone else, which left
--   blanks on My Team and made it impossible to answer "how do I reach this
--   person" about anyone further away.
--
--   Nothing else about the view changes: it still runs with the owner's
--   rights, still filters every row with `public.is_staff()`, and keeps the
--   same columns in the same order (`create or replace view` may only
--   append, so the list is repeated here in full).
--
-- WHY
--   Decided by the owner on 21 Dec 2026: any staff member may see a
--   colleague's WORK email, as they already can in Slack and in the address
--   book of the same Google Workspace. `docs/rbac.md` carries the decision
--   and the matrix.
--
-- WHAT THIS IS NOT
--   This is the work email only — the address the organisation itself hands
--   out. Personal email, phone number, ID numbers, bank details, salary and
--   written feedback are not in this view and do not move. The row filter is
--   untouched, so nobody outside staff gains anything at all: `is_staff()`
--   still answers for every row.
--
-- RLS: unchanged. The view is not a table and carries no policies; it reads
-- `public.employees` with the owner's rights precisely so that one query can
-- answer "who works here" without opening the employees table itself. The
-- `where public.is_staff()` line is the whole of its access rule and is
-- copied here as it was.
--
-- Safe to re-run: the view is replaced in place, and replacing it with the
-- same definition is a no-op.
--
-- Check after applying:
--   -- every row the caller can read carries an email (expect 0)
--   select count(*) filter (where email is null) from public.directory;
--   -- the columns and their order are unchanged (expect the same 13 names,
--   -- in the same order, as before this migration)
--   select ordinal_position, column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'directory'
--    order by ordinal_position;
--   -- the view is still staff-only, and anon holds nothing (expect one row,
--   -- authenticated/SELECT)
--   select grantee, privilege_type from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'directory';
--   -- and, as a signed-out session, that it is refused entirely
--   set local role anon; select count(*) from public.directory;  -- expect a refusal
-- ============================================================================

begin;

create or replace view public.directory as
  select e.id, e.name, e.team, e.team_id, e.employee_type_id, e.status, e.manager_id,
         -- Every staff session, not only the person, their manager and their
         -- reports: the work email is as open inside the organisation as the
         -- Workspace address book it comes from (21 Dec 2026).
         e.email,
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
