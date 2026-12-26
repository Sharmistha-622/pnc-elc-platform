-- ============================================================================
-- The directory names a colleague's employment type
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   `public.directory` gains `employment_type`: the NAME of the engagement
--   model on `public.employee_types`, joined through the `employee_type_id`
--   the view has carried since the team-tree migration. That id was a bare
--   uuid with nothing in the view to resolve it against, so no reader could
--   turn it into a word.
--
--   Nothing else about the view changes: it still runs with the owner's
--   rights, still filters every row with `public.is_staff()`, and keeps the
--   same columns in the same order (`create or replace view` may only
--   append, so the list is repeated here in full and the new column is last).
--
-- WHY
--   The org-directory connector (#258) answers "who should do this work".
--   Whether someone is a full-time employee, a fixed-term consultant, an
--   intern or an apprentice changes who it is appropriate to ask, and the
--   same word is already on screen in Users & Roles and on every onboarding
--   letter. Asked for and approved by the owner on 25 Dec 2026, widening the
--   seven person fields approved in #258 §4 to eight.
--
-- WHAT THIS IS NOT
--   This is the engagement model's NAME only ("Full-Time Employee (FTE)",
--   "Intern"). It is not a pay band, not a contract, and says nothing about
--   anyone's availability or notice period. `employee_types.description`,
--   the longer sentence P&C maintain, stays out of the view: it describes
--   the category rather than the person, and the connector has no column to
--   hang it on. Salary, personal contact details, identity documents and
--   written feedback are not in this view and do not move.
--
-- RLS: unchanged. The view is not a table and carries no policies. It reads
-- `public.employees` and now `public.employee_types` with the owner's
-- rights, which is how one query answers "who works here" without opening
-- either table — `employee_types` refuses OAuth client tokens directly
-- (`no oauth client tokens`, 202612251300) and keeps refusing them.
-- The `where public.is_staff()` line is the whole of its access rule and is
-- copied here as it was.
--
-- Safe to re-run: the view is replaced in place, and replacing it with the
-- same definition is a no-op.
--
-- Check after applying:
--   -- the column exists and is last (expect employment_type at position 14)
--   select ordinal_position, column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'directory'
--    order by ordinal_position;
--   -- every employee with a type resolves to a word (expect 0)
--   select count(*) from public.directory
--    where employee_type_id is not null and employment_type is null;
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
         sl.rank as seniority_rank,
         -- New columns go last: `create or replace view` may only append.
         et.name as employment_type
    from public.employees e
    left join public.seniority_levels sl on sl.id = e.seniority_level_id
    left join public.employee_types et on et.id = e.employee_type_id
   where public.is_staff();
revoke all on public.directory from anon;
grant select on public.directory to authenticated;

commit;
