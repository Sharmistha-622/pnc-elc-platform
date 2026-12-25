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
  created: [] as unknown[],
  updated: [] as unknown[],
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

vi.mock('@/lib/departments/service', async () => ({
  ...(await vi.importActual<typeof import('@/lib/departments/service')>('@/lib/departments/service')),
  getDepartments: async () => state.departments,
  createDepartment: async (input: unknown) => {
    state.created.push(input)
    return { id: 'new', ...(input as object) }
  },
  updateDepartment: async (id: string, updates: unknown) => {
    state.updated.push({ id, updates })
    return { id, ...(updates as object) }
  },
  toggleArchiveDepartment: async (id: string, is_archived: boolean) => {
    state.updated.push({ id, updates: { is_archived } })
    return { id, is_archived }
  },
}))

const { POST, PATCH } = await import('./route')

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

beforeEach(() => {
  state.role = 'pnc_admin'
  state.departments = FOUR_DEEP.map((d) => ({ ...d }))
  state.created = []
  state.updated = []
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
