import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCreateServerSupabaseClient, mockProfileAccess } = vi.hoisted(() => ({
  mockCreateServerSupabaseClient: vi.fn(),
  mockProfileAccess: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: mockCreateServerSupabaseClient,
}))

vi.mock('./access', () => ({
  profileAccess: mockProfileAccess,
}))

import { getProfileData } from './getProfileData'

interface Fixture {
  employee: Record<string, unknown> | null
  departments: Record<string, unknown>[]
}

const team = (id: string, name: string, head: string | null, parent: string | null = null) => ({
  id,
  name,
  parent_id: parent,
  head_of_department_id: head,
  is_archived: false,
})

function makeSupabase(fixture: Fixture) {
  return {
    from: (table: string) => {
      if (table === 'employees') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: fixture.employee, error: null }),
            }),
          }),
        }
      }
      if (table === 'departments') {
        return {
          select: () => ({
            order: async () => ({ data: fixture.departments, error: null }),
          }),
        }
      }
      if (table === 'employee_profiles') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }
      }
      return {
        select: () => ({
          order: async () => ({ data: [], error: null }),
        }),
      }
    },
  }
}

describe('getProfileData — head of department and reporting line', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockProfileAccess.mockResolvedValue({ general: true, identity: false })
  })

  it('reports the department this person heads', async () => {
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabase({
        employee: {
          id: 'emp-1',
          name: 'Asha Kumar',
          email: 'asha.kumar@example.com',
          joining_date: '2024-01-10',
          status: 'active',
          team: 'Platform',
          manager_source: 'explicit',
          manager: null,
          employee_types: { name: 'Full-Time' },
          teams: { name: 'Platform' },
        },
        departments: [team('d1', 'Platform', 'emp-1')],
      })
    )

    const result = await getProfileData('emp-1')
    expect(result.employee?.headsDepartment).toBe('Platform')
  })

  it('reports who they report to, and that it came from the department head', async () => {
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabase({
        employee: {
          id: 'emp-2',
          name: 'Dev Mehta',
          email: 'dev.mehta@example.com',
          joining_date: '2024-05-01',
          status: 'active',
          team: 'Platform',
          manager_source: 'department_head',
          manager: { name: 'Asha Kumar' },
          employee_types: { name: 'Full-Time' },
          teams: { name: 'Platform' },
        },
        departments: [],
      })
    )

    const result = await getProfileData('emp-2')
    expect(result.employee?.reportsTo).toEqual({
      name: 'Asha Kumar',
      source: 'department_head',
      headOf: null,
    })
  })

  it.each([
    ['their own team', 'emp-head', null, 'Payments'],
    ['the team above, when their own has no head', null, 'emp-head', 'Platform'],
    ['no team, when a different person heads theirs', 'emp-other', 'emp-head', null],
  ])('names %s as the one the manager heads', async (_, own, above, expected) => {
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabase({
        employee: {
          id: 'emp-2',
          name: 'Dev Mehta',
          joining_date: '2024-05-01',
          status: 'active',
          department_id: 'd2',
          manager_id: 'emp-head',
          manager_source: 'department_head',
          manager: { name: 'Asha Kumar' },
        },
        departments: [team('d1', 'Platform', above), team('d2', 'Payments', own, 'd1')],
      })
    )

    const result = await getProfileData('emp-2')
    expect(result.employee?.reportsTo?.headOf).toBe(expected)
  })

  it('reports an explicitly set manager as explicit', async () => {
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabase({
        employee: {
          id: 'emp-3',
          name: 'Kiran Rao',
          email: 'kiran.rao@example.com',
          joining_date: '2024-06-01',
          status: 'active',
          team: 'Platform',
          manager_source: 'explicit',
          manager: { name: 'Mira Nair' },
          employee_types: { name: 'Full-Time' },
          teams: { name: 'Platform' },
        },
        departments: [],
      })
    )

    const result = await getProfileData('emp-3')
    expect(result.employee?.reportsTo).toEqual({
      name: 'Mira Nair',
      source: 'explicit',
      headOf: null,
    })
  })

  it('returns nulls for someone with no manager and no department', async () => {
    mockCreateServerSupabaseClient.mockResolvedValue(
      makeSupabase({
        employee: {
          id: 'emp-4',
          name: 'Tanvi Joshi',
          email: 'tanvi.joshi@example.com',
          joining_date: '2025-01-15',
          status: 'active',
          team: null,
          manager_source: 'explicit',
          manager: null,
          employee_types: { name: 'Intern' },
          teams: null,
        },
        departments: [],
      })
    )

    const result = await getProfileData('emp-4')
    expect(result.employee?.headsDepartment).toBeNull()
    expect(result.employee?.reportsTo).toBeNull()
  })
})
