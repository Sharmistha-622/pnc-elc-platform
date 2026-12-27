import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// What the preview shows is what a save would move (`apply_hod_sweep`), and
// reading it is `teamStructure`. `manager_id` decides who may open a person's
// appraisal and feedback, so a wrong list here misleads somebody into
// granting that.

const DEPT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PARENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const HEAD = '11111111-1111-4111-8111-111111111111'
const EXITED = '22222222-2222-4222-8222-222222222222'
const PARENT_HEAD = '33333333-3333-4333-8333-333333333333'
const BOSS = '44444444-4444-4444-8444-444444444444'

type Row = Record<string, string | null>

const state = vi.hoisted(() => ({
  role: 'pnc_admin' as string,
  employees: [] as Record<string, string | null>[],
  departments: [] as Record<string, string | null>[],
  claim: [] as Record<string, unknown>[],
  inherited: null as string | null,
  calls: [] as { fn: string; args: unknown }[],
  failing: null as string | null,
}))

const REFUSED = 'You do not have access to do that.'

vi.mock('@/lib/rbac/guard', () => ({
  guard: async (allowed: unknown) =>
    allowed === 'teamStructure' && ['super_admin', 'pnc_admin'].includes(state.role)
      ? { ok: true, caller: { userId: 'u1', role: state.role, originalRole: state.role } }
      : { ok: false, error: REFUSED },
}))

const DB_ERROR = { code: 'XX000', message: 'relation detail' }

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: async () => ({
    from: (table: 'employees' | 'departments') => {
      let rows: Row[] = state[table]
      const query = {
        select: () => query,
        // Postgres matches a uuid in either case and returns it lower-case.
        eq: (column: string, value: string) => {
          rows = rows.filter((row) => row[column]?.toLowerCase() === value.toLowerCase())
          return query
        },
        maybeSingle: async () =>
          state.failing === table ? { data: null, error: DB_ERROR } : { data: rows[0] ?? null, error: null },
      }
      return query
    },
    rpc: async (fn: string, args: unknown) => {
      state.calls.push({ fn, args })
      if (state.failing === fn) return { data: null, error: DB_ERROR }
      return { data: fn === 'hod_claim_set' ? state.claim : state.inherited, error: null }
    },
  }),
}))

const { GET } = await import('./route')

const preview = (query: Record<string, string>) =>
  GET(new NextRequest(`http://localhost/api/departments/hod-preview?${new URLSearchParams(query)}`))

const member = (
  employee_id: string,
  employee_name: string,
  skip_reason: string | null = null,
  current_manager_id: string | null = null,
) => ({ employee_id, employee_name, current_manager_id, claimed: skip_reason === null, skip_reason })

beforeEach(() => {
  state.role = 'pnc_admin'
  state.employees = [
    { id: HEAD, name: 'Asha Kumar', status: 'active', manager_id: BOSS },
    { id: EXITED, name: 'Ravi Menon', status: 'exited', manager_id: BOSS },
  ]
  state.departments = [{ id: DEPT, parent_id: PARENT }]
  state.claim = []
  state.inherited = null
  state.calls = []
  state.failing = null
})

describe('GET /api/departments/hod-preview', () => {
  it('is refused for a Platform Admin, before the database is asked', async () => {
    state.role = 'platform_admin'
    const res = await preview({ departmentId: DEPT, headId: HEAD })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ success: false, error: REFUSED })
    expect(state.calls).toEqual([])
  })

  it.each([
    ['no department', { headId: HEAD }],
    ['a department that is not a uuid', { departmentId: 'finance', headId: HEAD }],
    ['a head that is not a uuid', { departmentId: DEPT, headId: 'asha' }],
    ['an empty head', { departmentId: DEPT, headId: '' }],
    ['a head who has left', { departmentId: DEPT, headId: EXITED }],
  ])('refuses %s', async (_, query) => {
    const res = await preview(query as Record<string, string>)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ success: false, error: expect.any(String) })
    expect(state.calls).toEqual([])
  })

  it('splits the claim set into moving and keeping', async () => {
    state.claim = [
      member('e1', 'Dev Mehta'),
      member('e2', 'Reena Shah', 'explicit', BOSS),
      member('e3', 'Sunil Rao', 'manages_the_head'),
      member(HEAD, 'Asha Kumar', 'is_the_head', BOSS),
    ]
    const res = await preview({ departmentId: DEPT, headId: HEAD })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      success: true,
      data: {
        moving: [{ id: 'e1', name: 'Dev Mehta' }],
        keeping: [
          { id: 'e2', name: 'Reena Shah', reason: 'explicit' },
          { id: 'e3', name: 'Sunil Rao', reason: 'manages_the_head' },
        ],
        headHasNoManager: false,
        newHead: { id: HEAD, name: 'Asha Kumar' },
        clearing: false,
      },
    })
    expect(state.calls).toEqual([
      { fn: 'hod_claim_set', args: { p_department_id: DEPT, p_new_head: HEAD } },
    ])
  })

  it('does not count somebody who already reports to that head as moving', async () => {
    state.claim = [member('e1', 'Dev Mehta', null, HEAD), member('e4', 'Meera Iyer', null, BOSS)]
    const { data } = await (await preview({ departmentId: DEPT, headId: HEAD })).json()
    expect(data.moving).toEqual([{ id: 'e4', name: 'Meera Iyer' }])
    expect(data.keeping).toEqual([])
  })

  it('reads an upper-case head id as the same person the save would', async () => {
    const head = 'abcdefab-cdef-4abc-8def-abcdefabcdef'
    state.employees = [{ id: head, name: 'Asha Kumar', status: 'active', manager_id: BOSS }]
    state.claim = [member('e1', 'Dev Mehta', null, head), member('e4', 'Meera Iyer', null, BOSS)]
    const { data } = await (await preview({ departmentId: DEPT, headId: head.toUpperCase() })).json()
    expect(data.moving).toEqual([{ id: 'e4', name: 'Meera Iyer' }])
    expect(state.calls).toEqual([
      { fn: 'hod_claim_set', args: { p_department_id: DEPT, p_new_head: head } },
    ])
  })

  it('returns empty lists for a department with nobody in it', async () => {
    const res = await preview({ departmentId: DEPT, headId: HEAD })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      success: true,
      data: {
        moving: [],
        keeping: [],
        headHasNoManager: false,
        newHead: { id: HEAD, name: 'Asha Kumar' },
        clearing: false,
      },
    })
  })

  it('reports when the chosen head has no manager of their own', async () => {
    state.employees[0].manager_id = null
    const { data } = await (await preview({ departmentId: DEPT, headId: HEAD })).json()
    expect(data.headHasNoManager).toBe(true)
  })

  it('previews clearing the head against the head the team would then inherit', async () => {
    state.inherited = PARENT_HEAD
    state.employees.push({ id: PARENT_HEAD, name: 'Mira Nair', status: 'active', manager_id: BOSS })
    state.claim = [member('e1', 'Dev Mehta', null, HEAD), member('e4', 'Meera Iyer', null, PARENT_HEAD)]
    const { data } = await (await preview({ departmentId: DEPT })).json()
    expect(state.calls).toEqual([
      { fn: 'department_head_for', args: { p_department_id: PARENT } },
      { fn: 'hod_claim_set', args: { p_department_id: DEPT, p_new_head: PARENT_HEAD } },
    ])
    expect(data).toEqual({
      moving: [{ id: 'e1', name: 'Dev Mehta' }],
      keeping: [],
      headHasNoManager: false,
      newHead: { id: PARENT_HEAD, name: 'Mira Nair' },
      clearing: true,
    })
  })

  it('previews clearing the head of a top-level team as leaving its people with no manager', async () => {
    state.departments = [{ id: DEPT, parent_id: null }]
    state.claim = [member('e1', 'Dev Mehta', null, HEAD), member('e4', 'Meera Iyer')]
    const { data } = await (await preview({ departmentId: DEPT })).json()
    expect(state.calls).toEqual([
      { fn: 'hod_claim_set', args: { p_department_id: DEPT, p_new_head: null } },
    ])
    expect(data.moving).toEqual([{ id: 'e1', name: 'Dev Mehta' }])
    expect(data).toMatchObject({ newHead: null, clearing: true })
  })

  it('answers 500 when the inherited head cannot be named', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.inherited = PARENT_HEAD
    state.failing = 'employees'
    expect((await preview({ departmentId: DEPT })).status).toBe(500)
    log.mockRestore()
  })

  it.each([
    ['hod_claim_set', { departmentId: DEPT, headId: HEAD }],
    ['employees', { departmentId: DEPT, headId: HEAD }],
    ['departments', { departmentId: DEPT }],
    ['department_head_for', { departmentId: DEPT }],
  ])('answers 500 without repeating the database when %s fails', async (failing, query) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.failing = failing
    const res = await preview(query as Record<string, string>)
    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body.success).toBe(false)
    expect(body.error).not.toContain('relation detail')
    log.mockRestore()
  })
})
