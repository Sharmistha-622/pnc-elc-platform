# Head of Department drives the reporting line — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a department's Head of Department a picked employee rather than typed text, and make that person the default `manager_id` for everyone in the department, without ever overwriting a reporting line somebody set deliberately.

**Architecture:** One rule, in SQL. `employees.manager_source` (`department_head` | `explicit`) records who decided a person's manager. Three security-definer functions — `department_head_for`, `hod_claim_set`, `apply_hod_sweep` — define inheritance, who is claimable, and the write; triggers on `departments` and `employees` call them, so the import, onboarding and `updateUserAllocations` need no changes. The UI reads the same `hod_claim_set` for its preview, so what is shown is what happens. Nothing downstream changes: RLS, `public.manages()`, My Team, confirmations, appraisals, the org chart and the MCP directory all keep reading `manager_id`.

**Tech Stack:** Next.js 16 (App Router, server components), Supabase Postgres with RLS, TypeScript, Vitest, Testing Library, Tailwind + shadcn/ui, `psql` probes run by `scripts/rls-probe.sh`.

**Spec:** `docs/superpowers/specs/2026-12-25-hod-drives-reporting-line-design.md`

## Global Constraints

- Gate every page (`requireFeature` in a layout), every API route (`ROUTE_FEATURE`, plus `guard()` in the handler) and every server action (`guard()` first). — `CLAUDE.md`
- Assigning an HOD is `teamStructure` (`super_admin`, `pnc_admin`), enforced in the route handler **and** by a database trigger. Platform Admin keeps `masterData` for name, description and archive. — spec, "Who may do it, and where that is enforced"
- No real personal data anywhere in the repo, tests included. Invented people, `example.com` addresses. — `CLAUDE.md`, `rules/disclosure.md` §2
- `manager_source` is `text not null default 'explicit'` with `check (manager_source in ('department_head', 'explicit'))`.
- Every existing row backfills to `'explicit'`. No reporting line moves on the day this ships.
- Every new column must be added to **both** `src/lib/dpdp/inventory.ts` and `supabase/tests/dpdp_inventory.sql`, or `dpdp_probe.sql` fails.
- Migrations are `supabase/migrations/<YYYYMMDDHHMM>_<name>.sql`, open with the `-- ===` header block the existing files use (what it does, why, RLS impact, safe to re-run, "Check after applying"), and must be re-runnable.
- Do not edit `src/lib/changelog.json`; write a `## Changelog` section in the PR body.
- Run `rules/disclosure.md` §6 before every commit, push and public post.
- Issue #275 is closed by Task 4 (`Fixes #275` in the PR body). Issue #274 (Headcount) is **not** in scope.

## Review Focus

Five things the spec implies that no task's happy path exercises. Each has a test, placed in the task that owns the code.

1. **A department whose head is set to somebody already in another department.** The head need not be a member of the team they head. The sweep must still claim the team, and must not move the head into it. — Task 2.
2. **A person with `manager_source = 'department_head'` whose department is cleared to null.** They have no effective head any more; their manager must go to null rather than stay pointed at the old head. — Task 2.
3. **An inactive employee picked as head.** The picker lists active people only, but the id arrives in a request body. The route must refuse it, and the sweep must never point a live reporting line at someone who has left. — Task 4.
4. **The same head set twice in a row (an idempotent write).** The trigger fires on any update of the column; re-saving the same head must not churn `manager_id`, must not emit a second batch of audit events, and must not resurrect someone who was later pinned. — Task 2.
5. **A department with no members at all.** Preview and sweep on an empty team must return an empty claim set and save cleanly, not fail on a zero-row aggregate. The screen must say "nobody moves" rather than render a blank list. — Tasks 5 and 7.

---

### Task 1: `manager_source`, and the two read functions

**Files:**
- Create: `supabase/migrations/202612261000_hod_manager_source.sql`
- Create: `supabase/tests/hod_sweep.sql`
- Modify: `src/lib/dpdp/inventory.ts:181`
- Modify: `supabase/tests/dpdp_inventory.sql` (the `core`/`employees` block, around line 264)
- Modify: `scripts/rls-probe.sh:28` (run the new probe alongside `team_tree.sql`)

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `public.department_head_for(p_department_id uuid) returns uuid` — security definer, stable. The `head_of_department_id` of this department, or of the nearest ancestor that has one, or null. Null in, null out.
  - `public.hod_claim_set(p_department_id uuid, p_new_head uuid) returns table (employee_id uuid, employee_name text, current_manager_id uuid, claimed boolean, skip_reason text)` — security definer, stable. Every active employee whose effective head would be `p_new_head` if `p_department_id` had that head: that is, whose `department_id` is `p_department_id` or a descendant of it that has no head of its own. `claimed` is true when `manager_source = 'department_head'` or `manager_id is null`. `skip_reason` is one of `'explicit'`, `'is_the_head'`, `'manages_the_head'`, or null when claimed.
  - `employees.manager_source text not null default 'explicit'`.

- [ ] **Step 1: Write the failing probe**

Create `supabase/tests/hod_sweep.sql`, following the shape of `supabase/tests/team_tree.sql`: `\set ON_ERROR_STOP on`, one `begin;` … `rollback;`, each rule asserted with `raise exception` on failure. Invented people only.

Fixture, inside the transaction:

```sql
-- Probe Org > Probe Sub (no head of its own) and Probe Sub Headed (its own head).
insert into public.departments (id, name) values
  ('00000000-0000-0000-0000-0000000000e1', 'Probe Org');
insert into public.departments (id, name, parent_id) values
  ('00000000-0000-0000-0000-0000000000e2', 'Probe Sub',        '00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-0000000000e3', 'Probe Sub Headed', '00000000-0000-0000-0000-0000000000e1');

-- head, a plain member, a pinned member, a memberless-manager, and the head's own manager.
insert into public.employees (id, name, email, status, department_id, manager_id, manager_source) values
  ('00000000-0000-0000-0000-00000000ea01', 'Probe Head',    'probe.head@example.com',    'active', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea05', 'explicit'),
  ('00000000-0000-0000-0000-00000000ea02', 'Probe Plain',   'probe.plain@example.com',   'active', '00000000-0000-0000-0000-0000000000e1', null, 'explicit'),
  ('00000000-0000-0000-0000-00000000ea03', 'Probe Pinned',  'probe.pinned@example.com',  'active', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000ea05', 'explicit'),
  ('00000000-0000-0000-0000-00000000ea04', 'Probe SubKid',  'probe.subkid@example.com',  'active', '00000000-0000-0000-0000-0000000000e2', null, 'explicit'),
  ('00000000-0000-0000-0000-00000000ea05', 'Probe Boss',    'probe.boss@example.com',    'active', '00000000-0000-0000-0000-0000000000e1', null, 'explicit');
```

Note: `Probe Pinned` and `Probe Boss` both start `'explicit'`; the fixture flips `Probe Plain` and `Probe SubKid` to `'department_head'` where a test needs a claimable person with a manager already set.

Assertions for this task (functions only — the sweep is Task 2):

```sql
-- department_head_for: own head wins; a headless child inherits; a headed child does not.
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea01'
 where id = '00000000-0000-0000-0000-0000000000e1';
update public.departments set head_of_department_id = '00000000-0000-0000-0000-00000000ea04'
 where id = '00000000-0000-0000-0000-0000000000e3';

-- expect: e1 -> ea01, e2 (headless child) -> ea01, e3 (headed child) -> ea04, null -> null
-- hod_claim_set(e1, ea01): claims Probe Plain (null manager) and Probe SubKid (headless child),
--   skips Probe Head as 'is_the_head', Probe Boss as 'manages_the_head',
--   skips Probe Pinned as 'explicit', and never returns anyone in Probe Sub Headed.
```

Write each as a `do $$ … raise exception 'hod probe: <what> ' … $$` block, one per rule, as `team_tree.sql` does.

- [ ] **Step 2: Run the probe to verify it fails**

Run: `scripts/rls-probe.sh` (needs a scratch Postgres; `PGHOST`/`PGPORT`/`PGUSER` per the script header), after adding the probe to the script.
Expected: FAIL — `column "manager_source" of relation "employees" does not exist`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/202612261000_hod_manager_source.sql`:

- `alter table public.employees add column if not exists manager_source text not null default 'explicit'`, then add the check constraint guarded by `if not exists` on `pg_constraint` so the file re-runs.
- `create or replace function public.department_head_for(...)`. A recursive CTE walking `parent_id` upward from `p_department_id`, returning the first non-null `head_of_department_id`. `departments_check_tree` caps the tree at four levels, so the walk terminates; still bound it with a depth limit rather than relying on that.
- `create or replace function public.hod_claim_set(...)`. Two parts: the member set (a recursive CTE down from `p_department_id`, stopping at any descendant whose own `head_of_department_id` is not null), and the classification. `manages_the_head` is computed by walking `manager_id` upward from `p_new_head` with a depth bound, collecting the chain.
- Both functions `security definer`, `stable`, `set search_path = public`, `revoke all … from public, anon`, `grant execute … to authenticated`, matching `public.manages()` in `202610241000_lockdown_rls.sql`.
- Header block and a "Check after applying" section with the `select public.department_head_for(...)` and `select * from public.hod_claim_set(...)` queries to run.

- [ ] **Step 4: Add the column to the DPDP inventory, both halves**

In `src/lib/dpdp/inventory.ts:181`, add `manager_source` to the `meta` list for `core`/`employees`. In `supabase/tests/dpdp_inventory.sql`, add `('core', 'employees', 'manager_source', 'meta', false, true),` beside the `manager_id` row.

It is `meta`, not `general`: it says where a value came from, not anything about the person.

- [ ] **Step 5: Run the probes to verify they pass**

Run: `scripts/rls-probe.sh`
Expected: `RLS probe passed`, and the new probe's rules all silent.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/202612261000_hod_manager_source.sql supabase/tests/hod_sweep.sql supabase/tests/dpdp_inventory.sql src/lib/dpdp/inventory.ts scripts/rls-probe.sh
git commit -m "feat(db): manager_source, and the functions that define a department's head"
```

---

### Task 2: The sweep, and the triggers that keep it standing

**Files:**
- Create: `supabase/migrations/202612261100_hod_sweep.sql`
- Modify: `supabase/tests/hod_sweep.sql` (append the sweep rules)

**Interfaces:**
- Consumes: `public.department_head_for`, `public.hod_claim_set`, `employees.manager_source` (Task 1).
- Produces:
  - `public.apply_hod_sweep(p_department_id uuid) returns integer` — security definer, volatile. Sets `manager_id = department_head_for(<each person's own department>)` and `manager_source = 'department_head'` for everyone `hod_claim_set` marks claimed across the subtree. Returns the number of rows changed. Writes one `employee_audit_log` row per person moved.
  - Triggers `departments_hod_sweep`, `employees_hod_claim`, `employees_hod_vacate`.

- [ ] **Step 1: Write the failing probe rules**

Append to `supabase/tests/hod_sweep.sql`, each as its own `do $$ … $$` block:

```
-- the matrix case: Probe Pinned ('explicit') keeps their manager through an HOD change
-- a null manager in the department is claimed, and gets manager_source = 'department_head'
-- the new head's own manager_id is unchanged, and no row has manager_id = its own id
-- Probe Boss, who manages the head, is not claimed (no cycle is written)
-- Probe Sub (headless child) is claimed by Probe Org's head
-- Probe Sub Headed keeps its own head's people
-- clearing Probe Sub's own head moves its members up to Probe Org's head, not to null
-- clearing Probe Org's head (no ancestor) sets claimed members' manager_id to null,
--   leaving manager_source = 'department_head'
-- a head who is a member of a different department still heads this one, and is not moved into it
-- a claimed person whose department_id is set to null gets manager_id = null
-- inserting a new active employee into Probe Org points them at the head, source 'department_head'
-- moving an employee from Probe Org to Probe Sub Headed re-points them at that sub-team's head
-- setting the same head twice changes zero rows the second time (apply_hod_sweep returns 0)
-- setting a head's status to 'exited' clears departments.head_of_department_id and resweeps
-- an empty department sweeps cleanly and returns 0
```

- [ ] **Step 2: Run the probe to verify it fails**

Run: `scripts/rls-probe.sh`
Expected: FAIL — `function public.apply_hod_sweep(uuid) does not exist`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/202612261100_hod_sweep.sql`:

`apply_hod_sweep(p_department_id)` updates `employees` from `hod_claim_set(p_department_id, department_head_for(p_department_id))` where `claimed`, setting each person's `manager_id` to `department_head_for(their own department_id)` — not to the function's argument — so a headless sub-team and its parent resolve correctly in one pass. `update … where manager_id is distinct from <new>` makes the second identical save a zero-row write, which is what Review Focus 4 asks for.

Three triggers, each `after`, each `drop trigger if exists` first:

| Trigger | On | Fires when | Does |
|---|---|---|---|
| `departments_hod_sweep` | `departments` | `after update of head_of_department_id` | `apply_hod_sweep(new.id)` |
| `employees_hod_claim` | `employees` | `after insert`, and `after update of department_id` | claims the one row if `hod_claim_set` marks it claimed |
| `employees_hod_vacate` | `employees` | `after update of status`, and `after update of department_id` | when this employee heads a department and is no longer active, or has moved out of it, `update departments set head_of_department_id = null`, which fires `departments_hod_sweep` |

`employees_hod_claim` must not recurse: `apply_hod_sweep` updates `manager_id` and `manager_source`, neither of which is in the trigger's `update of` list, so it does not re-fire. Assert this with a rule in the probe rather than trusting it.

Audit: insert into `public.employee_audit_log` per person moved — `employee_id`, `employee_name`, `actor_type = 'system'`, `module = 'employee'`, `action = 'employee.manager_set_by_department_head'`, a description naming the department and the new manager, and `changes` carrying the old and new `manager_id`. The function is `security definer`, which is what lets it write past the `revoke insert … from authenticated` in `202611071090_server_written_logs.sql`.

- [ ] **Step 4: Run the probe to verify it passes**

Run: `scripts/rls-probe.sh`
Expected: `RLS probe passed`, every rule in `hod_sweep.sql` silent.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/202612261100_hod_sweep.sql supabase/tests/hod_sweep.sql
git commit -m "feat(db): the head-of-department sweep, and the triggers that keep it standing"
```

---

### Task 3: Only Super Admin and PnC Admin may set a head, in the database

**Files:**
- Create: `supabase/migrations/202612261200_departments_head_roles.sql`
- Modify: `supabase/tests/hod_sweep.sql` (append the role rules)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: trigger `departments_head_roles` on `public.departments`.

- [ ] **Step 1: Write the failing probe rules**

Append to `supabase/tests/hod_sweep.sql`, using the `set local role` / `set local request.jwt.claims` pattern `supabase/tests/rls_probe.sql` already uses to impersonate a session:

```
-- as Platform Admin: update departments set head_of_department_id = ... raises insufficient_privilege
-- as Platform Admin: update departments set description = ... still succeeds
-- as PnC Admin: setting head_of_department_id succeeds
-- with no session role (service role, a migration, a seed): setting it succeeds
```

The last rule matters: refusing a roleless caller would break the seeds, exactly as `departments_parent_roles` documents.

- [ ] **Step 2: Run the probe to verify it fails**

Run: `scripts/rls-probe.sh`
Expected: FAIL — `hod probe: a Platform Admin was allowed to set a head`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/202612261200_departments_head_roles.sql`, a near-copy of `202612251000_team_structure_writes.sql` with `head_of_department_id` in place of `parent_id` and the message "Only Super Admin and PnC Admin can set a department's head." Same structure: `head_changed` computed per `tg_op`, an early return when `public.current_app_role()` is null, `has_role('super_admin', 'pnc_admin')`, `before insert or update of head_of_department_id`.

The header must say why the handler check is not enough: the anon key ships in every browser bundle, Platform Admin keeps `masterData` and so keeps the `departments` UPDATE policy, and a direct PostgREST write would also set a head with no preview and no audit.

- [ ] **Step 4: Run the probe to verify it passes**

Run: `scripts/rls-probe.sh`
Expected: `RLS probe passed`.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/202612261200_departments_head_roles.sql supabase/tests/hod_sweep.sql
git commit -m "feat(db): setting a department's head is teamStructure, held in the database"
```

---

### Task 4: The API accepts a head, validates it, and gates it

**Files:**
- Modify: `src/app/api/departments/route.ts` (POST around :80-95, PATCH around :115-135)
- Modify: `src/lib/departments/service.ts` (a new lookup beside `pickDepartmentUpdates`)
- Modify: `src/app/api/departments/route.test.ts`

**Interfaces:**
- Consumes: nothing from Tasks 1-3 at the TypeScript level.
- Produces: `headRefusal(headId: unknown): Promise<{ error: string } | { employee: { id: string; name: string } }>` in `src/lib/departments/service.ts` — refuses a non-string, a non-UUID, and an id with no matching **active** employee; otherwise returns the employee, whose `name` the handler writes to `head_of_department_name`.

- [ ] **Step 1: Write the failing tests**

In `src/app/api/departments/route.test.ts`, extending the existing `state`/`vi.mock` harness with an `employees` list:

```ts
it('refuses head_of_department_id from a Platform Admin', async () => {
  state.role = 'platform_admin'
  const res = await send(PATCH, { id: 'd1', head_of_department_id: ACTIVE_ID })
  expect(res.status).toBe(403)
  expect(state.updated).toEqual([])
})

it('still lets a Platform Admin change the description', async () => {
  state.role = 'platform_admin'
  const res = await send(PATCH, { id: 'd1', description: 'Executive strategy' })
  expect(res.status).toBe(200)
})

it('refuses a head that is not a uuid', async () => { /* 400, state.updated empty */ })
it('refuses a head with no employee record', async () => { /* 400 */ })
it('refuses a head who is not active', async () => { /* 400 — Review Focus 3 */ })
it('writes head_of_department_name from the employee record, not the body', async () => {
  state.role = 'pnc_admin'
  await send(PATCH, { id: 'd1', head_of_department_id: ACTIVE_ID, head_of_department_name: 'Someone Else' })
  expect(state.updated[0]).toMatchObject({
    updates: { head_of_department_id: ACTIVE_ID, head_of_department_name: 'Asha Kumar' },
  })
})
it('clears both columns when the head is set to null', async () => { /* name null too */ })
```

Use invented people: `ACTIVE_ID` names `Asha Kumar <asha.kumar@example.com>`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/app/api/departments/route.test.ts`
Expected: FAIL — the Platform Admin PATCH returns 200 and `state.updated` has one entry.

- [ ] **Step 3: Implement**

In `POST` and `PATCH`, when `head_of_department_id` is present in the body (including as an explicit `null`), `guard('teamStructure')` before anything is written, mirroring the existing `parent_id` block. Then, for a non-null value, call `headRefusal`; on refusal return 400 with its message, on success set `head_of_department_name` from the returned employee and drop whatever name the body sent. For `null`, set both columns to null.

Remove `head_of_department_name` from `UPDATABLE_FIELDS` in `service.ts`: it is no longer a field a caller may set, only one the handler derives. `pickDepartmentUpdates` keeps `head_of_department_id`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/app/api/departments/route.test.ts`
Expected: PASS, including the pre-existing `parent_id` and body-spreading cases.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/departments/route.ts src/lib/departments/service.ts src/app/api/departments/route.test.ts
git commit -m "feat(api): validate and gate the department head id"
```

---

### Task 5: The preview endpoint

**Files:**
- Create: `src/app/api/departments/hod-preview/route.ts`
- Create: `src/app/api/departments/hod-preview/route.test.ts`
- Modify: `src/lib/role-constants.ts` (`ROUTE_FEATURE`)

**Interfaces:**
- Consumes: `public.hod_claim_set` (Task 1).
- Produces: `GET /api/departments/hod-preview?departmentId=<uuid>&headId=<uuid>` →
  `{ success: true, data: { moving: Person[]; keeping: (Person & { reason: 'explicit' | 'manages_the_head' })[]; headHasNoManager: boolean } }`
  where `Person = { id: string; name: string }`. `headId` omitted means "preview clearing the head".

- [ ] **Step 1: Write the failing test**

`src/app/api/departments/hod-preview/route.test.ts`, mocking the Supabase server client's `.rpc('hod_claim_set', …)`:

```ts
it('is refused for a Platform Admin', async () => { /* 403 */ })
it('splits the claim set into moving and keeping', async () => {
  // rpc returns one claimed row and two skipped rows ('explicit', 'manages_the_head');
  // 'is_the_head' rows appear in neither list
})
it('returns empty lists for a department with nobody in it', async () => {
  // Review Focus 5 — success: true, moving: [], keeping: []
})
it('reports when the chosen head has no manager of their own', async () => { /* headHasNoManager: true */ })
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/app/api/departments/hod-preview/route.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`guard('teamStructure')` first, then validate both ids as UUIDs, then `supabase.rpc('hod_claim_set', { p_department_id, p_new_head })` on the caller's session client. Map `claimed` rows to `moving`; `skip_reason` of `'explicit'` and `'manages_the_head'` to `keeping`; drop `'is_the_head'`. Response shape per `rules/api-conventions.md`, as the sibling routes do.

Add `["/api/departments/hod-preview", "teamStructure"]` to `ROUTE_FEATURE` in `src/lib/role-constants.ts`. It is needed: `/api/departments` is mapped to `self`, because reading the list is open to staff. Position in the array does not matter — `canAccessRoute` takes the longest matching prefix (`role-constants.ts:394`), so the more specific entry wins wherever it sits. An API route with no entry fails closed, and the route-gate test in `npm test` catches a missing one.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/app/api/departments/ src/lib/role-constants.test.ts`
Expected: PASS, route-gate test included.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/departments/hod-preview src/lib/role-constants.ts
git commit -m "feat(api): preview whose reporting line an HOD change would move"
```

---

### Task 6: The employee picker

**Files:**
- Create: `src/components/shared/employee-picker.tsx`
- Create: `src/components/shared/employee-picker.test.tsx`

**Interfaces:**
- Consumes: `GET /api/employees` (existing; returns `{ id, name, email, team, status, employeeType, managerId }[]`).
- Produces:

```ts
export interface PickableEmployee { id: string; name: string; email: string | null; team: string | null }
export interface EmployeePickerProps {
  employees: PickableEmployee[]
  value: string | null
  onValueChange: (id: string | null) => void
  id?: string
  disabled?: boolean
  placeholder?: string
  emptyText?: string
}
export const EmployeePicker: (props: EmployeePickerProps) => JSX.Element
```

Fetching is the caller's job, as it is for `TeamTreeSelect`, which takes `departments` as a prop.

- [ ] **Step 1: Write the failing test**

`src/components/shared/employee-picker.test.tsx`, Testing Library, following `src/components/header-notifications-and-help.test.tsx` for setup:

```tsx
it('filters by name and by email', async () => { /* typing "asha" shows Asha Kumar; typing the email domain shows both */ })
it('calls onValueChange with the id when a person is chosen', async () => {})
it('shows the chosen person, not the raw id, once chosen', async () => {})
it('calls onValueChange with null when cleared', async () => {})
it('shows emptyText when nothing matches', async () => {})
it('is reachable by keyboard: arrow keys move, Enter chooses, Escape closes', async () => {})
```

Invented people only: `Asha Kumar <asha.kumar@example.com>`, `Dev Mehta <dev.mehta@example.com>`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/components/shared/employee-picker.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

`'use client'`. Built on `@/components/ui/popover` + `@/components/ui/input` + a plain scrollable `ul`; the repo has no `cmdk`/Command component and this change does not add one. Filter the whole list on the client — `/api/employees` returns the directory in one call and NavGurukul's size does not justify debounced server search. Each row shows name, email and current team, as the spec's sketch does. Styling and tone tokens per `rules/design-system.md`; keyboard behaviour and `aria-*` per `rules/accessibility.md`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/components/shared/employee-picker.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/shared/employee-picker.tsx src/components/shared/employee-picker.test.tsx
git commit -m "feat(ui): a searchable employee picker"
```

---

### Task 7: The Departments screen picks a head and shows the consequence

**Files:**
- Modify: `src/app/(dashboard)/data-management/departments/page.tsx` — the HOD dialog (:572-617), `handleSaveHod` (:198-227), the HOD table cell (:470-480), the create-department HOD field (:288-300)
- Create: `src/app/(dashboard)/data-management/departments/hod-dialog.test.tsx`

**Interfaces:**
- Consumes: `EmployeePicker` (Task 6), `GET /api/departments/hod-preview` (Task 5), `PATCH /api/departments` (Task 4).
- Produces: nothing other tasks rely on.

- [ ] **Step 1: Write the failing test**

Extract the dialog into a component the test can mount if the page file makes that awkward — `page.tsx` is 620 lines and the dialog is self-contained, so lifting it to `_components/edit-hod-dialog.tsx` is in scope for this task.

```tsx
it('loads the preview when a person is picked, and names who moves', async () => {})
it('names who keeps their own manager, and why', async () => {})
it('says nobody moves for a department with no members', async () => { /* Review Focus 5 */ })
it('does not enable Save until the preview has loaded', async () => {})
it('sends head_of_department_id, not a typed name', async () => {})
it('sends null for both columns when Unassigned is chosen', async () => {})
it('surfaces the server refusal as a toast and keeps the dialog open', async () => {})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run "src/app/(dashboard)/data-management/departments"`
Expected: FAIL.

- [ ] **Step 3: Implement**

Replace the free-text `Input` with `EmployeePicker`, fed from a `GET /api/employees` fetch the page already has a pattern for. On a pick, fetch the preview and render the two lists plus the sentence "Managers decide who can open a person's confirmation, appraisal and peer feedback." Save posts `head_of_department_id` only. Do the same for the HOD field in the Add Department dialog.

The table cell renders the resolved head linked to `/employees/<id>/profile` when `head_of_department_id` is set; when only `head_of_department_name` is set — every row today — render the text with a quiet "not linked" marker so the backlog is visible.

Drop `head_of_department_name` from the search predicate at :113 only if the resolved name is searchable instead; otherwise leave it, since the unlinked rows still need finding.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run "src/app/(dashboard)/data-management/departments"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(dashboard)/data-management/departments"
git commit -m "feat(departments): pick a head, and see whose reporting line moves"
```

---

### Task 8: The head shows on the employee profile

**Files:**
- Modify: `src/lib/profiles/getProfileData.ts:37-70` (both the `withExit` and fallback selects)
- Modify: `src/app/(dashboard)/employees/[id]/profile/ProfileForm.tsx:191-206` (the badge row)
- Create: `src/lib/profiles/getProfileData.test.ts`

**Interfaces:**
- Consumes: `employees.manager_source` (Task 1).
- Produces: `getProfileData` returns two more fields on `employee`: `headsDepartment: string | null` (the name of the department this person heads, if any) and `reportsTo: { name: string; source: 'department_head' | 'explicit' } | null`.

- [ ] **Step 1: Write the failing test**

```ts
it('reports the department this person heads', async () => {})
it('reports who they report to, and that it came from the department head', async () => {})
it('reports an explicitly set manager as explicit', async () => {})
it('returns nulls for someone with no manager and no department', async () => {})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/lib/profiles/getProfileData.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add `manager_source` and a `manager:manager_id ( name )` embed to both selects, and a `departments!departments_head_of_department_id_fkey ( name )` embed — or a second query — for the department this person heads. The fallback select exists because `exit_date` may be absent on an older database; keep that shape and add the new fields to both.

In `ProfileForm.tsx`, beside the existing team badge: a "Head of Department" badge when `headsDepartment` is set, and in the metadata row beneath, "Reports to <name>" with a `title` of "from <department>" or "set for this person". Tone tokens from `src/lib/ui/tone.ts`, never raw Tailwind tints — the theme is oklch and light tints break dark mode.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/profiles`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/profiles "src/app/(dashboard)/employees/[id]/profile/ProfileForm.tsx"
git commit -m "feat(profile): show who heads the department, and who this person reports to"
```

---

### Task 9: The head is marked on the org chart

**Files:**
- Modify: `src/lib/org/getTeamChart.ts` (the `departments` select at :88, and `toPerson`)
- Modify: `src/lib/org/teamTree.ts` (`TeamNode`, `TeamRecord`)
- Modify: `src/components/shared/team-chart/TeamAccordionItem.tsx` or `PersonRow.tsx` (whichever renders the member line)
- Modify: `src/lib/org/getTeamChart.test.ts`

**Interfaces:**
- Consumes: `departments.head_of_department_id` (already in the table).
- Produces: `TeamRecord` and `TeamNode` gain `headEmployeeId: string | null`.

- [ ] **Step 1: Write the failing test**

In `src/lib/org/getTeamChart.test.ts`, beside the existing "shows everyone active, placing top-level leaders above the teams":

```ts
it('marks the head of each team', async () => {
  // the chart's team node carries headEmployeeId
})
it('leaves headEmployeeId null for a team with no head', async () => {})
it('does not mark a head who is not in the active set', async () => {})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/lib/org/getTeamChart.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add `head_of_department_id` to the `departments` select in `loadChartRows` and carry it onto `TeamRecord` → `TeamNode` through `buildTeamTree`. The legacy pre-migration path selects `id, name` only; add it there too, since the column predates the team-tree migration.

In the chart, render a small "Head" badge on the member row whose id matches the team's `headEmployeeId`. The chart's edges keep coming from `manager_id`; this is a badge, not a second kind of line.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/org src/components/shared/team-chart`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/org src/components/shared/team-chart
git commit -m "feat(org-chart): mark each team's head"
```

---

### Task 10: The import pins the managers it sets

**Files:**
- Modify: `src/lib/employees/importActions.ts:338`
- Modify: `src/lib/employees/importActions.test.ts`

**Interfaces:**
- Consumes: `employees.manager_source` (Task 1).
- Produces: nothing.

- [ ] **Step 1: Write the failing test**

```ts
it('marks a manager set by import as explicit', async () => {
  // the update sent to employees carries manager_source: 'explicit' alongside manager_id
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/lib/employees/importActions.test.ts`
Expected: FAIL — the update has only `manager_id` and `updated_at`.

- [ ] **Step 3: Implement**

Add `manager_source: 'explicit'` to the update at `importActions.ts:338`. One line. A manager named in a `manager_email` column is a human decision and must survive the next HOD change.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/employees`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/employees/importActions.ts src/lib/employees/importActions.test.ts
git commit -m "fix(import): a manager named in the file is a pinned line"
```

---

### Task 11: Docs, and the whole-suite check

**Files:**
- Modify: `docs/rbac.md` (the `teamStructure` row and the departments entry)
- Modify: `docs/user-guide/10-administration.md:151-152`
- Modify: `docs/vault-inventory.md` — only if a reviewer judges `manager_source` sensitive; it is `meta`, so expected to be no change

**Interfaces:** none.

- [ ] **Step 1: Update the documents**

`docs/rbac.md`: setting a department's head is `teamStructure`, not `masterData`, and Platform Admin no longer does it. Name the database trigger that holds it.

`docs/user-guide/10-administration.md`: the Departments bullet currently reads "add (name, description, head of department), assign or change the HOD". Rewrite it: who may assign a head, that the head becomes the manager for the department, that a person with their own manager keeps it, and that the screen shows who moves before you save.

- [ ] **Step 2: Run every check**

```bash
npm test
npm run lint
npx tsc --noEmit
scripts/rls-probe.sh
```

Expected: all four clean. `npm test` includes the route-gate and security guardrail tests.

- [ ] **Step 3: Commit**

```bash
git add docs/
git commit -m "docs: setting a department's head is teamStructure, and what it does"
```

- [ ] **Step 4: Open the pull request**

Body per `.github/pull_request_template.md`, with a `## Changelog` section (do not touch `src/lib/changelog.json`), `Fixes #275`, and three things called out:

- Platform Admin loses HOD assignment. Deliberate narrowing.
- Assigning a head moves reporting lines, and `manager_id` governs who may open a person's confirmation, appraisal and peer feedback.
- The MCP org-directory starts returning team heads. The fields are not new — `OrgTeamNode.head` and a person's `heads_team` already exist and already suppress an exited head — but they have always been empty, because nothing ever wrote `head_of_department_id`. This change fills them. Anyone holding an org-directory token sees team heads, within their RLS scope. No MCP code changes, and no key is added to `EXPECTED_TEAM_NODE_KEYS` or `EXPECTED_PERSON_KEYS`.

Run `rules/disclosure.md` §6 before pushing. The merge will file an owner-action issue for the three migrations via `.github/workflows/owner-actions.yml`; the ten existing typed HOD names are re-picked by hand afterwards.
