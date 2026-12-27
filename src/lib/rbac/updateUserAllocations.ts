'use server'

import { revalidatePath } from 'next/cache'
import { randomUUID } from 'crypto'
import { createAdminSupabaseClient } from '@/lib/supabase/admin'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { logWriter } from '@/lib/logs/writer'
import { IMMUTABLE_SUPER_ADMIN_EMAILS } from '@/lib/rbac/getCurrentUserRole'
import { DEFAULT_ROLE, normalizeRole, type UserRole } from '@/lib/role-constants'
import { recordAuditEvent } from '@/lib/audit/service'
import { canGrantRole, canSetDepartment, isRoleCode } from '@/lib/rbac/roles'
import { guard } from '@/lib/rbac/guard'
import { breakGlassCaller } from '@/lib/rbac/breakGlassAccess'
import { BREAK_GLASS_REFUSALS, canBreakGlassChange } from '@/lib/rbac/breakGlass'
import { CLEARED_PRE_EXIT_MARKERS } from '@/lib/rbac/lifecycle'
import { readEmployeeGeneralFields, syncEmployeeDepartment } from '@/lib/employees/syncDepartment'

const GRANT_REFUSALS: Record<string, string> = {
  role_is_automatic:
    'That role is assigned by the joiner lifecycle or the reporting line and cannot be set by hand.',
  only_super_admin_may_grant: 'Only a Super Admin can grant this role.',
  platform_admin_may_grant_platform_ops_only:
    'Platform Admin can grant Platform Ops only, and can never grant access to sensitive data.',
  may_grant_own_group_roles_only:
    'PnC Admin can grant PnC Admin and PnC Ops only; Fin Admin can grant Fin Admin and Fin Ops only.',
  owner_role_is_not_grantable: 'The owner role cannot be granted in the app.',
  cannot_change_own_role: "You can't change your own role.",
}

export interface UpdateAllocationsInput {
  targetUserId: string
  /** Ignored: the target's email is looked up from `targetUserId`. */
  targetEmail: string
  targetName?: string
  newRole: UserRole
  /** Omit to keep the department the target has now. */
  newTeam?: string
  /**
   * The team to move the person into, as a `public.departments` id. This is
   * how a sub-team is chosen, because only an id says which one is meant.
   * Sending it needs `teamStructure` (Super Admin and PnC Admin), which is
   * narrower than the `manageUsers` gate on this action: Platform Admin
   * maintains the lookup list but does not reshape the organisation. Null
   * moves the person out of every team; omit it to leave `newTeam` in charge.
   */
  newDepartmentId?: string | null
  /**
   * The person's job title. Omit to leave it as it is; an empty string or
   * null clears it. Needs `seniorityLevels`, like the level below: both say
   * what someone does and how senior they are, and both are P&C's.
   */
  newDesignation?: string | null
  /**
   * The person's seniority level, as a `public.seniority_levels` id, or null
   * for none. An ORG level for decision rights — never a pay band, and never
   * anything a salary is computed from.
   */
  newSeniorityLevelId?: string | null
  /** Ignored: the target's current role is looked up from `targetUserId`. */
  currentRole?: UserRole | null
  /** Ignored: the target's current team is looked up from `targetUserId`. */
  currentTeam?: string | null
  reason?: string
}

function isValidUuid(id?: string | null): boolean {
  if (!id) return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}

/**
 * The target as the server knows it.
 *
 * The users screen lists auth accounts and, beneath them, directory employees
 * who have never signed in, so `targetUserId` is either an auth user id or an
 * employee id. Whichever it is, the email, current role and current team come
 * from the records here. The browser's copies of them are what made it
 * possible to claim a Super Admin was a plain employee and take the role
 * away, or to name one account and change another.
 */
async function lookUpTarget(
  admin: NonNullable<ReturnType<typeof createAdminSupabaseClient>>,
  targetUserId: string
) {
  const supabase = await createServerSupabaseClient()

  let authUser: any = null
  if (isValidUuid(targetUserId)) {
    const { data } = await admin.auth.admin.getUserById(targetUserId)
    authUser = data?.user ?? null
  }

  let employee: { id: string; email: string | null; team: string | null } | null = null
  if (authUser?.email) {
    const escaped = String(authUser.email).replace(/[\\%_]/g, '\\$&')
    const { data } = await supabase.from('employees').select('id, email, team').ilike('email', escaped).limit(1)
    employee = data?.[0] ?? null
  } else if (isValidUuid(targetUserId)) {
    const { data } = await supabase
      .from('employees')
      .select('id, email, team')
      .eq('id', targetUserId)
      .maybeSingle()
    employee = data ?? null
  }

  const email = String(authUser?.email ?? employee?.email ?? '').trim().toLowerCase()
  if (!email) return null

  // A directory employee may still have an auth account under their email.
  if (!authUser) {
    const { data: userList } = await admin.auth.admin.listUsers({ page: 1, perPage: 100 })
    authUser = userList?.users?.find((u) => u.email?.toLowerCase() === email) ?? null
  }

  const role: UserRole = IMMUTABLE_SUPER_ADMIN_EMAILS.includes(email)
    ? 'super_admin'
    : (normalizeRole(authUser?.app_metadata?.role) ?? DEFAULT_ROLE)
  // The same precedence the users screen shows: the account's team, then the
  // directory's.
  const accountTeam = authUser?.user_metadata?.team as string | undefined
  const team = accountTeam && accountTeam !== 'None' ? accountTeam : employee?.team || 'None'

  return { authUser, email, role, team }
}

/**
 * Why the ordinary grant rules refuse this change, or null when they allow it.
 * Exactly the checks this action has always made, gathered so a break-glass
 * account can fall back to its own rules when these refuse.
 */
function ordinaryRefusal(c: {
  callerRole: UserRole
  isSelf: boolean
  isImmutable: boolean
  targetRole: UserRole
  newRole: UserRole
  roleChanged: boolean
  teamChanged: boolean
  targetEmail: string
}): string | null {
  // The grant rules apply to a role change only. A department move with the
  // role left as it is grants nothing, so it is not refused as "changing your
  // own role" — which is what stopped a Super Admin moving their own department.
  if (c.roleChanged) {
    // One authority decides who may grant what. The caller's real role is
    // used, never an emulated one, so impersonating a Super Admin cannot
    // grant like one.
    const decision = canGrantRole(c.callerRole, c.newRole, { isSelf: c.isSelf })
    if (!decision.ok) return GRANT_REFUSALS[decision.reason] ?? 'Not allowed'

    if (c.isImmutable) {
      return `${c.targetEmail} is an immutable Root Super Admin. Role cannot be modified.`
    }
  }

  if (c.teamChanged && !canSetDepartment(c.callerRole)) {
    return 'Your role can change a user’s role, not their department.'
  }

  // Changing anything about a person — role or department — needs authority
  // over the role they hold now, so a Platform Admin cannot move a PnC Admin
  // either. Super Admin is the owner role and never grantable, so that check
  // alone would also refuse a Super Admin moving a Super Admin's department.
  const overCurrent = canGrantRole(c.callerRole, c.targetRole, {})
  const superAdminOverSuperAdmin =
    !overCurrent.ok &&
    overCurrent.reason === 'owner_role_is_not_grantable' &&
    c.callerRole === 'super_admin'
  if (!overCurrent.ok && overCurrent.reason !== 'role_is_automatic' && !superAdminOverSuperAdmin) {
    return 'Only a Super Admin can alter this user’s role.'
  }

  return null
}

/**
 * The names of the seniority levels with these ids, for the audit line. Read
 * on the caller's own session: the list is `staff read`, and the caller has
 * already passed the `seniorityLevels` guard to get here. Ids that are not
 * found are simply absent, which is how a level that has been deleted is
 * told from one that exists.
 */
async function seniorityLevelNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  if (wanted.length === 0) return new Map()
  const supabase = await createServerSupabaseClient()
  const { data, error } = await supabase.from('seniority_levels').select('id, name').in('id', wanted)
  if (error) {
    console.error('seniority level lookup failed', { code: (error as { code?: string }).code ?? null })
    return new Map()
  }
  return new Map(((data ?? []) as { id: string; name: string }[]).map((r) => [r.id, r.name]))
}

export async function updateUserAllocations(input: UpdateAllocationsInput) {
  const { targetUserId, targetName, newRole, newTeam, newDepartmentId, newDesignation, newSeniorityLevelId, reason } =
    input

  // The users screen's own gate, checked on both roles. A break-glass account
  // (src/lib/rbac/breakGlass.ts) passes too while the Super Admin switch is on,
  // whatever role it holds, and is held to the break-glass rules below.
  const allowed = await guard('manageUsers')
  const breakGlass = await breakGlassCaller()
  if (!allowed.ok && !breakGlass) return { success: false, error: allowed.error }
  const caller = allowed.ok ? allowed.caller : breakGlass!

  if (!isRoleCode(newRole)) {
    return { success: false, error: 'Invalid role selected' }
  }

  const admin = createAdminSupabaseClient()
  if (!admin) return { success: false, error: 'Role changes are unavailable: no service-role key.' }

  const target = await lookUpTarget(admin, targetUserId)
  if (!target) return { success: false, error: 'User not found' }

  const cleanTargetEmail = target.email
  const isImmutable = IMMUTABLE_SUPER_ADMIN_EMAILS.includes(cleanTargetEmail)

  // Moving someone by department id is a change to the shape of the
  // organisation, so it is checked on its own, before anything is written and
  // whatever the `manageUsers` gate above allowed. Break-glass does not widen
  // this: an account that holds `teamStructure` passes here anyway, and one
  // that does not has no business nesting teams.
  let movedDepartmentId: string | null | undefined
  let departmentName: string | undefined
  if (newDepartmentId !== undefined) {
    const nesting = await guard('teamStructure')
    if (!nesting.ok) return { success: false, error: nesting.error }

    if (newDepartmentId === null) {
      movedDepartmentId = null
      departmentName = 'None'
    } else {
      const supabase = await createServerSupabaseClient()
      const { data: department } = await supabase
        .from('departments')
        .select('id, name')
        .eq('id', newDepartmentId)
        .maybeSingle()
      const found = department as { id: string; name: string } | null
      if (!found) return { success: false, error: 'That team no longer exists. Reload the page and try again.' }
      movedDepartmentId = found.id
      departmentName = found.name
    }
  }

  const normalizedCurrentTeam = target.team
  // A department name is unique across the table, so comparing names is the
  // same comparison as comparing ids, and the audit trail keeps reading in
  // names the way every other allocation change does.
  const normalizedNewTeam =
    departmentName !== undefined
      ? departmentName
      : newTeam === undefined
        ? normalizedCurrentTeam
        : newTeam || 'None'
  const normalizedCurrentRole = target.role

  const roleChanged = normalizedCurrentRole !== newRole
  const teamChanged = normalizedCurrentTeam !== normalizedNewTeam

  if (!roleChanged && !teamChanged && newDesignation === undefined && newSeniorityLevelId === undefined) {
    return { success: true, message: 'No allocation changes detected' }
  }

  // The ordinary rules first. When they refuse a break-glass account, the
  // break-glass rules decide instead: any role but Super Admin, for anyone
  // but a Super Admin, themselves included.
  const refusal = ordinaryRefusal({
    callerRole: caller.originalRole,
    isSelf:
      cleanTargetEmail === caller.email?.toLowerCase() ||
      (Boolean(target.authUser?.id) && target.authUser?.id === caller.userId),
    isImmutable,
    targetRole: normalizedCurrentRole,
    newRole,
    roleChanged,
    teamChanged,
    targetEmail: cleanTargetEmail,
  })

  // Someone who reached here only through break-glass is held to its rules
  // whatever the ordinary ones would say for the role they hold.
  let usedBreakGlass = false
  if (refusal || !allowed.ok) {
    if (!breakGlass) return { success: false, error: refusal ?? 'Not allowed' }
    if (isImmutable) {
      return { success: false, error: BREAK_GLASS_REFUSALS.target_is_super_admin }
    }
    const decision = canBreakGlassChange(normalizedCurrentRole, newRole)
    if (!decision.ok) return { success: false, error: BREAK_GLASS_REFUSALS[decision.reason] }
    usedBreakGlass = true
  }

  // The job title and the seniority level. Same two roles as a team move, for
  // the same reason: what someone does and how senior they are counted is
  // P&C's, not the platform team's. Checked before anything is written.
  const personFields: Record<string, unknown> = {}
  const personDiffs: { field: string; label: string; from: string; to: string }[] = []
  if (newDesignation !== undefined || newSeniorityLevelId !== undefined) {
    const people = await guard('seniorityLevels')
    if (!people.ok) return { success: false, error: people.error }

    const current = await readEmployeeGeneralFields(admin, cleanTargetEmail, targetUserId)

    if (newDesignation !== undefined) {
      const next = typeof newDesignation === 'string' ? newDesignation.trim() || null : null
      if (!current.available || next !== current.designation) {
        personFields.designation = next
        personDiffs.push({
          field: 'designation',
          label: 'Designation',
          from: current.designation ?? 'None',
          to: next ?? 'None',
        })
      }
    }

    if (newSeniorityLevelId !== undefined) {
      const names = await seniorityLevelNames([newSeniorityLevelId, current.seniorityLevelId])
      if (newSeniorityLevelId !== null && !names.has(newSeniorityLevelId)) {
        return { success: false, error: 'That seniority level no longer exists. Reload the page and try again.' }
      }
      if (!current.available || newSeniorityLevelId !== current.seniorityLevelId) {
        personFields.seniority_level_id = newSeniorityLevelId
        personDiffs.push({
          field: 'seniority_level',
          label: 'Seniority level',
          from: current.seniorityLevelId ? names.get(current.seniorityLevelId) ?? 'Unknown' : 'None',
          to: newSeniorityLevelId ? names.get(newSeniorityLevelId)! : 'None',
        })
      }
    }
  }

  const diffs: { field: string; label: string; from: string; to: string }[] = []
  if (roleChanged) {
    diffs.push({
      field: 'role',
      label: 'System Role',
      from: normalizedCurrentRole,
      to: newRole,
    })
  }
  if (teamChanged) {
    diffs.push({
      field: 'team',
      label: 'Team / Department',
      from: normalizedCurrentTeam,
      to: normalizedNewTeam,
    })
  }
  diffs.push(...personDiffs)

  if (diffs.length === 0) {
    return { success: true, message: 'No allocation changes detected' }
  }

  // The department is written only by someone who moved it, or who may move
  // it: a role change alone leaves it as it is. The account’s copy of the team
  // is not the record of it, and may be older than the employee record.
  const writesDepartment = teamChanged || canSetDepartment(caller.originalRole)

  // One id for this save, written into both audit records below so the
  // history shows the save once (see mergeUserAuditHistory).
  const allocationId = randomUUID()

  // 1. Update Supabase Auth metadata (if auth account exists)
  const authUserRecord = target.authUser
  if (authUserRecord) {
    try {
      await admin.auth.admin.updateUserById(authUserRecord.id, {
        // A role set by hand replaces one removed ahead of an exit, and clears
        // that record of it (src/lib/rbac/lifecycle.ts, "Before exit").
        app_metadata: {
          ...authUserRecord.app_metadata,
          role: newRole,
          ...(roleChanged ? CLEARED_PRE_EXIT_MARKERS : {}),
        },
        user_metadata: {
          ...authUserRecord.user_metadata,
          ...(writesDepartment ? { team: normalizedNewTeam } : {}),
        },
      })
    } catch (err) {
      console.warn('Supabase Auth user update non-fatal error:', err)
    }
  }

  // 2. Update employee record in public.employees (if present), with the
  //    service-role client already in hand. The `manageUsers` guard and
  //    `canGrantRole` above decide who gets this far.
  let employeeSyncFailed = false
  if (writesDepartment || personDiffs.length > 0) {
    const synced = await syncEmployeeDepartment(admin, {
      email: cleanTargetEmail,
      employeeId: targetUserId,
      department: writesDepartment ? normalizedNewTeam : undefined,
      departmentId: movedDepartmentId,
      fields: personFields,
    })
    employeeSyncFailed = !synced.ok
  }

  // 3. Write Audit Log to public.audit_log
  try {
    const supabase = logWriter()
    if (!supabase) throw new Error('No service key: the audit line was not written.')
    const auditRecordId = isValidUuid(targetUserId) ? targetUserId : randomUUID()
    const callerId = caller.userId && isValidUuid(caller.userId) ? caller.userId : null

    await supabase.from('audit_log').insert({
      table_name: 'users',
      record_id: auditRecordId,
      action: 'update',
      changed_by: callerId,
      changed_data: {
        event: 'user_allocations_updated',
        allocation_id: allocationId,
        target_email: cleanTargetEmail,
        target_name: targetName || cleanTargetEmail,
        target_id: targetUserId,
        actor_email: caller.email || 'Admin',
        actor_role: caller.role,
        break_glass: usedBreakGlass,
        changes: diffs,
        reason: reason?.trim() || null,
        timestamp: new Date().toISOString(),
      },
    })
  } catch (err) {
    console.warn('audit_log table write non-fatal warning:', err)
  }

  // 4. Record to unified employee audit trail
  try {
    const summaryStr = diffs.map((d) => `${d.label}: ${d.from} → ${d.to}`).join('; ')
    await recordAuditEvent({
      subject: {
        employee_id: targetUserId,
        employee_email: cleanTargetEmail,
        employee_name: targetName,
      },
      actor: {
        actor_email: caller.email,
        actor_name: caller.email ? caller.email.split('@')[0] : 'Admin',
        actor_type: 'pnc',
      },
      module: 'access',
      action: 'access.user.allocated',
      description: `${usedBreakGlass ? '[Break-glass] ' : ''}Updated allocations for ${targetName || cleanTargetEmail}: ${summaryStr}${
        reason ? ` (Reason: ${reason})` : ''
      }`,
      changes: diffs.map((d) => ({ field: d.field, label: d.label, from: d.from, to: d.to })),
      metadata: {
        reason: reason?.trim() || null,
        actor_role: caller.role,
        allocation_id: allocationId,
        break_glass: usedBreakGlass,
      },
    })
  } catch (err) {
    console.warn('Unified audit trail write non-fatal warning:', err)
  }

  revalidatePath('/manage/users')
  revalidatePath('/manage/roles')
  revalidatePath('/employees')

  if (employeeSyncFailed && teamChanged) {
    return {
      success: false,
      error: "The role and account were updated, but the employee record's department was not. Try again.",
    }
  }

  return { success: true, changes: diffs }
}
