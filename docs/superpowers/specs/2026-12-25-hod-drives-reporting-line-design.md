# Head of Department: a real person, and the default manager

**Date:** 2026-12-25
**Status:** design, awaiting approval

## Intent and why

Today a department's Head of Department is a line of free text. Someone types
"vikram" into a box on Data Management -> Departments and that string is stored
in `departments.head_of_department_name`. Nothing checks it, nothing else in
the platform reads it, and the typed name is not connected to the employee it
names.

Two things follow from that, and both are already biting:

1. **The HOD is unverifiable.** A typo, a nickname or a person who left are all
   stored the same way as a correct answer.
2. **Nothing downstream knows who heads a team.** `departments` has a real
   foreign key, `head_of_department_id`, pointing at `employees`. The MCP
   org-directory (`src/app/api/mcp/directory.ts`) already reads *that* column
   and ignores the text one. Because nothing ever writes the id, the directory
   reports that no NavGurukul team has a head.

The platform owner's requirement is stronger than fixing the picker: the head
of a department should **be** the manager for that department. Reporting lines
today come from one place only, a `manager_email` column in the CSV import.
There is no screen anywhere that sets a manager. So in practice, a department
created after the last import has nobody managing anyone in it, and
`manager_id` is what the platform uses to decide who may open whose
confirmation, appraisal and peer feedback.

The exception that must survive: a person can sit in one department and report
to someone in another. The stated case is a person tagged to the CEO Office
whose manager is in a different department entirely.

## Goals

- Assigning an HOD is a pick from the real, active employee list. No free text.
- The pick writes `departments.head_of_department_id`.
- The HOD is, by default, the `manager_id` of everyone in that department.
- A person whose reporting line was set deliberately keeps it, whoever becomes
  HOD of their department.
- The HOD is visible wherever the department is: the departments table, the
  employee profile, the org chart, the MCP org-directory.
- Every change to somebody's reporting line is shown before it is made and
  recorded in the audit trail after.

## Non-goals

- Dual or matrix reporting as a first-class model. One `manager_id` per person
  stays. "Matrix" here means one manager who may sit outside the department,
  not two simultaneous managers. If true dual reporting is wanted later it is a
  separate column and a separate decision about which line governs which
  module.
- Changing who may *see* what, beyond the direct consequence of a reporting
  line moving. No change to the RBAC matrix, no change to `FEATURE_ACCESS`.
- Rewriting the CSV import's manager handling. It keeps setting managers from
  `manager_email`, and gains exactly one line so those count as pinned (see
  "The CSV import" below).
- The Headcount column on the departments screen, which reads a column
  (`employee_count`) that does not exist in the database and so shows 0 for
  every team. Real defect, separate issue, not this change.

## Anti-goals

Things that would make this a failure even if it technically worked:

- **A silent sweep.** If assigning an HOD quietly re-points the reporting lines
  of twenty people, it has quietly changed who can read twenty people's
  appraisal and feedback records. That is a security defect under
  `rules/security.md` even though every individual write is authorised.
- **Losing a deliberate line.** If the CEO Office person who reports into
  Growth is swept back to the CEO Office HOD on the next edit, the feature has
  broken the organisation's real shape.
- **Two definitions of "manager".** If the application computes a manager one
  way and the database's RLS computes it another, they will drift, and the
  drift will be invisible until someone reads a record they should not.

## Constraints

- `manager_id` is read by `public.manages()`, a security-definer SQL function
  used in RLS policies on `employees`, `confirmations`, `appraisals` and the
  `directory` view (`202610241000_lockdown_rls.sql`,
  `202611111400_directory_view.sql`). Whatever we do must leave that function
  reading a single column.
- `departments` is a tree, up to four levels, guarded by the
  `departments_check_tree` trigger (`202611111500_team_tree.sql`).
- Writing `parent_id` is `teamStructure` (Super Admin, PnC Admin). Writing
  other department fields is `masterData` (adds Platform Admin).
- The departments page sits under `requireFeature('dataManagement')`.
- No real personal data in the repo; the repo is public (`CLAUDE.md`).
- `head_of_department_id` is listed in `docs/payroll/decisions.md` O-03 as the
  field that will decide who may see a department's salary totals. It is about
  to become a permission, not a label.

## Approaches

Three were considered, for how the manager line gets derived from the HOD.

### A. Derive at read time

Store nothing extra. A person's manager is their own `manager_id` when set,
otherwise the HOD of their department (walking up to the parent team if their
sub-team has none).

Nothing can ever drift out of sync, because there is nothing to sync.

Rejected: `public.manages()` reads `manager_id` directly, so the fallback rule
would have to be written once in SQL and once in TypeScript, and the two would
have to stay identical forever. The SQL copy governs access to performance
data. A divergence between the two is exactly the anti-goal above.

### B. Store it, and record where it came from (chosen)

Add `employees.manager_source`, one of `department_head` or `explicit`.
`manager_id` continues to hold the answer; `manager_source` says who decided
it. Assigning an HOD re-points everyone in that department whose source is
`department_head`, and leaves everyone whose source is `explicit` alone.

RLS, `public.manages()`, My Team, confirmations, appraisals, the org chart and
the MCP directory all keep reading `manager_id` and need no changes at all. The
matrix exception becomes a visible fact recorded against the person rather than
an absence that has to be inferred.

Cost: a migration, and a sweep that has to be correct.

### C. One-time backfill, no standing rule

Assigning an HOD offers a list of people in the department; tick who should now
report to them; write those and stop. No new column.

Rejected: it does not hold. Someone who joins CEO Office next month gets no
manager until a human remembers to re-run it, and a person with no manager
cannot have reviews sent — the import already warns about precisely this.

### Chosen: B

It keeps one source of truth in the column every consumer already reads, so no
access-control code changes; the exception is explicit; and each sweep can be
previewed and audited.

## The design

### Data

New migration, `supabase/migrations/<timestamp>_hod_reporting_line.sql`:

- `alter table employees add column manager_source text not null default 'explicit'`
  with `check (manager_source in ('department_head', 'explicit'))`.
- Backfill: every existing row keeps `'explicit'`. This is deliberate. Every
  `manager_id` in the database today was set by a human through the CSV import,
  and this change must not move a single reporting line on the day it ships.
  Lines move only when somebody assigns an HOD and confirms the preview.
- A person with no manager (`manager_id is null`) is also `'explicit'`; they are
  not pinned to nobody, they are simply unassigned. The sweep treats a null
  manager as claimable — see below.

Nothing is added to `departments`; `head_of_department_id` already exists.
`head_of_department_name` stays for now as a display cache, written from the
picked employee's name and never typed. It is removed in a follow-up once
nothing reads it.

### Who may do it, and where that is enforced

Assigning an HOD moves reporting lines, which moves who can read performance
records. That is a change to the shape of the organisation, not to a lookup
list. It therefore moves from `masterData` to **`teamStructure`** — Super
Admin and PnC Admin — and it is enforced in **both** places, exactly as
`parent_id` is:

- `guard('teamStructure')` in the `POST`/`PATCH /api/departments` handlers
  before anything is written.
- A `departments_head_roles` trigger in the database, modelled on
  `departments_parent_roles` (`202612251000_team_structure_writes.sql`),
  refusing a write to `head_of_department_id` from any other signed-in role.

The handler check alone is not enough and the reason is the one that migration
was written for: the anon key ships in every browser bundle, Platform Admin
keeps `masterData` and so keeps the `departments` UPDATE policy, and a signed-in
Platform Admin could `PATCH` PostgREST directly. Such a write would also set a
head with no preview, no sweep and no audit.

Platform Admin keeps name, description and archive, and loses HOD assignment.
This is a deliberate narrowing: call it out in the PR, in `docs/rbac.md`, and
in `docs/user-guide/10-administration.md`, which currently lists HOD under
what Departments can do.

### The rule, and where it lives

The rule is one SQL function, so there is exactly one definition of who a
department's head manages. The anti-goal is two definitions drifting; putting
the rule in a server action and then also needing it on insert would create a
second one.

**`public.department_head_for(p_department_id uuid) returns uuid`** — the head
of this department, or of the nearest ancestor that has one, or null. This is
the inheritance rule, stated once.

**`public.hod_claim_set(p_department_id uuid, p_new_head uuid)`** — returns the
employees whose line would move, and why. Claimed: every active employee whose
effective department head would be `p_new_head` (that is, whose own department
is `p_department_id` or a descendant of it with no head of its own), excluding
`p_new_head` themselves, where either `manager_source = 'department_head'` or
`manager_id is null`. Never claimed: anyone with `manager_source = 'explicit'`.
Also never claimed: anyone in `p_new_head`'s own upward manager chain (see
cycles below).

**`public.apply_hod_sweep(p_department_id uuid)`** — sets
`manager_id = department_head_for(...)` and `manager_source = 'department_head'`
for everyone in the claim set, recomputed over the whole subtree.

Three triggers call it:

1. `departments` after update of `head_of_department_id` — resweep that
   department's subtree.
2. `employees` after insert, and after update of `department_id` — claim the
   one person if they are claimable. This is what makes it a standing rule and
   not approach C. A new hire imported into CEO Office, or someone moved there
   by `updateUserAllocations`, picks up the head without anyone remembering.
   Because it is a trigger, **neither the import nor onboarding nor
   `updateUserAllocations` needs changing** — which is why the trigger is the
   right home rather than three call sites.
3. `employees` after update of `status` to anything but active, and after
   update of `department_id`, where that employee heads a department: clear
   `departments.head_of_department_id`, which fires (1). An exited or moved
   head does not keep managing a team they have left. Without this, the MCP
   directory would quietly show no head (it already drops an inactive one)
   while every report still pointed `manager_id` at them.

The preview the dialog shows calls `hod_claim_set` and displays it. It is the
same function the write uses, so the preview cannot disagree with the outcome.

### Two rules that fall out

- **The new HOD's own line is not touched.** They do not report to themselves.
  If they have no manager, the dialog says so, because an HOD with no manager
  is a gap somebody should fill.
- **Inheritance is consistent in both directions.** A department with no head
  of its own is covered by the nearest ancestor that has one. So clearing a
  sub-team's head moves its members up to the parent's head — not to nobody.
  They get `manager_id = null` only when no ancestor has a head either. The
  claim set is always recomputed over the subtree rather than diffed, which is
  what makes this fall out rather than need special-casing.

### Cycles

Making someone the head of a department that contains their own manager is the
ordinary case, not the exotic one: a head promoted from within, whose manager
is also tagged to that team. The sweep would point that manager at the new
head, who already points at them.

So the sweep **skips the new head's upward manager chain** rather than refusing
the assignment. Those people keep their lines, and the preview names them:
"Asha Kumar manages Vikram Rao, so their own line is unchanged." Refusing
outright would make the feature unusable on the first department most people
try it on. The import's loop walk (`import.ts:517-525`) is the precedent for
detecting the chain.

### The CSV import

One small change, and it is necessary rather than scope creep: when the import
writes `manager_id` (`importActions.ts:338`) it also writes
`manager_source = 'explicit'`. A manager named in a `manager_email` column is a
human decision and must survive the next HOD change. Without this line, a
person previously swept to `'department_head'` would be given a manager by
import and then silently swept away from it — the "losing a deliberate line"
anti-goal.

### What the person doing it sees

The "Assign / Edit HOD" dialog on Data Management -> Departments becomes:

```
  Assign Head of Department
  Set or update the designated leader for CEO Office.

  Head of Department
  +--------------------------------------------------+
  | Search by name or email...                     v  |
  +--------------------------------------------------+
    Vikram Rao         vikram.rao@example.com   CEO Office
    Priya Nair           priya.nair@example.com              Growth
    ...
                                      [ Clear ] [ Unassigned ]

  Reporting lines
  Making Vikram Rao the head of CEO Office will make
  them the manager of 7 people:

    Asha Kumar, Dev Mehta, +5 more            [ show all ]

  3 people in CEO Office keep their own manager:

    Reena Shah -> Growth HOD                  [ show all ]

  Managers decide who can open a person's confirmation,
  appraisal and peer feedback.

                                      [ Cancel ] [ Save ]
```

The counts come from `hod_claim_set`, never from a guess, and the dialog does
not save until the preview has loaded.

The picker is a searchable list of active employees over the existing
`/api/employees`. The repo has no `cmdk`/Command component, so this is a small
new shared component built on `popover` + `input` + a filtered list, in
`src/components/shared/`, next to `team-tree-select.tsx`, which is the closest
precedent. It is reusable: a per-person manager picker is the obvious next
caller.

### Where the HOD then appears

- **Departments table.** The HOD cell renders the resolved employee — name from
  the join, linked to their profile — not the stored string. A stored name with
  no id (every row today) renders as it does now with a quiet "not linked"
  marker, so the backlog is visible rather than hidden.
- **Employee profile header** (`ProfileForm.tsx`, by the department badge): a
  "Head of Department" badge when this person heads their department, and a
  "Reports to <name>" line otherwise. Where the reporting line came from is
  shown on hover: "from CEO Office" or "set for this person".
- **Org chart.** The HOD is marked on their team's lane. The chart's lines keep
  coming from `manager_id`, which is now correct for more people; the HOD mark
  is a badge, not a second kind of edge.
- **MCP org-directory.** No code change. It already reads
  `head_of_department_id` and will start returning heads once the column is
  populated. Worth saying out loud in the PR: this makes team heads visible to
  anyone holding an org-directory token, within their RLS scope.

### The ten existing names

Every department today has a typed name and no id. These are **not**
auto-matched to employees: matching "vikram" to a person by name is exactly the
guess this change exists to remove, and a wrong match would move reporting
lines. The ten are re-picked by hand after release — a short ops task — and
each re-pick is that department's first sweep, previewed like any other. Until
then the cell shows the old text marked "not linked". Picking someone
overwrites `head_of_department_name` from their record; unassigning clears it.

### Audit

One event per person moved, plus one for the assignment itself, through the
existing `recordAuditEvents` / `auditEvent` helpers (`src/lib/audit/`), module
`employee`, alongside the existing `employee.updated_by_import`. The
assignment event names the department, the outgoing and incoming head, and the
number of people moved. Each person event names their old and new manager.

Sweeps fired by a trigger rather than by the dialog — a new hire landing in a
department, a head being cleared on exit — are recorded too. Those run in the
database, so they are written through the server-written-log path
(`202611071090_server_written_logs.sql`) rather than the client helpers.

### Tests

- `manager_source = 'explicit'` survives an HOD change (the matrix case).
- A null manager in the department is claimed.
- The new HOD's own manager is unchanged.
- The new HOD's upward chain is skipped and no cycle is written.
- A sub-team with its own HOD is untouched by the parent's sweep; one without
  is claimed by the ancestor's head.
- Clearing a sub-team's head moves its members to the parent's head; clearing
  the root's head leaves them with none.
- A new employee inserted into a headed department is claimed on insert.
- Moving someone between departments re-points them, unless explicit.
- Offboarding a head clears `head_of_department_id` and resweeps.
- The import writes `manager_source = 'explicit'`.
- Route-gate test: the HOD field on `PATCH /api/departments` requires
  `teamStructure`; a Platform Admin is refused HOD but still allowed name and
  description. With the existing guardrail tests that `npm test` runs.
- `scripts/rls-probe.sh`: a Platform Admin session cannot write
  `head_of_department_id` directly through PostgREST.
- The preview's claim set equals what the write actually does.

### Left to the builder

- The exact shape of the employee picker component and whether it debounces or
  filters a list loaded once. `/api/employees` returns the whole directory in
  one call today; at NavGurukul's size, load once and filter on the client.
- Whether `manager_source` is a text check constraint or a Postgres enum.
  Either is fine; the repo uses text-with-check elsewhere.
- Whether `hod_claim_set` returns a set of rows or JSON, and how the route
  hands it to the dialog.
- Copy for the dialog, within the plain-language tone the rest of the app uses.

## Issues to raise alongside

Per `rules/issues.md`, found while designing this and not fixed by it:

- Departments Headcount always shows 0: the screen reads `employee_count`,
  which no migration creates.
- `POST`/`PATCH /api/departments` accept `head_of_department_id` from the
  request body with no validation that it is a UUID or an existing employee.
  Low severity today because no caller sends it; it must be validated as part
  of this change.
