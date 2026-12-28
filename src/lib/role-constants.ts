// ============================================================================
// Role constants — the bridge from RBAC v1 to route and feature gating.
// ----------------------------------------------------------------------------
// The roles themselves live in `src/lib/rbac/roles.ts`. This file maps them
// onto the features and routes the app is built from, and carries the legacy
// role names forward until every stored role has been migrated.
// ============================================================================

import {
  ROLES,
  ROLE_CODES,
  canImpersonate as canImpersonateRole,
  grantableRoles,
  isRoleCode,
  type RoleCode,
} from "@/lib/rbac/roles";

export type { RoleCode };

/**
 * The role type the app passes around.
 *
 * This is now the RBAC v1 code, not the old display name. `LEGACY_ROLE_MAP`
 * converts anything still stored in the old vocabulary.
 */
export type UserRole = RoleCode;

export type UserTeam = string;

/** Display name for a role, from the single source of truth. */
export function roleLabel(role: UserRole | null | undefined): string {
  return role ? ROLES[role].label : "No role";
}

/**
 * The previous ten-role vocabulary, mapped onto RBAC v1.
 *
 * Where a role splits, the mapping errs towards **less** access: everyone with
 * `PnC` becomes `pnc_ops` rather than `pnc_admin`, because the latter can see
 * salary. Super Admin promotes the few who need more. `Admin` has no clean
 * equivalent and lands on `platform_admin`, which removes its PnC powers —
 * flagged for confirmation in docs/rbac.md.
 */
export const LEGACY_ROLE_MAP: Record<string, RoleCode> = {
  "Super Admin": "super_admin",
  Admin: "platform_admin",
  PnC: "pnc_ops",
  Finance: "fin_ops",
  Manager: "manager",
  Program: "employee",
  Operations: "employee",
  Viewer: "employee",
  Member: "employee",
  Employee: "employee",
};

/** Accepts a v1 code or a legacy display name, and returns a code. */
export function normalizeRole(value: unknown): RoleCode | null {
  if (isRoleCode(value)) return value;
  if (typeof value === "string" && value in LEGACY_ROLE_MAP) return LEGACY_ROLE_MAP[value];
  return null;
}

/**
 * The role an authenticated user with no role of their own falls back to.
 *
 * Only ever applied to a user who is signed in. An anonymous visitor resolves
 * to `null`, which every check treats as deny.
 */
export const DEFAULT_ROLE: UserRole = "employee";

export const ROLE_HIERARCHY: Record<UserRole, number> = Object.fromEntries(
  ROLE_CODES.map((code) => [code, ROLES[code].rank])
) as Record<UserRole, number>;

export const canImpersonate = canImpersonateRole;

/** Roles the actor may offer in a picker. Lifecycle roles are never listed. */
export function assignableRoles(actor: UserRole | null): UserRole[] {
  return grantableRoles(actor);
}

/**
 * @deprecated Prefer dynamic departments from `/api/departments` or `getDepartments()`.
 * Kept as static offline fallback.
 */
export const ASSIGNABLE_TEAMS = [
  "CEO's Office",
  "Engineering",
  "Operations",
  "Design",
  "Finance",
  "PnC",
  "None",
] as const;


export type Feature =
  | "dashboard"
  | "self"
  | "myTeam"
  | "orgChart"
  | "employees"
  | "onboarding"
  | "offers"
  | "letters"
  | "lettersEdit"
  | "confirmations"
  | "confirmationsInitiate"
  | "appraisals"
  | "reviews"
  | "offboarding"
  | "reports"
  | "dataManagement"
  | "masterData"
  | "teamStructure"
  | "seniorityLevels"
  | "connectorConsent"
  | "platformConfig"
  | "manageUsers"
  | "privacy"
  | "privacyEdit"
  | "privacyCases"
  | "myPrivacy";

/**
 * Everyone who belongs in the signed-in shell at all.
 *
 * `candidate` and `pre_joiner` are deliberately absent from every list below.
 * They reach the platform through the token portal at `/onboarding/[token]`,
 * never the dashboard — `role-constants.test.ts` asserts that no feature ever
 * names them, and `middleware.ts` sends them to `/portal-notice` if they
 * arrive signed in.
 */
const STAFF: UserRole[] = [
  "super_admin",
  "pnc_admin",
  "pnc_ops",
  "fin_admin",
  "fin_ops",
  "exec_view",
  "platform_admin",
  "platform_ops",
  "manager",
  "employee",
];

/**
 * Which roles reach which feature.
 *
 * Derived from the matrix rather than invented: PnC Ops runs the pipeline
 * daily, Fin Admin and Fin Ops need the employee directory for payroll, Exec
 * View reads cycles, and the platform roles maintain templates and automation
 * without seeing anyone's data.
 */
export const FEATURE_ACCESS: Record<Feature, UserRole[]> = {
  // The shell itself. Separating it from the screens inside is what lets a
  // portal-only role be refused the dashboard without being refused a session.
  dashboard: STAFF,
  // Own profile, own assigned forms, the changelog. Scoped by the data layer
  // (`getMyProfileData`, `getMyForms`), not by the route.
  self: STAFF,
  // All staff, `employee` included. `manager` is meant to follow from the
  // reporting line, but nothing assigns it yet (`deriveRole` in
  // rbac/lifecycle.ts is never called, and it cannot be granted by hand), so
  // most line managers are stored as `employee`. The page lists only the
  // viewer's own reportees (`getMyProfileData`), and the sidebar drops the
  // link for someone with none (`visibleSections`' `hasReports`).
  myTeam: STAFF,
  // The whole organisation's team chart: everyone's name, designation, team
  // and work email. Org-wide general access, so only the two roles who run
  // the people side of the organisation; My Team covers a line manager's own
  // reporting line.
  orgChart: ["super_admin", "pnc_admin"],
  // The org-wide directory. `manager` is NOT here: the matrix scopes their
  // general access to their own team, and that is what My Team shows. The
  // directory loads everyone, and links on to profiles and ID documents.
  employees: ["super_admin", "pnc_admin", "pnc_ops", "fin_admin", "fin_ops", "exec_view"],
  // `manager` is NOT here either. Every candidate screen carries the CTC and
  // the salary annexure, and a manager's salary access is `none`. What a
  // manager needs — who is joining their team, and when — is general data and
  // belongs on My Team, not behind the whole pipeline.
  onboarding: ["super_admin", "pnc_admin", "pnc_ops", "fin_admin"],
  // Creating a candidate: the form takes the CTC, so this is salary work.
  // PnC Admin "enters the CTC on every offer"; PnC Ops (salary: none) runs the
  // rest of the pipeline but does not make offers.
  offers: ["super_admin", "pnc_admin"],
  // Split out of `onboarding` deliberately: drafting letters is not running
  // the pipeline. Every issued letter quotes a CTC, so only roles that may
  // read salary are here — which leaves PnC Ops out (salary: none), and the
  // templates and signatories are configuration they hold no access to either.
  letters: ["super_admin", "pnc_admin", "fin_admin"],
  // Drafting templates, issuing letters and naming signatories is P&C's. Fin
  // Admin reads letters; it does not write them. No route of its own: the
  // write handlers and actions check it, and it matches the "pnc write"
  // policies on the letter tables in 202610241000_lockdown_rls.sql.
  lettersEdit: ["super_admin", "pnc_admin"],
  // Reading the confirmation pipeline. Exec View is here to see it; it is a
  // read-only role and cannot start one (`confirmationsInitiate`).
  confirmations: ["super_admin", "pnc_admin", "pnc_ops", "exec_view", "manager"],
  // Starting a confirmation: the people who run probation, not those who
  // only review it.
  confirmationsInitiate: ["super_admin", "pnc_admin", "pnc_ops", "manager"],
  appraisals: ["super_admin", "pnc_admin", "fin_admin", "exec_view", "manager"],
  // The review-cycle dashboard: every confirmation and appraisal in flight,
  // org-wide. The people who run it (PnC Admin, PnC Ops) and leadership.
  // `manager` is NOT here: a line manager works their own reports' reviews
  // from My Reviews (`self`), scoped by the reporting line, because most
  // managers hold `employee`. Fin Admin's performance access is outcomes
  // only, and the dashboard is a working screen, not an outcome report.
  reviews: ["super_admin", "pnc_admin", "pnc_ops", "exec_view"],
  // Fin Admin is here for full-and-final settlement. `manager` is NOT: the
  // screen loads every case in the organisation (`getAllOffboardingCases`),
  // with no team filter to scope it to their own reports.
  offboarding: ["super_admin", "pnc_admin", "pnc_ops", "fin_admin"],
  // Org-wide aggregates: full headcount, every manager decision, email
  // delivery logs. Exec View is the role this screen exists for. PnC Ops is
  // out because the confirmation rows carry decisions, and their access to
  // performance is `status_only`.
  reports: ["super_admin", "pnc_admin", "fin_admin", "exec_view"],
  // Templates and automation: the platform roles' job, and nothing sensitive.
  dataManagement: ["super_admin", "platform_admin", "platform_ops", "pnc_admin"],
  // Changing the lookup lists — departments, campuses, locations, employment
  // types. Narrower than the screen: Platform Ops holds `config: view`.
  // Matches the "data management writes" policy in 202610241000_lockdown_rls.sql.
  // No route of its own; the lookup APIs' POST and PATCH check it.
  masterData: ["super_admin", "pnc_admin", "platform_admin"],
  // Shaping the organisation itself: creating a sub-team, and moving a person
  // from one team to another. Narrower than `masterData` on purpose — Platform
  // Admin maintains the lookup lists (a department's name, description and
  // archived flag) but does not decide who reports into which part of the
  // organisation, which is the people side of the house. The two roles here
  // are the ones the matrix gives `general: edit` across the organisation.
  // No route of its own: the departments API and the allocation action check
  // it, and `departments_parent_roles` in 202612251000_team_structure_writes.sql
  // holds the same line in the database for `departments.parent_id`.
  teamStructure: ["super_admin", "pnc_admin"],
  // The seniority levels: the list itself, and the level and designation on
  // a person. Not `masterData`, although it is a lookup list: departments,
  // campuses and employment types are reference data the platform team
  // maintains, while how senior someone is counted — and what their job title
  // says — is the people side of the house. Matches the "people roles write"
  // policy on `seniority_levels` in 202612251100_seniority_levels.sql.
  // Reading the list is open to all staff, through `/api/seniority-levels`.
  //
  // An org seniority level, for decision rights. NOT a pay band: nothing
  // salary-linked is held in core.
  seniorityLevels: ["super_admin", "pnc_admin"],
  // The OAuth consent screen (`/oauth/consent`), where a person approves an
  // external client — Claude's org-directory connector — to act as them.
  // Every staff role, because every staff member may connect it; the screen
  // itself refuses anyone whose employee record is not active. It is mapped
  // ONLY so that an unmapped page does not fail open: `canAccessRoute` lets
  // any session reach a page with no entry, and a candidate holding a portal
  // session must never reach the screen that mints a token.
  connectorConsent: STAFF,
  // Confirmation windows, appraisal cycles and peer-feedback rules are P&C's
  // own process, so PnC Admin reaches the screen. They reach it READ-ONLY:
  // `ROLES.pnc_admin.access.config` is `view`, and the settings server actions
  // enforce that with `canWrite(role, 'config')`. Route access is not edit
  // access.
  platformConfig: ["super_admin", "platform_admin", "pnc_admin"],
  // Super Admin grants every role. Platform Admin reaches the screen to manage
  // core accounts, and `canGrantRole` refuses it everything but Platform Ops.
  // PnC Admin and Fin Admin reach it to staff their own group: `canGrantRole`
  // limits them to the PnC and the Finance roles respectively.
  manageUsers: ["super_admin", "platform_admin", "pnc_admin", "fin_admin"],
  // DPDP & Privacy settings and the compliance checker: configuration and
  // counts, never anyone's personal data. Platform Admin and Exec View read
  // it (the matrix gives them `privacy: view, settings only`); editing is
  // `privacyEdit`. PnC Admin edits here although it is view-only on
  // `platformConfig`: privacy is P&C's process (src/lib/dpdp/access.ts).
  privacy: ["super_admin", "pnc_admin", "platform_admin", "exec_view"],
  // Changing a DPDP & Privacy setting. No route of its own; every write in
  // src/lib/dpdp/settings checks it, and it matches the "privacy editors"
  // policies in 202611071010_dpdp_settings.sql. The retention mode switch is
  // narrower still: Super Admin only.
  privacyEdit: ["super_admin", "pnc_admin"],
  // Rights requests, incidents and legal holds. These hold people's personal
  // data, so only the two roles that answer for it.
  privacyCases: ["super_admin", "pnc_admin"],
  // My Privacy: every staff member, for their own data only. Scoped by the
  // data layer (`current_employee_id()`), not by the route.
  myPrivacy: STAFF,
};

/**
 * Route prefix to feature. Matched longest-prefix-first, so a specific entry
 * always beats the general one it sits under.
 *
 * Every dashboard route is named here. A route left out falls through to the
 * "no match means allow" branch in `canAccessRoute`, which is how `/audit`,
 * `/reports`, `/offboarding`, `/my-team`, `/my-forms` and `/profile` were
 * reachable by every signed-in user, `candidate` included.
 *
 * The letter and onboarding screens live under `/manage/` for navigation
 * reasons but belong to the onboarding side of the house: P&C draft the offer
 * letters, so gating them as "manage users" would lock out the people who use
 * them.
 */
const ROUTE_FEATURE: [string, Feature][] = [
  // The shell. "/" matches only itself — every deeper path has a longer entry
  // or none, so this never shadows anything.
  ["/", "dashboard"],

  // Self-scoped screens. Reachable by all staff; the query decides what is in
  // them, not the gate.
  ["/profile", "self"],
  ["/my-forms", "self"],
  // Your own reviews, and your direct reports'. Scoped by the data layer
  // (`getMyReviews`, `getCycleDetail`), like My Forms.
  ["/my-reviews", "self"],
  ["/changelog", "self"],
  // A nominated peer is usually an ordinary employee, so this cannot sit
  // behind `confirmations`, which excludes them.
  ["/feedback", "self"],

  ["/my-team", "myTeam"],
  // Read-only org-directory MCP connector (#258): bearer-authenticated staff
  // only; active employee status is checked in the handler and rate-limit RPC.
  ["/api/mcp", "myTeam"],
  ["/oauth/consent", "connectorConsent"],
  ["/org-chart", "orgChart"],

  ["/employees", "employees"],
  // API routes carry the same feature gate as the screens they serve. Without
  // these, an authenticated Viewer was blocked from /employees but could still
  // read /api/employees directly.
  ["/api/employees", "employees"],

  ["/onboarding", "onboarding"],
  ["/api/onboarding", "onboarding"],
  ["/manage/onboarding", "onboarding"],
  ["/onboarding/candidate/new", "offers"],
  ["/manage/onboarding/new", "offers"],

  ["/manage/letter-templates", "letters"],
  ["/manage/letters", "letters"],
  ["/manage/signatories", "letters"],
  ["/api/candidate-letters", "letters"],
  ["/api/letter-templates", "letters"],

  ["/confirmations", "confirmations"],
  ["/confirmations/new", "confirmationsInitiate"],
  ["/appraisals", "appraisals"],
  ["/reviews", "reviews"],
  ["/offboarding", "offboarding"],
  ["/reports", "reports"],

  // The screen is gated the same as the API that feeds it.
  ["/audit", "dataManagement"],
  ["/api/audit", "dataManagement"],
  ["/data-management", "dataManagement"],
  // A bare redirect to /data-management. Gated like its destination, or the
  // old link would deny the very people who can follow it.
  ["/manage/data-management", "dataManagement"],

  ["/manage/settings", "platformConfig"],
  // Longer than /manage/settings, so it wins there; its own layout gates it.
  ["/manage/settings/dpdp", "privacy"],
  ["/manage/privacy", "privacyCases"],
  ["/my-privacy", "myPrivacy"],
  ["/manage/emails", "platformConfig"],

  // Lookup lists every form in the app reads (departments, campuses, ...).
  // Reading them is open to staff; their POST and PATCH handlers check
  // `masterData` themselves, since a prefix cannot tell methods apart.
  ["/api/departments", "self"],
  // Who a head of department would claim: read with the right to set one.
  ["/api/departments/hod-preview", "teamStructure"],
  ["/api/campuses", "self"],
  ["/api/locations", "self"],
  ["/api/employment-types", "self"],
  // The seniority levels. Read by every staff screen that shows how senior a
  // colleague is; its POST and PATCH check `seniorityLevels` themselves.
  ["/api/seniority-levels", "self"],
  // Asset allocation for a joiner, called from the onboarding screens.
  ["/api/integrations", "onboarding"],

  // The shadcn component gallery. Not linked from the nav; platform-only.
  ["/components", "manageUsers"],
  ["/manage", "manageUsers"],
];

export function canAccessRoute(role: UserRole | null | undefined, url: string): boolean {
  // No role means no session. Deny rather than falling back to a default,
  // so an unauthenticated caller is never treated as an ordinary Employee.
  if (!role) return false;
  const matches = ROUTE_FEATURE.filter(([p]) => url === p || url.startsWith(p + "/"));
  // Screens fail open — a page with no entry is reachable by staff, and
  // `sidebar-nav.test.ts` stops the nav pointing at one. An API route fails
  // CLOSED: a handler nobody mapped is a handler nobody reviewed, and it
  // answers to every session, a candidate's included. The public ones
  // (`/api/onboarding/token/`, `/api/cron/`) never reach this check.
  if (matches.length === 0) return !url.startsWith("/api/");
  const [, feature] = matches.reduce((best, cur) => (cur[0].length > best[0].length ? cur : best));
  return FEATURE_ACCESS[feature].includes(role);
}

/**
 * True when the role has no business in the signed-in shell at all.
 *
 * A candidate or pre-joiner can hold a Supabase session — they sign in to the
 * token portal — so refusing them `/` is not enough on its own: the ordinary
 * denial path redirects to `/`, which would loop. `middleware.ts` sends them
 * to `/portal-notice` instead.
 */
export function isPortalOnlyRole(role: UserRole | null | undefined): boolean {
  return !!role && !FEATURE_ACCESS.dashboard.includes(role);
}
