import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  managerUpdates: [] as { patch: Record<string, unknown>; ids: string[] }[],
}))

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/lib/rbac/guard', () => ({
  guard: vi.fn(async () => ({ ok: true, caller: { userId: 'u-1', email: 'pnc@example.com', role: 'pnc_admin' } })),
  guardResource: vi.fn(async () => ({ ok: true, caller: { userId: 'u-1', email: 'pnc@example.com', role: 'pnc_admin' } })),
}))
vi.mock('@/lib/auth/allowedEmail', () => ({
  DEFAULT_ALLOWED_DOMAINS: ['example.com'],
  allowedEmailDomains: () => ['example.com'],
}))
vi.mock('@/lib/audit/service', () => ({
  getAuditTrail: vi.fn(async () => ({ data: [] })),
  recordAuditEvent: vi.fn(async () => null),
  recordAuditEvents: vi.fn(async () => []),
}))
vi.mock('@/lib/rbac/endPlatformAccess', () => ({
  endPlatformAccess: vi.fn(async () => ({ ok: true })),
}))

const EXISTING_EMPLOYEES = [
  {
    id: 'emp-head',
    email: 'asha.kumar@example.com',
    employee_code: null,
    name: 'Asha Kumar',
    employee_type: 'fte',
    employee_type_id: 'type-fte',
    joining_date: '2024-01-10',
    manager_id: null,
    team: 'Platform',
    status: 'active',
    confirmation_date: null,
    conversion_date: null,
    is_alumni: false,
    designation: null,
    seniority_level_id: null,
  },
  {
    id: 'emp-member',
    email: 'dev.mehta@example.com',
    employee_code: null,
    name: 'Dev Mehta',
    employee_type: 'fte',
    employee_type_id: 'type-fte',
    joining_date: '2024-06-01',
    manager_id: null,
    team: 'Platform',
    status: 'active',
    confirmation_date: null,
    conversion_date: null,
    is_alumni: false,
    designation: null,
    seniority_level_id: null,
  },
]

const fakeDb = {
  from: (table: string) => {
    if (table === 'employees') {
      return {
        select: () => ({
          order: () => ({
            range: async () => ({ data: EXISTING_EMPLOYEES, error: null }),
          }),
        }),
        update: (patch: Record<string, unknown>) => ({
          eq: () => ({
            select: async () => ({ data: [{ id: 'emp-member' }], error: null }),
          }),
          in: (_col: string, ids: string[]) => {
            state.managerUpdates.push({ patch, ids })
            return {
              select: async () => ({ data: ids.map((id) => ({ id })), error: null }),
            }
          },
        }),
      }
    }
    if (table === 'employee_types') {
      return {
        select: async () => ({ data: [{ id: 'type-fte', code: 'fte', name: 'Full-Time' }], error: null }),
      }
    }
    if (table === 'departments') {
      return {
        select: async () => ({ data: [{ name: 'Platform', is_archived: false }], error: null }),
      }
    }
    if (table === 'teams') {
      return {
        select: async () => ({ data: [{ id: 'team-1', name: 'Platform' }], error: null }),
      }
    }
    if (table === 'seniority_levels') {
      return {
        select: async () => ({ data: [], error: null }),
      }
    }
    return { select: async () => ({ data: [], error: null }) }
  },
}

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: vi.fn(async () => fakeDb),
}))

import { runEmployeeImport } from './importActions'

describe('runEmployeeImport — manager_source', () => {
  beforeEach(() => {
    state.managerUpdates = []
  })

  it('marks a manager set by import as explicit', async () => {
    const csv = [
      'email,manager_email',
      'dev.mehta@example.com,asha.kumar@example.com',
    ].join('\n')

    const res = await runEmployeeImport(csv)
    expect(res).toEqual({ ok: true, created: 0, updated: 1, unchanged: 0 })
    expect(state.managerUpdates).toHaveLength(1)
    expect(state.managerUpdates[0]).toMatchObject({
      ids: ['emp-member'],
      patch: {
        manager_id: 'emp-head',
        manager_source: 'explicit',
      },
    })
  })
})
