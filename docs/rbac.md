# RBAC v1 — roles and what each can do

The readable copy of the role model. The matrix below is **generated from
`src/lib/rbac/roles.ts`**; `roles.doc.test.ts` regenerates it and fails if the
two disagree, so this document cannot drift from the code.

To change a role: edit `roles.ts`, run `npm run rbac:matrix`, and say why in
the pull request. Reviewing the diff of this file is reviewing
the diff of the policy.

## At a glance

Twelve roles. Seven work only in core; five also sign in to the vault and are
the only roles with org-wide sight of salary, bank details or written feedback.

Two things are deliberately separate:

- **Rank controls impersonation, not access.** A user can impersonate only a
  lower rank *in the same group*; Super Admin can impersonate anyone. Access
  comes from the role itself.
- **Vault access is separate from core access.** The vault has its own login
  and role table. A role changed in core grants nothing there.

## Data access matrix

<!-- MATRIX:START -->

| Role | Rank | Login | General<br>(name, team, email) | Identity & docs<br>(phone, ID) | Bank<br>(account, IFSC) | Salary<br>(CTC, increments) | Performance<br>(feedback, decisions) | Config<br>(templates, automation) | Privacy<br>(DPDP settings, requests) | Granted by |
|---|---:|---|---|---|---|---|---|---|---|---|
| **Owner** | | | | | | | | | | |
| Super Admin `super_admin` | 10 | core+vault | Edit | Edit | Edit | Edit | Edit | Edit | Edit | Owner (Nitin) |
| **PnC** | | | | | | | | | | |
| PnC Admin `pnc_admin` | 8 | core+vault | Edit | Edit | View | Edit | Edit | View | Edit | Super Admin, PnC Admin |
| PnC Ops `pnc_ops` | 6 | core | Edit | Edit | — | — | View (status only) | — | Own edit | Super Admin, PnC Admin |
| **Finance** | | | | | | | | | | |
| Fin Admin `fin_admin` | 8 | core+vault | View | — | Edit | Edit | View (outcomes) | — | Own edit | Super Admin, Fin Admin |
| Fin Ops `fin_ops` | 6 | core+vault | View | — | View | View (payroll export) | — | — | Own edit | Super Admin, Fin Admin |
| **Leadership** | | | | | | | | | | |
| Exec View `exec_view` | 7 | core+vault | View | — | — | View | View | — | View (settings only) | Super Admin |
| **Platform** | | | | | | | | | | |
| Platform Admin `platform_admin` | 8 | core | View | — | — | — | — | Edit | View (settings only) | Super Admin |
| Platform Ops `platform_ops` | 6 | core | View | — | — | — | — | View (+ logs) | Own edit | Platform Admin |
| **Line** | | | | | | | | | | |
| Manager `manager` | 5 | core | Own team view | — | — | — | Own team edit (+ logs) | — | Own edit | Auto |
| **Employee** | | | | | | | | | | |
| Employee `employee` | 3 | core | Own edit | Own view | Own view | Own view (via letters) | Own view (outcomes) | — | Own edit | Auto |
| **Onboarding** | | | | | | | | | | |
| Pre-joiner `pre_joiner` | 2 | core | Own edit | Own edit (insert-only) | Own edit (insert-only) | Own view (via letters) | — | — | Own edit | Auto |
| Candidate `candidate` | 1 | core | Own view | — | — | Own view (via letters) | — | — | Own edit | Auto |

<!-- MATRIX:END -->

`Edit` = read and write · `View` = read only · `Own` / `Own team` = scoped to
self or reportees · `—` = no access.

**One thing every staff member sees: a colleague's work email.** The General
column above is about the `employees` table, which stays scoped as it says.
Beside it sits `public.directory`, a view every staff session may read, and it
carries name, team, designation, seniority level and **work email** for
everyone, however the row above scopes the table. Decided by the owner on
21 Dec 2026: the work address is as open inside the organisation as the
Google Workspace address book and Slack, where a colleague can already look it
up. It is the work address only — personal email, phone number, ID numbers,
bank details, salary and written feedback are not in the view and keep exactly
the access the matrix gives them, and the view is still shut to anyone who is
not staff (`202612251200_directory_work_email.sql`).

## Staged and vault-native

Two resources are born in the vault and never touch core: **bank details**
(submitted through a vault Edge Function) and **salary** (entered in the vault
by PnC Admin).

Two others are **staged** — they live in core while a process runs, then seal
into the vault when it finishes:

| Resource | Lives in core while | Seals on |
|---|---|---|
| `identity` | the document is awaiting verification | PnC Ops approves it |
| `performance` | the confirmation or appraisal cycle is open | the cycle closes |

This is what lets PnC Ops verify documents and a manager read their team's
in-flight feedback **without either holding a vault login** — during the
staging window the data is genuinely core data.

The cost is real and was accepted deliberately: **while staged, the platform
team can read it.** The staging window is the exposure; sealing is the control,
not housekeeping. `exposed_records` lists everything still open, and
`src/lib/vault/sealing.ts` sets the budgets — 14 days for a document, 30 for
feedback.

After sealing, core keeps only a residue: the fact, who did it, when, a pointer
to the vault row, and for a document the **last four characters** of its
number. The database refuses to mark a record sealed while the file or text is
still in core.

## How a permitted read is served

A cell on a vault-held resource is not automatically a vault read, and for a
staged resource the route changes once it is sealed. `canReach(role, resource,
{ stage })` reports the route as well as the verdict:

| Route | When | Logged |
|---|---|---|
| `core` | plain core data, anything still staged, and the `status only` / `outcomes` cells | only `+ logs` cells |
| `vault_session` | org-wide sight of salary, bank or feedback | yes |
| `logged_function` | own or own-team scope — a vault function reads on their behalf | yes |
| `letter` | salary reaching the person as a document, never a screen | yes |

So a manager reads in-flight feedback straight from core, and the same feedback
through a logged function once the cycle has closed. PnC Ops can chase a
pending submission without ever being able to read it.

## Privacy (DPDP)

The `Privacy` column covers the DPDP Act work: the settings, consent records,
rights requests, incidents and legal holds. It maps to four features in
`FEATURE_ACCESS`:

| Feature | Roles | Reaches |
|---|---|---|
| `privacy` | Super Admin, PnC Admin, Platform Admin, Exec View | **Settings → DPDP & Privacy** (`/manage/settings/dpdp`) and the compliance checker: configuration and counts, never anyone's personal data |
| `privacyEdit` | Super Admin, PnC Admin | Changing a DPDP & Privacy setting. The retention mode switch (dry-run or live) is Super Admin's alone |
| `privacyCases` | Super Admin, PnC Admin | Rights requests, incidents and legal holds (`/manage/privacy`), which hold people's personal data |
| `myPrivacy` | every staff role | **My Privacy** (`/my-privacy`): their own data, consents and requests |

These lists were confirmed as built on 2026-11-11 (#108): no Privacy Officer
role for now, and Exec View keeps read access to the settings.

Candidates and pre-joiners reach their notice, consents and requests through
the token portal, never a feature.

PnC Admin edits DPDP & Privacy although it is view-only on the platform
settings: privacy is P&C's own process. `src/lib/dpdp/access.ts` holds the
write checks (`privacyEditRefusal`, `retentionModeRefusal`), and the database
repeats them (`202611071010_dpdp_settings.sql`).

## Team charts

Two screens draw people in their teams. Both show general data only: name,
designation, team, seniority level, work email and photo.

| Feature | Roles | Reaches |
|---|---|---|
| `myTeam` | every staff role | **My Team** (`/my-team`): the viewer and everyone below them in the reporting line, at any depth, read from `public.directory`, which carries a work email for every row a staff session reads (21 Dec 2026). Photos are matched by email, so they now appear for an indirect report too |
| `orgChart` | Super Admin, PnC Admin | **Org Chart** (`/org-chart`): everyone active in the organisation, read from `employees`, which RLS already opens to both roles in full |
| `teamStructure` | Super Admin, PnC Admin | Changing the shape of the organisation: creating a sub-team from a team header on the Org Chart, moving a person into a team (`employees.department_id`) from **Users & Roles**, and assigning or previewing a department's Head of Department (`departments.head_of_department_id`, `GET /api/departments/hod-preview`). `POST`/`PATCH /api/departments`, `GET /api/departments/hod-preview`, and `updateUserAllocations` check it, and the triggers `departments_parent_roles` and `departments_head_roles` repeat it in the database for `departments.parent_id` and `departments.head_of_department_id` |

Everyone else sees both charts read-only. `teamStructure` is deliberately
narrower than `masterData`, which also admits Platform Admin: a department's
name, description and archived flag are a lookup list the platform team
maintains, while which team sits inside which, who heads it, and who belongs to
it is the people side of the house. Who belongs to a team is set on **Users &
Roles** by those who edit general data (Super Admin, PnC Admin, PnC Ops; the
last has no access to that screen), never by Platform Admin or Fin Admin (assigning a head also updates reporting
lines, which govern confirmation, appraisal and peer feedback access). The
database holds the same line, so a Platform Admin cannot reach past the route
and nest teams or assign a head through PostgREST with the anon key (#220).

## Seniority levels

How senior a role is, as a short ordered list (1 is the most senior). It
exists for decision rights and for reading the organisation. **It is not a
pay band**, and nothing salary-linked is held in core: that lives in the
vault (`docs/vault-inventory.md`).

| Feature | Roles | Reaches |
|---|---|---|
| `seniorityLevels` | Super Admin, PnC Admin | Maintaining the list (**Data Management → Seniority Levels**), and setting a person's designation and level in **Users & Roles**. Matches the "people roles write" policy on `seniority_levels` in `202612251100_seniority_levels.sql` |

Reading the list is open to every staff role, through `/api/seniority-levels`
and `public.directory`, because every chart and every picker shows it.

This is the one lookup list that is not `masterData`. Departments, campuses
and employment types are reference data the platform team maintains; how
senior someone is counted, and what their job title says, is P&C's. Platform
Admin and Platform Ops reach the screen read-only, through `dataManagement`.

## Connecting an outside application

ELC can be the sign-in for an external client — at present only Claude's
read-only org-directory connector (#258). Supabase Auth is the authorization
server; the one part it cannot supply is who may say yes, and that is
`/oauth/consent`.

| Feature | Roles | Reaches |
|---|---|---|
| `connectorConsent` | every staff role | The consent screen. It is mapped only so an unmapped page does not fail open: `canAccessRoute` admits any session to a page with no entry, and a candidate or pre-joiner holds a real session through the token portal |
| `myTeam` (`/api/mcp`) | every staff role | The read-only org-directory MCP endpoint. Bearer-token authenticated only (never cookies), restricted to `@navgurukul.org` accounts with an `active` employee record, and rate-limited per employee |

The screen and `/api/mcp` both add the check the route map cannot make: **the
person must have an active employee record**. Someone who has left, or who was
never in the directory, is refused — approving mints a token that acts as them,
and calling a tool reads the directory as them.

**What that token reaches.** Two layers keep the connector to the directory:

1. **In code (Layer 1):** `/api/mcp` queries only `public.directory` and
   `public.departments`, passes every person through `toDirectoryPerson()`, and
   has no import path to the service-role client or `src/lib/vault/`.
2. **In the database (Layer 2):** `202612251300_mcp_rate_limit_and_oauth_rls.sql`
   places `as restrictive` RLS policies on every non-directory table (and
   write-refusal policies on `departments` and `seniority_levels`) whenever
   `auth.jwt() ->> 'client_id'` is present, so an OAuth-issued token cannot read
   profiles, documents, letters, reviews, offboarding, audit logs or privacy
   cases even outside `/api/mcp`. The consent screen keeps its conservative
   warning (`CONSENT_SCOPE_NOTICE`, pinned by `consent-access.test.ts`) until
   that migration is applied and verified on core.

## Granting

- **Super Admin grants every sensitive role.** Exec View and Platform Admin
  are Super Admin's alone.
- **A group's admin staffs their own group.** PnC Admin may grant PnC Admin
  and PnC Ops; Fin Admin may grant Fin Admin and Fin Ops. Neither may grant
  the other group's roles, and neither may change their own role. Changing a
  person's role also needs authority over the role they hold now, so PnC Admin
  cannot touch a Finance role holder, nor Fin Admin a PnC one. Fin Admin and
  Platform Admin hold `general: view` and so change roles only, never a
  department: a department's head manages everyone in it. A role changed
  in core grants nothing in the vault: vault membership is still a separate
  invite.
- **Platform Admin can never widen sight of sensitive data** — not for others,
  and not for itself. It may grant Platform Ops and nothing else.
- **Lifecycle and line roles assign themselves.** No one may set them by hand;
  `canGrantRole` refuses them to every actor, Super Admin included.
- **The owner role is not grantable in-app** at all.
- **Break-glass (temporary).** Two named accounts, listed in
  `src/lib/rbac/breakGlass.ts`, can open Users & Roles whatever role they hold
  and change anyone's role or department, their own included, to any role but
  Super Admin and the two portal roles (Manager and Employee included, which
  nobody else may set by hand). They can never grant Super Admin or change
  anything about a Super Admin. Every such change is marked `break_glass` in
  the audit trail. They can also switch their own role from the header
  ("Switch my role"), which is the same real, audited change, not a preview.
  Users & Roles stays in their sidebar whatever role they hold.
  A Super Admin turns it off under Settings → Super Admin; it
  is on by default. It is an exception by account, not by role, so it does not
  appear in the matrix above.

## The lifecycle

Status is the single field the automation reads; the role follows from it.

| Status | Role | Notes |
|---|---|---|
| Offer pending | `candidate` | offer shared |
| Offer accepted | `pre_joiner` | pre-joining begins |
| Docs submitted | `pre_joiner` | ID, bank and joining documents in |
| Docs verified | `pre_joiner` | the in-house audit passed |
| Active | `employee` | marked joined on Day 1 |
| Confirmed | `employee` | probation confirmed |
| **Withdrawn** | *none* | declined, offer pulled or no-show |
| **Leaving** | `employee` | 72 hours before the last working day: any stored role is removed |
| **Exited** | *none* | exit closed: any granted role ends too, the account is closed and its sessions cannot be renewed |

Leaving starts 72 hours before the last working day begins in India (the
confirmed day if set, else the proposed one): last working day Friday, stored
role gone from 00:00 IST on Tuesday. The person keeps the `employee` baseline
to finish their handover. The point of the lead time is that anything which
depended on their access breaks while they are still there to hand it over.
A daily job (`/api/cron/pre-exit-roles`) applies it to every open exit, and
opening an exit or moving its last working day applies it at once. Each
removal is in the audit trail with the old role and the number of active
reportees still to reassign. The old role is kept on the account
(`app_metadata.role_before_exit`) and shown on Users & Roles; it is not given
back automatically if the exit is cancelled or moved out, and setting a role
by hand clears that record. A role given back while the exit is still open and
inside the 72 hours is removed again on the next daily run. Break-glass access
does not apply to a leaver.
A stored `manager` is removed like any other role; a leaver still sees their
own reportees on My Team until those reportees are moved to a new manager,
which is why the count is recorded.

Exited is terminal for access: closing an exit removes the stored role, marks
the account ended (`app_metadata.access_ended_at`) and bans it, and the
database gives an ended, banned or exited account no role at all. An import
that sets someone to `exited` does the same, and the daily pre-exit job closes
the account of anyone whose only employee record is `exited`, however it was
set. A Super Admin
can re-open the account from Users & Roles ("Restore access"), for a re-hire or
a mistake; the role is assigned again by hand.

Withdrawn is terminal and reachable from any stage before confirmation. The
record is **kept, never deleted**, so no confirmation trigger can fire for
someone who never joined, and access is off the same day.

`Manager` is not a status: anyone with at least one active reportee holds it,
and loses it when the last one goes. A granted role always outranks the
lifecycle baseline — someone who is both an employee and a PnC Admin is a PnC
Admin.

## Settled

| # | Decision | Outcome | Date |
|---|---|---|---|
| 1 | Who verifies ID documents | **PnC Ops**, in core. The document is uploaded to core, verified there, and sealed into the vault on approval, leaving a completion marker and a masked number behind. PnC Ops therefore needs no vault login. | 2026-10-16 |
| 2 | Where written feedback lives | **Core while the cycle is open, the vault once it closes.** Same mechanism as #1. `logged_function` is a real vault read, but only after sealing. | 2026-10-16 |
| 3 | Candidate access | **A link emailed each time.** A candidate holds no account and is not a Supabase user: every visit to the offer page or the portal starts from a fresh link sent to their email. `sync-person` copies them into the vault from core's record, not from an account. | 2026-11-04 |
| 6 | Withdrawn joiners' documents | **Deleted after a hold period: 90 days after withdrawal, for now.** PnC can change the period in Settings. `purgeWithdrawnDocuments` runs on a schedule, using that setting. | 2026-11-04 |
| 9 | Full document numbers | **Aadhaar is collected. Everyone sees the last four digits only, the rest masked (`XXXX XXXX 1234`).** Only Super Admin, PnC Admin, Fin Admin and Fin Ops can see a full number, and never without a reason: the eye icon shows a notice that the view is logged under the DPDP Act, and asks for one. Super Admin, PnC Admin and Fin Admin then see the number straight away. Fin Ops sends a request instead, which PnC Admin or Fin Admin approves or refuses, with a reason; an approval is good for one view. Every view, request, approval and refusal is logged: who, when and why. Until that is built, the full number is readable only through `read_identity_number` (Super Admin, PnC Admin, Fin Admin, Fin Ops; Exec View refused). | 2026-11-04 |
| 4 | Signing | **Signed on the platform; Form 11 uploaded.** The offer and the agreement are signed in the candidate portal: the candidate draws a signature or uploads an image of one, and the server records the time, network address and user agent. EPF Form 11 is signed on paper and uploaded. | 2026-11-11 |
| 5 | Account creation | **ELC creates the Google Workspace account; Slack is recorded.** The platform creates the Workspace account and sends the login details (#152), with a manual path for when that fails. Slack accounts stay manual, and the platform records who made them. Every step is audit-logged with who did it (the system, or a person by name and email) and when. How the login details are sent still has to be squared with onboarding decisions B and D, which keep credential emails manual (`docs/onboarding-decisions.md`). | 2026-11-11 |
| 8 | Group count | **Seven:** Owner, PnC, Finance, Leadership, Platform, Line, Lifecycle, as the matrix and the code already have. The source document's "six" was a miscount. | 2026-11-11 |
| 10 | Who may see a colleague's work email | **Every staff member.** `public.directory` returns the work email on every row a staff session reads, instead of only the caller's own, their manager's and their reports'. The reason is that the same address is already in the Google Workspace address book and in Slack, so withholding it in ELC bought nothing and left blanks on My Team. The work address only: personal email, phone, ID numbers, bank details, salary and feedback are untouched, and the view is still shut to anyone who is not staff. | 2026-12-21 |

#1 and #2 were answered the same way, and became one mechanism — see
`src/lib/vault/sealing.ts`.

### Still open

Carried from the source document, plus one found while encoding it. None of
these blocks the role model or the vault build.

| # | Question | Why it matters |
|---|---|---|
| 7 | **Per-type rules** — document checklist, PF/EPF applicability and confirmation offset per employee type. | P&C to answer |

## Migration from the previous roles

The old model had ten roles with a different vocabulary. The mapping errs
towards **less** access: where a role splits, everyone lands on the lower half
and Super Admin promotes the few who need more.

| Was | Becomes | Why |
|---|---|---|
| Super Admin | `super_admin` | |
| Admin | `platform_admin` | closest match: core accounts, templates, automation. **Confirmed 2026-11-11.** It removes their PnC powers; anyone who still needs them is granted a PnC role one by one in Users & Roles. |
| PnC | `pnc_ops` | not `pnc_admin`: that would hand salary sight to everyone who had PnC |
| Finance | `fin_ops` | not `fin_admin`: view before edit |
| Manager | `manager` | then re-derived from the reporting line |
| Program, Operations, Viewer, Member | `employee` | no equivalent in v1 |
| Employee | `employee` | |

No vault access is granted by this migration. Vault membership is a separate
invite into a separate project, per the rule that a role changed in core grants
nothing there.
