import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  record: {} as Record<string, unknown>,
  existingEmployee: null as { id: string } | null,
  writes: [] as { kind: 'insert' | 'update'; payload: Record<string, unknown> }[],
}))

vi.mock('./db', () => {
  // Every table answers empty except the two this test is about.
  const query = (table: string) => {
    let data: unknown = null
    const chain: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) => resolve({ data, error: null }),
    }
    for (const method of ['select', 'eq', 'in', 'like', 'order', 'limit', 'insert', 'update', 'upsert', 'single', 'maybeSingle']) {
      chain[method] = () => chain
    }
    if (table === 'onboarding_records') data = state.record
    if (table === 'employees') {
      data = state.existingEmployee
      for (const kind of ['insert', 'update'] as const) {
        chain[kind] = (payload: Record<string, unknown>) => {
          state.writes.push({ kind, payload })
          data = { id: 'emp-new' }
          return chain
        }
      }
    }
    return chain
  }
  return {
    onboardingDb: () => ({ from: query }),
    assertOk: () => {},
    isUuid: () => true,
    mapRecord: (row: unknown) => row,
    RECORD_SELECT: '*',
  }
})
vi.mock('@/lib/audit/events', () => ({
  auditOnboarding: { accountProvisioned: vi.fn() },
  auditLetters: {},
}))
vi.mock('./invitation-email', () => ({ sendOnboardingApprovedEmail: vi.fn() }))

import { provisionOfficialAccount } from './service'

const MANAGER_ID = '00000000-0000-0000-0000-0000000000a1'

beforeEach(() => {
  state.writes = []
  state.existingEmployee = null
  state.record = {
    id: '00000000-0000-0000-0000-0000000000b1',
    candidate_name: 'Dev Mehta',
    personal_email: 'dev.mehta@example.com',
    joining_date: '2026-06-01',
    status: 'approved',
    manager_id: MANAGER_ID,
  }
})

const provision = async () => {
  await provisionOfficialAccount('00000000-0000-0000-0000-0000000000b1')
  expect(state.writes).toHaveLength(1)
  return state.writes[0]
}

describe('the manager written when a joiner is provisioned', () => {
  it.each([
    ['a new person', null, 'insert'],
    ['a person already on the roster', { id: 'emp-old' }, 'update'],
  ] as const)('is marked as set directly for %s', async (_label, existing, kind) => {
    state.existingEmployee = existing
    const write = await provision()
    expect(write.kind).toBe(kind)
    expect(write.payload).toMatchObject({ manager_id: MANAGER_ID, manager_source: 'explicit' })
  })

  it('is not sent when the record names none, so an existing line stands', async () => {
    state.existingEmployee = { id: 'emp-old' }
    state.record.manager_id = null
    const write = await provision()
    expect(write.payload).not.toHaveProperty('manager_id')
    expect(write.payload).not.toHaveProperty('manager_source')
  })
})
