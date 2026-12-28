import { describe, it, expect, vi, beforeEach } from 'vitest'

// The allocation rules, with the database and auth stubbed: who may change
// whose role, and whose department.

const ROOT = 'root@navgurukul.org'

const state = vi.hoisted(() => ({
  caller: null as any,
  users: {} as Record<string, { id: string; email: string; app_metadata: any; user_metadata: any }>,
  updatedAuth: [] as string[],
  authAttrs: [] as any[],
  audit: [] as any[],
  trail: [] as any[],
  employeeUpdates: [] as any[],
  employeeError: null as null | { message: string },
  guardOk: true,
  breakGlass: null as any,
  departments: {} as Record<string, { id: string; name: string }>,
  levels: {} as Record<string, { id: string; name: string }>,
  /** What `employees` holds for the target today, as the action reads it. */
  employeeFields: null as null | { designation: string | null; seniority_level_id: string | null },
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/rbac/getCurrentUserRole', () => ({ IMMUTABLE_SUPER_ADMIN_EMAILS: ['root@navgurukul.org'] }))
const REFUSED = 'You do not have access to do that.'
// `manageUsers` is the screen's gate and the tests drive it with `guardOk`.
// `teamStructure` is the narrower one the action checks on its own before it
// moves anyone by department id, so it answers from the caller's real role.
vi.mock('@/lib/rbac/guard', () => ({
  guard: vi.fn(async (allowed: unknown) => {
    if (!state.guardOk) return { ok: false, error: REFUSED }
    if (
      (allowed === 'teamStructure' || allowed === 'seniorityLevels') &&
      !['super_admin', 'pnc_admin'].includes(state.caller?.originalRole)
    ) {
      return { ok: false, error: REFUSED }
    }
    return { ok: true, caller: state.caller }
  }),
}))
// The switch and the account list are read in breakGlassAccess; here a test
// says directly whether the caller holds break-glass access.
vi.mock('@/lib/rbac/breakGlassAccess', () => ({
  breakGlassCaller: vi.fn(async () => state.breakGlass),
}))
vi.mock('@/lib/audit/service', () => ({
  recordAuditEvent: vi.fn(async (e: any) => {
    state.trail.push(e)
    return e
  }),
}))

function table(name: string) {
  let lookupId: string | null = null
  let selected = ''
  let inIds: string[] = []
  const q: any = {
    select: (columns?: string) => {
      selected = columns ?? ''
      return q
    },
    ilike: () => q,
    eq: (_column: string, value: string) => {
      lookupId = value
      return q
    },
    in: (_column: string, values: string[]) => {
      inIds = values
      return q
    },
    // Only the read of the general fields answers with a row; the target
    // lookup's own `.limit(1)` still finds nothing, as it always did.
    limit: async () =>
      name === 'employees' && selected.includes('designation') && state.employeeFields
        ? { data: [state.employeeFields] }
        : { data: [] },
    maybeSingle: async () => ({
      data:
        name === 'departments' && lookupId
          ? state.departments[lookupId] ?? null
          : name === 'seniority_levels' && lookupId
            ? state.levels[lookupId] ?? null
            : null,
    }),
    update: (payload: any) => {
      if (name === 'employees') state.employeeUpdates.push(payload)
      return q
    },
    insert: async (row: any) => {
      state.audit.push(row)
      return { error: null }
    },
    then: (resolve: any) =>
      resolve(
        name === 'seniority_levels'
          ? { data: inIds.map((id) => state.levels[id]).filter(Boolean), error: null }
          : name === 'departments'
            ? { data: Object.values(state.departments), error: null }
            : { data: null, error: name === 'employees' ? state.employeeError : null },
      ),
  }
  return q
}

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: async () => ({ from: table }),
}))
vi.mock('@/lib/supabase/admin', () => ({
  createAdminSupabaseClient: () => ({
    from: table,
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: state.users[id] ?? null } }),
        listUsers: async () => ({ data: { users: Object.values(state.users) } }),
        updateUserById: async (id: string, attrs?: any) => {
          state.updatedAuth.push(id)
          state.authAttrs.push(attrs)
          return { data: null, error: null }
        },
      },
    },
  }),
}))

import { updateUserAllocations } from './updateUserAllocations'

const ids = {
  root: '00000000-0000-4000-8000-000000000001',
  pnc: '00000000-0000-4000-8000-000000000002',
  emp: '00000000-0000-4000-8000-000000000003',
  plat: '00000000-0000-4000-8000-000000000004',
  fin: '00000000-0000-4000-8000-000000000005',
}

function account(id: string, email: string, role: string, team = 'None') {
  state.users[id] = { id, email, app_metadata: { role }, user_metadata: { team } }
}

function as(id: string, role: string) {
  state.caller = { userId: id, email: state.users[id].email, role, originalRole: role }
}

beforeEach(() => {
  state.users = {}
  state.updatedAuth = []
  state.authAttrs = []
  state.audit = []
  state.trail = []
  state.employeeUpdates = []
  state.employeeError = null
  state.guardOk = true
  state.breakGlass = null
  state.departments = {
    'dept-growth': { id: 'dept-growth', name: 'Growth' },
    'dept-alumni': { id: 'dept-alumni', name: 'Alumni Growth' },
  }
  state.levels = {
    'level-lead': { id: 'level-lead', name: 'Lead' },
    'level-senior': { id: 'level-senior', name: 'Senior' },
  }
  state.employeeFields = { designation: null, seniority_level_id: null }
  account(ids.root, ROOT, 'super_admin')
  account(ids.pnc, 'pnc@navgurukul.org', 'pnc_admin')
  account(ids.emp, 'emp@navgurukul.org', 'employee')
  account(ids.plat, 'plat@navgurukul.org', 'platform_admin')
  account(ids.fin, 'fin@navgurukul.org', 'fin_admin')
})

const move = (targetUserId: string, newRole: any, newTeam: string) =>
  updateUserAllocations({ targetUserId, targetEmail: '', newRole, newTeam })

describe('updateUserAllocations', () => {
  it('clears the record of a role removed before exit when a role is set by hand', async () => {
    state.users[ids.emp].app_metadata = {
      role_before_exit: 'pnc_ops',
      role_ended_before_exit_at: '2026-11-16T19:00:00Z',
    }
    as(ids.root, 'super_admin')
    expect((await move(ids.emp, 'pnc_ops', 'None')).success).toBe(true)
    expect(state.authAttrs[0].app_metadata).toEqual({
      role: 'pnc_ops',
      role_before_exit: null,
      role_ended_before_exit_at: null,
    })
  })

  it('keeps that record on a department-only change', async () => {
    state.users[ids.emp].app_metadata = {
      role: 'employee',
      role_before_exit: 'pnc_ops',
      role_ended_before_exit_at: '2026-11-16T19:00:00Z',
    }
    as(ids.root, 'super_admin')
    expect((await move(ids.emp, 'employee', 'CEO Office')).success).toBe(true)
    expect(state.authAttrs[0].app_metadata).toMatchObject({ role_before_exit: 'pnc_ops' })
  })

  it('lets the root Super Admin move their own department', async () => {
    as(ids.root, 'super_admin')
    const res = await move(ids.root, 'super_admin', 'CEO Office')
    expect(res.success).toBe(true)
    expect(state.updatedAuth).toEqual([ids.root])
  })

  it('still refuses anyone changing their own role', async () => {
    account(ids.pnc, 'pnc@navgurukul.org', 'super_admin')
    as(ids.pnc, 'super_admin')
    const res = await move(ids.pnc, 'pnc_admin', 'None')
    expect(res).toMatchObject({ success: false, error: "You can't change your own role." })
    expect(state.updatedAuth).toEqual([])
  })

  it("refuses changing the root Super Admin's role, but allows their department", async () => {
    account(ids.pnc, 'pnc@navgurukul.org', 'super_admin')
    as(ids.pnc, 'super_admin')
    expect((await move(ids.root, 'employee', 'None')).success).toBe(false)
    expect((await move(ids.root, 'super_admin', 'CEO Office')).success).toBe(true)
  })

  it("refuses a Platform Admin moving a PnC Admin's department", async () => {
    as(ids.plat, 'platform_admin')
    const res = await move(ids.pnc, 'pnc_admin', 'CEO Office')
    expect(res.success).toBe(false)
    expect(state.updatedAuth).toEqual([])
  })

  // A department's head manages everyone in it, so a move changes who may read
  // the person's reviews. Platform Admin changes roles here and nothing else.
  it('refuses a Platform Admin moving anyone, even someone whose role it may change', async () => {
    account(ids.emp, 'emp@navgurukul.org', 'platform_ops')
    as(ids.plat, 'platform_admin')
    expect(await move(ids.emp, 'platform_ops', 'CEO Office')).toMatchObject({
      success: false,
      error: 'Your role can change a user’s role, not their department.',
    })
    expect((await move(ids.emp, 'platform_ops', 'None')).success).toBe(true)
    expect(state.employeeUpdates).toEqual([])
    expect(state.updatedAuth).toEqual([])
  })

  it.each([
    ['platform_admin', ids.plat, 'platform_ops'],
    ['fin_admin', ids.fin, 'fin_ops'],
  ])('leaves the department alone when %s changes only a role', async (role, actor, granted) => {
    // The account's copy of the team may be older than the employee record,
    // and a role change is not a move.
    state.users[ids.emp].user_metadata.team = 'Growth'
    as(actor, role)
    expect((await move(ids.emp, granted, 'Growth')).success).toBe(true)
    expect(state.employeeUpdates).toEqual([])
    expect(state.authAttrs[0].user_metadata.team).toBe('Growth')
  })

  it('lets a PnC Admin make an employee PnC Admin or PnC Ops', async () => {
    as(ids.pnc, 'pnc_admin')
    expect((await move(ids.emp, 'pnc_ops', 'None')).success).toBe(true)
    account(ids.emp, 'emp@navgurukul.org', 'pnc_ops')
    expect((await move(ids.emp, 'pnc_admin', 'None')).success).toBe(true)
  })

  it('refuses a PnC Admin granting a Finance role, or changing a Fin Admin', async () => {
    as(ids.pnc, 'pnc_admin')
    expect((await move(ids.emp, 'fin_admin', 'None')).success).toBe(false)
    expect((await move(ids.fin, 'pnc_ops', 'None')).success).toBe(false)
    expect(state.updatedAuth).toEqual([])
  })

  it('lets a Fin Admin make an employee Fin Admin or Fin Ops', async () => {
    as(ids.fin, 'fin_admin')
    expect((await move(ids.emp, 'fin_ops', 'None')).success).toBe(true)
    account(ids.emp, 'emp@navgurukul.org', 'fin_ops')
    expect((await move(ids.emp, 'fin_admin', 'None')).success).toBe(true)
  })

  it('refuses a Fin Admin granting a PnC role, or changing a PnC Admin', async () => {
    as(ids.fin, 'fin_admin')
    expect((await move(ids.emp, 'pnc_ops', 'None')).success).toBe(false)
    expect((await move(ids.pnc, 'fin_ops', 'None')).success).toBe(false)
    expect(state.updatedAuth).toEqual([])
  })

  it("refuses a Fin Admin moving anyone's department", async () => {
    as(ids.fin, 'fin_admin')
    const res = await move(ids.emp, 'fin_ops', 'CEO Office')
    expect(res.success).toBe(false)
    expect(state.updatedAuth).toEqual([])
  })

  it("moves the employee record's department, using only columns the table has", async () => {
    as(ids.root, 'super_admin')
    expect((await move(ids.emp, 'employee', 'CEO Office')).success).toBe(true)
    expect(state.employeeUpdates).toHaveLength(1)
    expect(Object.keys(state.employeeUpdates[0]).sort()).toEqual(['department_id', 'team', 'updated_at'])
    expect(state.employeeUpdates[0].team).toBe('CEO Office')
  })

  it('says so when the employee record could not be moved', async () => {
    as(ids.root, 'super_admin')
    state.employeeError = { message: 'boom' }
    const res = await move(ids.emp, 'employee', 'CEO Office')
    expect(res).toMatchObject({ success: false, error: expect.stringContaining('department was not') })
  })

  it('writes one allocation id into both audit records of a save', async () => {
    as(ids.root, 'super_admin')
    const res = await move(ids.emp, 'platform_ops', 'CEO Office')
    expect(res.success).toBe(true)
    expect(state.audit).toHaveLength(1)
    expect(state.trail).toHaveLength(1)
    const id = state.audit[0].changed_data.allocation_id
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(state.trail[0].metadata.allocation_id).toBe(id)
    expect(state.audit[0].changed_data.changes).toHaveLength(2)
  })
})

describe('updateUserAllocations, break-glass', () => {
  const bg = '00000000-0000-4000-8000-000000000009'

  /** A break-glass account holding `role`; `onScreen` is whether that role has `manageUsers`. */
  function breakGlassAs(role: string, onScreen = false) {
    account(bg, 'bg@navgurukul.org', role)
    as(bg, role)
    state.guardOk = onScreen
    state.breakGlass = state.caller
  }

  it('lets a break-glass employee change their own role', async () => {
    breakGlassAs('employee')
    const res = await move(bg, 'pnc_admin', 'None')
    expect(res.success).toBe(true)
    expect(state.updatedAuth).toEqual([bg])
    expect(state.audit[0].changed_data.break_glass).toBe(true)
    expect(state.trail[0].metadata.break_glass).toBe(true)
  })

  it('lets a break-glass account promote, demote and move anyone else', async () => {
    breakGlassAs('employee')
    expect((await move(ids.emp, 'platform_admin', 'Engineering')).success).toBe(true)
    expect((await move(ids.pnc, 'employee', 'None')).success).toBe(true)
    expect(state.updatedAuth).toEqual([ids.emp, ids.pnc])
  })

  it('goes past what the role it holds could grant', async () => {
    // Platform Admin may grant Platform Ops only, and cannot touch a PnC Admin.
    breakGlassAs('platform_admin', true)
    const res = await move(ids.pnc, 'fin_admin', 'Finance')
    expect(res.success).toBe(true)
    expect(state.audit[0].changed_data.break_glass).toBe(true)
  })

  it('never grants Super Admin, to themselves or anyone', async () => {
    breakGlassAs('employee')
    expect(await move(bg, 'super_admin', 'None')).toMatchObject({ success: false })
    expect(await move(ids.emp, 'super_admin', 'None')).toMatchObject({ success: false })
    expect(state.updatedAuth).toEqual([])
  })

  it('never changes a Super Admin, role or department', async () => {
    account(ids.pnc, 'pnc@navgurukul.org', 'super_admin')
    breakGlassAs('employee')
    expect(await move(ids.pnc, 'employee', 'None')).toMatchObject({
      success: false,
      error: 'Break-glass access cannot change a Super Admin.',
    })
    expect(await move(ids.pnc, 'super_admin', 'Engineering')).toMatchObject({ success: false })
    expect(await move(ids.root, 'employee', 'None')).toMatchObject({ success: false })
    expect(state.updatedAuth).toEqual([])
  })

  it('does not offer the portal roles', async () => {
    breakGlassAs('employee')
    expect(await move(ids.emp, 'candidate', 'None')).toMatchObject({ success: false })
    expect(state.updatedAuth).toEqual([])
  })

  it('refuses the same account once the switch is off', async () => {
    breakGlassAs('employee')
    state.breakGlass = null
    expect(await move(bg, 'pnc_admin', 'None')).toMatchObject({ success: false })
    expect(state.updatedAuth).toEqual([])
  })

  it('keeps the department when none is given (the header switch)', async () => {
    breakGlassAs('employee')
    state.users[bg].user_metadata.team = 'Engineering'
    const res = await updateUserAllocations({ targetUserId: bg, targetEmail: '', newRole: 'pnc_ops' })
    expect(res.success).toBe(true)
    expect(state.audit[0].changed_data.changes).toEqual([
      { field: 'role', label: 'System Role', from: 'employee', to: 'pnc_ops' },
    ])
  })

  it('leaves an ordinary change unmarked', async () => {
    as(ids.root, 'super_admin')
    expect((await move(ids.emp, 'pnc_ops', 'None')).success).toBe(true)
    expect(state.audit[0].changed_data.break_glass).toBe(false)
  })
})

// Part of issue #220: a sub-team is chosen by id, because only an id says
// which team is meant. Sending one is `teamStructure` — narrower than the
// `manageUsers` gate that opens the screen.
describe('updateUserAllocations: moving someone into a team by id', () => {
  const moveById = (targetUserId: string, newDepartmentId: string | null) =>
    updateUserAllocations({
      targetUserId,
      targetEmail: '',
      newRole: 'employee',
      newDepartmentId,
    })

  it('moves the person, and writes the department id alongside the name', async () => {
    as(ids.pnc, 'pnc_admin')
    const res = await moveById(ids.emp, 'dept-alumni')
    expect(res).toMatchObject({ success: true })
    expect(state.employeeUpdates[0]).toMatchObject({
      team: 'Alumni Growth',
      department_id: 'dept-alumni',
    })
  })

  it('records the move in the audit trail under the team names', async () => {
    as(ids.root, 'super_admin')
    state.users[ids.emp].user_metadata.team = 'Growth'
    expect((await moveById(ids.emp, 'dept-alumni')).success).toBe(true)
    expect(state.audit[0].changed_data.changes).toEqual([
      { field: 'team', label: 'Team / Department', from: 'Growth', to: 'Alumni Growth' },
    ])
  })

  it('refuses a Platform Admin, who may reach the screen but may not nest teams', async () => {
    as(ids.plat, 'platform_admin')
    expect(await moveById(ids.emp, 'dept-alumni')).toMatchObject({
      success: false,
      error: 'You do not have access to do that.',
    })
    expect(state.employeeUpdates).toEqual([])
    expect(state.updatedAuth).toEqual([])
  })

  it('refuses a Fin Admin the same way', async () => {
    as(ids.fin, 'fin_admin')
    expect(await moveById(ids.emp, 'dept-alumni')).toMatchObject({ success: false })
    expect(state.employeeUpdates).toEqual([])
  })

  it('refuses an emulated role that is wider than the real one', async () => {
    as(ids.plat, 'platform_admin')
    state.caller.role = 'pnc_admin'
    expect(await moveById(ids.emp, 'dept-alumni')).toMatchObject({ success: false })
    expect(state.employeeUpdates).toEqual([])
  })

  it('refuses a team that does not exist, and writes nothing', async () => {
    as(ids.root, 'super_admin')
    expect(await moveById(ids.emp, 'dept-gone')).toMatchObject({
      success: false,
      error: expect.stringContaining('no longer exists'),
    })
    expect(state.employeeUpdates).toEqual([])
  })

  it('takes someone out of every team when the id is null', async () => {
    as(ids.root, 'super_admin')
    state.users[ids.emp].user_metadata.team = 'Growth'
    expect((await moveById(ids.emp, null)).success).toBe(true)
    expect(state.employeeUpdates[0]).toMatchObject({ team: null, department_id: null })
  })

  it('resolves department_id from departments when only a team name is sent', async () => {
    as(ids.root, 'super_admin')
    expect((await move(ids.emp, 'employee', 'Growth')).success).toBe(true)
    expect(state.employeeUpdates[0]).toMatchObject({ team: 'Growth', department_id: 'dept-growth' })
  })
})

// Issue #251: the job title and the seniority level are set in the same save
// as the role and the team, and by the same two roles.
describe('updateUserAllocations: designation and seniority level', () => {
  const setDetails = (
    targetUserId: string,
    details: { newDesignation?: string | null; newSeniorityLevelId?: string | null },
  ) => updateUserAllocations({ targetUserId, targetEmail: '', newRole: 'employee', ...details })

  it('sets a job title', async () => {
    as(ids.pnc, 'pnc_admin')
    expect((await setDetails(ids.emp, { newDesignation: '  Engineering Lead  ' })).success).toBe(true)
    expect(state.employeeUpdates[0]).toMatchObject({ designation: 'Engineering Lead' })
  })

  it('clears a job title', async () => {
    as(ids.pnc, 'pnc_admin')
    state.employeeFields = { designation: 'Engineering Lead', seniority_level_id: null }
    expect((await setDetails(ids.emp, { newDesignation: '   ' })).success).toBe(true)
    expect(state.employeeUpdates[0]).toMatchObject({ designation: null })
    expect(state.audit[0].changed_data.changes).toEqual([
      { field: 'designation', label: 'Designation', from: 'Engineering Lead', to: 'None' },
    ])
  })

  it('sets a level, and names it in the audit trail', async () => {
    as(ids.root, 'super_admin')
    state.employeeFields = { designation: null, seniority_level_id: 'level-senior' }
    expect((await setDetails(ids.emp, { newSeniorityLevelId: 'level-lead' })).success).toBe(true)
    expect(state.employeeUpdates[0]).toMatchObject({ seniority_level_id: 'level-lead' })
    expect(state.audit[0].changed_data.changes).toEqual([
      { field: 'seniority_level', label: 'Seniority level', from: 'Senior', to: 'Lead' },
    ])
  })

  it('takes a level off someone', async () => {
    as(ids.root, 'super_admin')
    state.employeeFields = { designation: null, seniority_level_id: 'level-lead' }
    expect((await setDetails(ids.emp, { newSeniorityLevelId: null })).success).toBe(true)
    expect(state.employeeUpdates[0]).toMatchObject({ seniority_level_id: null })
  })

  it('refuses a level that does not exist, and writes nothing', async () => {
    as(ids.root, 'super_admin')
    expect(await setDetails(ids.emp, { newSeniorityLevelId: 'level-gone' })).toMatchObject({
      success: false,
      error: expect.stringContaining('no longer exists'),
    })
    expect(state.employeeUpdates).toEqual([])
  })

  it.each([
    ['platform_admin', () => as(ids.plat, 'platform_admin')],
    ['fin_admin', () => as(ids.fin, 'fin_admin')],
  ])('refuses %s both fields, and writes nothing', async (_role, sign_in) => {
    sign_in()
    expect(await setDetails(ids.emp, { newDesignation: 'Engineering Lead' })).toMatchObject({ success: false })
    expect(await setDetails(ids.emp, { newSeniorityLevelId: 'level-lead' })).toMatchObject({ success: false })
    expect(state.employeeUpdates).toEqual([])
    expect(state.updatedAuth).toEqual([])
  })

  it('refuses an emulated role that is wider than the real one', async () => {
    as(ids.plat, 'platform_admin')
    state.caller.role = 'pnc_admin'
    expect(await setDetails(ids.emp, { newSeniorityLevelId: 'level-lead' })).toMatchObject({ success: false })
    expect(state.employeeUpdates).toEqual([])
  })

  it('writes neither column when neither was sent', async () => {
    as(ids.root, 'super_admin')
    expect((await move(ids.emp, 'pnc_ops', 'None')).success).toBe(true)
    expect(state.employeeUpdates[0]).not.toHaveProperty('designation')
    expect(state.employeeUpdates[0]).not.toHaveProperty('seniority_level_id')
  })

  it('says nothing changed when the values sent are the ones already held', async () => {
    as(ids.root, 'super_admin')
    state.employeeFields = { designation: 'Engineering Lead', seniority_level_id: 'level-lead' }
    const res = await setDetails(ids.emp, {
      newDesignation: 'Engineering Lead',
      newSeniorityLevelId: 'level-lead',
    })
    expect(res).toMatchObject({ success: true, message: 'No allocation changes detected' })
    expect(state.employeeUpdates).toEqual([])
  })

  it('saves the role, the team, the title and the level in one write', async () => {
    as(ids.root, 'super_admin')
    state.users[ids.emp].user_metadata.team = 'Growth'
    const res = await updateUserAllocations({
      targetUserId: ids.emp,
      targetEmail: '',
      newRole: 'pnc_ops',
      newDepartmentId: 'dept-alumni',
      newDesignation: 'Alumni Relations Lead',
      newSeniorityLevelId: 'level-lead',
    })
    expect(res.success).toBe(true)
    expect(state.employeeUpdates).toHaveLength(1)
    expect(state.employeeUpdates[0]).toMatchObject({
      team: 'Alumni Growth',
      department_id: 'dept-alumni',
      designation: 'Alumni Relations Lead',
      seniority_level_id: 'level-lead',
    })
    expect(state.audit[0].changed_data.changes.map((c: { field: string }) => c.field)).toEqual([
      'role',
      'team',
      'designation',
      'seniority_level',
    ])
  })
})
