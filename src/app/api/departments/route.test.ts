import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Issue #220. Two rules are asserted here:
//   - `parent_id` is `teamStructure` (Super Admin, PnC Admin), not
//     `masterData`, so a Platform Admin session is refused through the API
//     even though it may maintain the lookup list;
//   - only the fields the handler means to change reach the table. The old
//     handler spread the whole request body into the update.

const state = vi.hoisted(() => ({
  role: 'pnc_admin' as string,
  departments: [] as { id: string; name: string; parent_id: string | null }[],
  activeEmployees: new Map<string, { id: string; name: string }>(),
  created: [] as unknown[],
  updated: [] as unknown[],
  getError: null as unknown,
  createError: null as unknown,
  updateError: null as unknown,
}))

const TEAM_STRUCTURE = ['super_admin', 'pnc_admin']
const MASTER_DATA = ['super_admin', 'pnc_admin', 'platform_admin']
const REFUSED = 'You do not have access to do that.'

vi.mock('@/lib/rbac/guard', () => ({
  guard: async (allowed: unknown) => {
    const list = allowed === 'teamStructure' ? TEAM_STRUCTURE : MASTER_DATA
    return list.includes(state.role)
      ? { ok: true, caller: { userId: 'u1', role: state.role, originalRole: state.role } }
      : { ok: false, error: REFUSED }
  },
}))

vi.mock('@/lib/departments/service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/departments/service')>(
    '@/lib/departments/service'
  )
  const { isUuid } = await vi.importActual<typeof import('@/lib/offboarding/records')>(
    '@/lib/offboarding/records'
  )
  return {
    ...actual,
    getDepartments: async () => {
      if (state.getError) throw state.getError
      return state.departments
    },
    headRefusal: async (headId: unknown) => {
      if (!isUuid(headId)) return { error: 'That head of department is not valid.' }
      const emp = state.activeEmployees.get(headId)
      if (!emp) return { error: 'The head of department must be an active employee.' }
      return { employee: emp }
    },
    createDepartment: async (input: unknown) => {
      if (state.createError) throw state.createError
      state.created.push(input)
      return { id: 'new', employee_count: 0, ...(input as object) }
    },
    updateDepartment: async (id: string, updates: unknown) => {
      if (state.updateError) throw state.updateError
      state.updated.push({ id, updates })
      return { id, employee_count: 0, ...(updates as object) }
    },
    toggleArchiveDepartment: async (id: string, is_archived: boolean) => {
      if (state.updateError) throw state.updateError
      state.updated.push({ id, updates: { is_archived } })
      return { id, is_archived, employee_count: 0 }
    },
  }
})

const { GET, POST, PATCH } = await import('./route')
const { DepartmentError } = await import('@/lib/departments/service')

type Handler = (req: NextRequest) => Promise<Response>

const send = (handler: Handler, body: Record<string, unknown>) =>
  handler(
    new NextRequest('http://localhost/api/departments', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  )

// CEO Office > Alumni Growth > Alumni Ops > Alumni Ops South is four deep.
const FOUR_DEEP = [
  { id: 'd1', name: 'CEO Office', parent_id: null },
  { id: 'd2', name: 'Alumni Growth', parent_id: 'd1' },
  { id: 'd3', name: 'Alumni Ops', parent_id: 'd2' },
  { id: 'd4', name: 'Alumni Ops South', parent_id: 'd3' },
  { id: 'd9', name: 'Finance', parent_id: null },
]

const ASHA_ID = '11111111-1111-4111-8111-111111111111'
const GONE_ID = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  state.role = 'pnc_admin'
  state.departments = FOUR_DEEP.map((d) => ({ ...d }))
  state.activeEmployees = new Map([[ASHA_ID, { id: ASHA_ID, name: 'Asha Rao' }]])
  state.created = []
  state.updated = []
  state.getError = null
  state.createError = null
  state.updateError = null
})

describe('POST /api/departments: creating a sub-team', () => {
  it('creates one under the team the caller named', async () => {
    const res = await send(POST, { name: '  Platform Dev  ', parent_id: 'd1' })
    expect(res.status).toBe(201)
    expect(state.created).toEqual([expect.objectContaining({ name: 'Platform Dev', parent_id: 'd1' })])
  })

  it('refuses a sub-team with no name', async () => {
    for (const name of [undefined, '', '   ', 42]) {
      state.created = []
      const res = await send(POST, { name, parent_id: 'd1' })
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ success: false, error: expect.stringContaining('name') })
      expect(state.created).toEqual([])
    }
  })

  it('refuses a Platform Admin, who may add a top-level team but not nest one', async () => {
    state.role = 'platform_admin'
    const nested = await send(POST, { name: 'Platform Dev', parent_id: 'd1' })
    expect(nested.status).toBe(403)
    expect(await nested.json()).toMatchObject({ success: false, error: REFUSED })
    expect(state.created).toEqual([])

    const topLevel = await send(POST, { name: 'Platform Dev' })
    expect(topLevel.status).toBe(201)
    expect(state.created).toEqual([expect.objectContaining({ parent_id: null })])
  })

  it('refuses a fifth level, in the words the database uses', async () => {
    const res = await send(POST, { name: 'Too Deep', parent_id: 'd4' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Teams can be nested at most 4 levels deep.' })
    expect(state.created).toEqual([])
  })

  it('refuses a parent that does not exist, or is not even a string', async () => {
    for (const parent_id of ['nope', 42, {}]) {
      state.created = []
      const res = await send(POST, { name: 'Orphan', parent_id })
      expect(res.status).toBe(400)
      expect(state.created).toEqual([])
    }
  })
})

describe('PATCH /api/departments: only the fields it means to change', () => {
  it('drops anything the handler does not name', async () => {
    const res = await send(PATCH, {
      id: 'd9',
      name: 'Finance & Accounts',
      description: 'Money',
      is_archived: true,
      // None of these are the handler's to write.
      employee_count: 999,
      created_at: '1999-01-01',
      head_of_department_vault_id: 'v1',
    })
    expect(res.status).toBe(200)
    expect(state.updated).toEqual([
      {
        id: 'd9',
        updates: { name: 'Finance & Accounts', description: 'Money', is_archived: true },
      },
    ])
  })

  it('refuses a Platform Admin setting parent_id, and writes nothing', async () => {
    state.role = 'platform_admin'
    const res = await send(PATCH, { id: 'd9', parent_id: 'd1' })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ success: false, error: REFUSED })
    expect(state.updated).toEqual([])
  })

  it('refuses a Platform Admin even when parent_id rides along with a rename', async () => {
    state.role = 'platform_admin'
    const res = await send(PATCH, { id: 'd9', name: 'Finance', parent_id: 'd1' })
    expect(res.status).toBe(403)
    expect(state.updated).toEqual([])
  })

  it('lets a Platform Admin rename and archive as before', async () => {
    state.role = 'platform_admin'
    expect((await send(PATCH, { id: 'd9', name: 'Finance Ops' })).status).toBe(200)
    expect((await send(PATCH, { id: 'd9', action: 'toggle_archive', is_archived: true })).status).toBe(200)
    expect(state.updated).toHaveLength(2)
  })

  it('refuses a team moved under itself', async () => {
    const res = await send(PATCH, { id: 'd1', parent_id: 'd1' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'A team cannot be its own parent.' })
    expect(state.updated).toEqual([])
  })

  it('refuses a cycle: a team moved under its own sub-team', async () => {
    const res = await send(PATCH, { id: 'd1', parent_id: 'd3' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'A team cannot sit inside one of its own sub-teams.' })
    expect(state.updated).toEqual([])
  })

  it('refuses a branch that would end up five deep', async () => {
    // Finance is a leaf, but moving the three-level CEO Office branch under
    // Alumni Growth would put its deepest team at level five.
    const res = await send(PATCH, { id: 'd9', parent_id: 'd4' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'Teams can be nested at most 4 levels deep.' })
    expect(state.updated).toEqual([])
  })

  it('moves a team to the top level', async () => {
    const res = await send(PATCH, { id: 'd2', parent_id: null })
    expect(res.status).toBe(200)
    expect(state.updated).toEqual([{ id: 'd2', updates: { parent_id: null } }])
  })

  it('refuses a rename to nothing', async () => {
    const res = await send(PATCH, { id: 'd9', name: '   ' })
    expect(res.status).toBe(400)
    expect(state.updated).toEqual([])
  })

  it('refuses a body with no id', async () => {
    const res = await send(PATCH, { name: 'Nowhere' })
    expect(res.status).toBe(400)
    expect(state.updated).toEqual([])
  })

  it('refuses a body with nothing to change', async () => {
    const res = await send(PATCH, { id: 'd9' })
    expect(res.status).toBe(400)
    expect(state.updated).toEqual([])
  })
})

describe('head_of_department_id: validated and gated on teamStructure (#275)', () => {
  it('POST writes both id and derived employee name, ignoring free-text head_of_department_name', async () => {
    const res = await send(POST, {
      name: 'Platform Dev',
      head_of_department_id: ASHA_ID,
      head_of_department_name: 'Spoofed Name',
    })
    expect(res.status).toBe(201)
    expect(state.created).toEqual([
      expect.objectContaining({
        name: 'Platform Dev',
        head_of_department_id: ASHA_ID,
        head_of_department_name: 'Asha Rao',
      }),
    ])
  })

  it('POST ignores free-text head_of_department_name when no id is sent', async () => {
    const res = await send(POST, {
      name: 'Operations',
      head_of_department_name: 'Free Text Boss',
    })
    expect(res.status).toBe(201)
    expect(state.created).toEqual([
      expect.objectContaining({
        name: 'Operations',
        head_of_department_id: null,
        head_of_department_name: null,
      }),
    ])
  })

  it('POST refuses non-UUID and unknown/inactive head_of_department_id with 400', async () => {
    for (const bad of ['not-a-uuid', '', 42, {}, GONE_ID]) {
      state.created = []
      const res = await send(POST, { name: 'Lab', head_of_department_id: bad })
      expect(res.status).toBe(400)
      expect(state.created).toEqual([])
    }
  })

  it('POST refuses a Platform Admin setting head_of_department_id with 403', async () => {
    state.role = 'platform_admin'
    const res = await send(POST, { name: 'Lab', head_of_department_id: ASHA_ID })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ success: false, error: REFUSED })
    expect(state.created).toEqual([])
  })

  it('PATCH updates both id and derived name for an active employee', async () => {
    const res = await send(PATCH, {
      id: 'd9',
      head_of_department_id: ASHA_ID,
      head_of_department_name: 'Ignored Text',
    })
    expect(res.status).toBe(200)
    expect(state.updated).toEqual([
      {
        id: 'd9',
        updates: {
          head_of_department_id: ASHA_ID,
          head_of_department_name: 'Asha Rao',
        },
      },
    ])
  })

  it('PATCH clears both head columns when head_of_department_id is null', async () => {
    const res = await send(PATCH, { id: 'd9', head_of_department_id: null })
    expect(res.status).toBe(200)
    expect(state.updated).toEqual([
      {
        id: 'd9',
        updates: {
          head_of_department_id: null,
          head_of_department_name: null,
        },
      },
    ])
  })

  it('PATCH drops free-text head_of_department_name when sent alone', async () => {
    const res = await send(PATCH, { id: 'd9', head_of_department_name: 'Free Text' })
    expect(res.status).toBe(400)
    expect(state.updated).toEqual([])
  })

  it('PATCH refuses non-UUID and unknown/inactive head_of_department_id with 400', async () => {
    for (const bad of ['not-a-uuid', '', 42, {}, GONE_ID]) {
      state.updated = []
      const res = await send(PATCH, { id: 'd9', head_of_department_id: bad })
      expect(res.status).toBe(400)
      expect(state.updated).toEqual([])
    }
  })

  it('PATCH refuses a Platform Admin setting or clearing head_of_department_id with 403', async () => {
    state.role = 'platform_admin'
    for (const value of [ASHA_ID, null]) {
      state.updated = []
      const res = await send(PATCH, { id: 'd9', head_of_department_id: value })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ success: false, error: REFUSED })
      expect(state.updated).toEqual([])
    }
  })
})

describe('departments route error handling (#279)', () => {
  const DB_DETAIL = 'relation "departments" violates constraint "departments_internal_col_chk"'

  it('GET returns a generic 500 error without database details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.getError = new Error(DB_DETAIL)

    const res = await GET(new NextRequest('http://localhost/api/departments'))
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body).toEqual({ success: false, error: 'Failed to fetch departments' })
    expect(JSON.stringify(body)).not.toContain('departments_internal_col_chk')
    errSpy.mockRestore()
  })

  it('POST returns a generic 500 error without database details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.createError = new Error(DB_DETAIL)

    const res = await send(POST, { name: 'Operations' })
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body).toEqual({ success: false, error: 'Failed to create department' })
    expect(JSON.stringify(body)).not.toContain('departments_internal_col_chk')
    errSpy.mockRestore()
  })

  it('PATCH returns a generic 500 error without database details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.updateError = new Error(DB_DETAIL)

    const res = await send(PATCH, { id: 'd9', name: 'Finance Ops' })
    const body = await res.json()

    expect(res.status).toBe(500)
    expect(body).toEqual({ success: false, error: 'Failed to update department' })
    expect(JSON.stringify(body)).not.toContain('departments_internal_col_chk')
    errSpy.mockRestore()
  })

  it('forwards mapped DepartmentError refusals with their status and message', async () => {
    state.createError = new DepartmentError('A team called "Finance" already exists.', 409)

    const res = await send(POST, { name: 'Finance' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      success: false,
      error: 'A team called "Finance" already exists.',
    })
  })
})
