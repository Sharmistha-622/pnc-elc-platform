import { createAdminSupabaseClient } from '@/lib/supabase/admin'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { normalizeRole, type UserRole } from '@/lib/role-constants'
import { accessEndedAt, roleBeforeExit } from '@/lib/rbac/lifecycle'
import { IMMUTABLE_SUPER_ADMIN_EMAILS } from '@/lib/rbac/resolveRole'

export type UserRow = {
  id: string
  email: string
  name: string
  role: UserRole | null
  team?: string | null
  /** The person's job title, when the database has the column. */
  designation?: string | null
  /** The seniority level they hold, as a `seniority_levels` id. */
  seniorityLevelId?: string | null
  status?: string | null
  created_at?: string | null
  last_active_at?: string | null
  avatar?: string | null
  /** The stored role removed ahead of an exit, while no role has been set by hand since. */
  roleBeforeExit?: UserRole | null
}

// Postgres "undefined column", and PostgREST's "column not in the schema
// cache". A database that predates a migration answers with one of these.
const MISSING_COLUMN = new Set(['42703', 'PGRST204'])

const EMPLOYEE_COLUMNS = 'id, name, email, team, designation, seniority_level_id, status, created_at'
const LEGACY_EMPLOYEE_COLUMNS = 'id, name, email, team, status, created_at'

interface EmployeeRosterRow {
  id: string
  name: string | null
  email: string | null
  team: string | null
  designation?: string | null
  seniority_level_id?: string | null
  status: string | null
  created_at: string | null
}

/**
 * The directory roster. Falls back to the columns every database has when
 * the designation or the seniority level is not there yet, so the screen
 * still lists everybody instead of emptying itself.
 */
async function listEmployees(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
): Promise<EmployeeRosterRow[]> {
  const current = await supabase.from('employees').select(EMPLOYEE_COLUMNS).order('name', { ascending: true })
  if (!current.error) return (current.data ?? []) as unknown as EmployeeRosterRow[]
  if (!MISSING_COLUMN.has((current.error as { code?: string }).code ?? '')) throw current.error

  const legacy = await supabase.from('employees').select(LEGACY_EMPLOYEE_COLUMNS).order('name', { ascending: true })
  if (legacy.error) throw legacy.error
  return (legacy.data ?? []) as unknown as EmployeeRosterRow[]
}

export async function listUsersWithRoles(): Promise<UserRow[]> {
  const admin = createAdminSupabaseClient()
  let authUsers: UserRow[] = []

  if (admin) {
    try {
      const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 200 })
      if (!error && data && data.users.length > 0) {
        authUsers = data.users.map((u) => ({
          id: u.id,
          email: u.email ?? '',
          name: (u.user_metadata?.full_name as string) ?? (u.user_metadata?.name as string) ?? '',
          // Roles stored before RBAC v1 are display names; normalize so the
          // directory never shows a role the rest of the app cannot read.
          role: (u.email && IMMUTABLE_SUPER_ADMIN_EMAILS.includes(u.email.toLowerCase()))
            ? ('super_admin' as UserRole)
            : normalizeRole(u.app_metadata?.role),
          team: (u.user_metadata?.team as string) ?? null,
          status: accessEndedAt(u.app_metadata) ? 'access ended' : u.confirmed_at ? 'active' : 'invited',
          created_at: u.created_at,
          last_active_at: u.last_sign_in_at,
          avatar: (u.user_metadata?.avatar_url as string) ?? (u.user_metadata?.picture as string) ?? null,
          roleBeforeExit: accessEndedAt(u.app_metadata) ? null : normalizeRole(roleBeforeExit(u.app_metadata)),
        }))
      }
    } catch (err) {
      console.warn('Auth admin listUsers failed, falling back to directory roster:', err)
    }
  }

  // Fetch employees to enrich team info and incorporate directory roster
  try {
    const supabase = await createServerSupabaseClient()
    const employees = await listEmployees(supabase)

    const employeeMap = new Map<string, EmployeeRosterRow>()
    employees.forEach((e) => {
      if (e.email) employeeMap.set(e.email.toLowerCase(), e)
    })

    // Enrich auth users with team and profile info from employees table
    authUsers.forEach((u) => {
      const emp = employeeMap.get(u.email.toLowerCase())
      if (emp) {
        if (!u.team || u.team === 'None') u.team = emp.team || 'None'
        if (!u.name && emp.name) u.name = emp.name
        u.designation = emp.designation ?? null
        u.seniorityLevelId = emp.seniority_level_id ?? null
      }
    })

    // There used to be a hardcoded "default staff" list merged in here, with
    // two named people and the roles they were assumed to hold. The screen
    // that grants roles must show the roles people actually hold, so only
    // auth users and the directory are listed.
    const existingEmails = new Set(authUsers.map((u) => u.email.toLowerCase()))

    // Include directory employees who do not have an auth user yet
    const mappedEmployees: UserRow[] = employees
      .filter((e) => e.email && !existingEmails.has(e.email.toLowerCase()))
      .map((e) => ({
        id: e.id,
        email: e.email ?? '',
        name: e.name ?? '',
        role: 'employee' as UserRole,
        team: e.team || 'None',
        designation: e.designation ?? null,
        seniorityLevelId: e.seniority_level_id ?? null,
        status: e.status || 'active',
        created_at: e.created_at || null,
      }))

    return [...authUsers, ...mappedEmployees]
  } catch (err) {
    console.error('Error fetching employees roster:', err)
    return authUsers
  }
}
