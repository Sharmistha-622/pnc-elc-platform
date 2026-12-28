import type { SupabaseClient } from '@supabase/supabase-js'

import { departmentIdByName } from '@/lib/org/teamTree'

// ============================================================================
// Writing a department onto the employee record
// ----------------------------------------------------------------------------
// SERVER ONLY, and deliberately not a 'use server' file: it writes with the
// service-role client the caller passes in, so callers check who may set a
// department first (`updateUserAllocations`, `createUserWithRole`).
//
// The service-role client because the directory is `general: edit` for PnC
// only: a Platform Admin's session would be refused by the database, and an
// update refused by RLS changes zero rows without an error.
// ============================================================================

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type DepartmentSyncResult = { ok: true } | { ok: false; error: string }

/** The email as a LIKE pattern that matches only itself, ignoring case. */
function exactPattern(email: string): string {
  return email.replace(/[\\%_]/g, (c) => `\\${c}`)
}

/**
 * Sets the department on the employee record with this email, or with this
 * id when it is an employee id. `team` takes the department's name (null for
 * none), which is what every screen reads (`departmentOf`); `department_id`
 * points at `public.departments` (which is also how sub-teams and the team
 * chart place people).
 *
 * When the caller already knows `departmentId` (e.g. the team-tree picker in
 * Users & Roles), it is written directly. When `departmentId` is omitted, the
 * id is resolved from `public.departments` by name (`departmentIdByName`), or
 * cleared to null when unassigning (`None` / null). Clearing a department also
 * nulls the legacy `team_id` column so `departmentOf()` does not fall back to
 * a stale `teams` join.
 *
 * A caller that passes neither `department` nor `departmentId` leaves both
 * columns untouched: a save that only changes the designation does not move
 * the person, and so does not move their reporting line either.
 *
 * The records are found first, by exact email (ignoring case) or by id, and
 * then updated by id: an email is never read as a pattern or as filter syntax.
 *
 * Succeeds without a change when there is no employee record to update.
 */
export async function syncEmployeeDepartment(
  admin: SupabaseClient,
  target: {
    email: string
    employeeId?: string | null
    /** Omit to leave the person in the department they are in. */
    department?: string | null
    departmentId?: string | null
    /**
     * Anything else to set on the same record in the same write: the
     * designation and the seniority level come through here, so a save that
     * changes several things is one update and not three.
     */
    fields?: Record<string, unknown>
  },
): Promise<DepartmentSyncResult> {
  const email = target.email.trim().toLowerCase()
  const department = target.department && target.department !== 'None' ? target.department.trim() : null

  try {
    let resolvedDepartmentId: string | null | undefined
    if (target.departmentId !== undefined) {
      resolvedDepartmentId = target.departmentId
    } else if (target.department === undefined) {
      resolvedDepartmentId = undefined
    } else if (department) {
      const { data: deptRows, error: deptError } = await admin.from('departments').select('id, name')
      if (deptError) {
        console.error('Employee department lookup failed', { code: (deptError as { code?: string }).code ?? null })
        return { ok: false, error: 'The employee record could not be updated.' }
      }
      const idFor = departmentIdByName(
        ((deptRows ?? []) as { id: string; name: string }[]).map((d) => ({
          id: d.id,
          name: d.name,
          parentId: null,
        })),
      )
      resolvedDepartmentId = idFor(department)
    } else {
      resolvedDepartmentId = null
    }

    const ids = await employeeIdsFor(admin, email, target.employeeId)
    if (ids === null) return { ok: false, error: 'The employee record could not be updated.' }
    if (ids.length === 0) return { ok: true }

    const { error } = await admin
      .from('employees')
      .update({
        ...(target.department === undefined
          ? {}
          : { team: department, ...(department === null ? { team_id: null } : {}) }),
        ...(resolvedDepartmentId === undefined ? {} : { department_id: resolvedDepartmentId }),
        ...(target.fields ?? {}),
        updated_at: new Date().toISOString(),
      })
      .in('id', ids)
    if (error) {
      console.error('Employee department sync failed', { code: (error as { code?: string }).code ?? null })
      return { ok: false, error: 'The employee record could not be updated.' }
    }
    return { ok: true }
  } catch {
    console.error('Employee department sync failed')
    return { ok: false, error: 'The employee record could not be updated.' }
  }
}

/**
 * The employee records for this person: every row with that email, plus the
 * id itself when the caller was given an employee id rather than an account
 * id. Null when the lookup failed, which is not the same as nobody matching.
 */
async function employeeIdsFor(
  admin: SupabaseClient,
  email: string,
  employeeId?: string | null,
): Promise<string[] | null> {
  const { data, error } = await admin.from('employees').select('id').ilike('email', exactPattern(email))
  if (error) {
    console.error('Employee lookup failed', { code: (error as { code?: string }).code ?? null })
    return null
  }
  const ids = new Set(((data ?? []) as { id: string }[]).map((r) => r.id))
  if (employeeId && UUID.test(employeeId)) ids.add(employeeId)
  return [...ids]
}

/**
 * The general fields an allocation change can diff against, read with the
 * service-role client the caller already holds.
 *
 * `available` is false when the database predates the migration that added a
 * column (`42703`, or PostgREST's `PGRST204`). The caller then has nothing to
 * compare against and should not pretend the field is unchanged; the write
 * itself will say so plainly.
 */
export async function readEmployeeGeneralFields(
  admin: SupabaseClient,
  email: string,
  employeeId?: string | null,
): Promise<{ available: boolean; designation: string | null; seniorityLevelId: string | null }> {
  const unavailable = { available: false, designation: null, seniorityLevelId: null }
  try {
    const ids = await employeeIdsFor(admin, email, employeeId)
    if (!ids || ids.length === 0) return unavailable

    const { data, error } = await admin
      .from('employees')
      .select('designation, seniority_level_id')
      .in('id', ids)
      .limit(1)
    if (error || !data || data.length === 0) {
      if (error) console.error('Employee fields unavailable', { code: (error as { code?: string }).code ?? null })
      return unavailable
    }
    const row = data[0] as { designation: string | null; seniority_level_id: string | null }
    return {
      available: true,
      designation: row.designation ?? null,
      seniorityLevelId: row.seniority_level_id ?? null,
    }
  } catch {
    console.error('Employee fields unavailable')
    return unavailable
  }
}
