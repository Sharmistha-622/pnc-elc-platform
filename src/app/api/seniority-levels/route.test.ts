import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Issue #251. Maintaining the seniority levels is Super Admin and PnC Admin
// only — narrower than the `masterData` the other lookup lists carry, so a
// Platform Admin session is refused here although it maintains departments,
// campuses and employment types.

const state = vi.hoisted(() => ({
  role: 'pnc_admin' as string,
  created: [] as unknown[],
  updated: [] as unknown[],
}))

const ALLOWED = ['super_admin', 'pnc_admin']
const REFUSED = 'You do not have access to do that.'

vi.mock('@/lib/rbac/guard', () => ({
  guard: async (allowed: unknown) => {
    // Every write here asks for `seniorityLevels` and nothing else.
    if (allowed !== 'seniorityLevels') throw new Error(`unexpected guard: ${String(allowed)}`)
    return ALLOWED.includes(state.role)
      ? { ok: true, caller: { userId: 'u1', role: state.role, originalRole: state.role } }
      : { ok: false, error: REFUSED }
  },
}))

vi.mock('@/lib/seniority-levels/service', async () => ({
  ...(await vi.importActual<typeof import('@/lib/seniority-levels/service')>(
    '@/lib/seniority-levels/service',
  )),
  getSeniorityLevels: async () => [],
  createSeniorityLevel: async (input: unknown) => {
    state.created.push(input)
    return { id: 'new', ...(input as object) }
  },
  updateSeniorityLevel: async (id: string, updates: unknown) => {
    state.updated.push({ id, updates })
    return { id, ...(updates as object) }
  },
  archiveSeniorityLevel: async (id: string, is_archived: boolean) => {
    state.updated.push({ id, updates: { is_archived } })
    return { id, is_archived }
  },
}))

const { POST, PATCH } = await import('./route')

type Handler = (req: NextRequest) => Promise<Response>

const send = (handler: Handler, body: Record<string, unknown>) =>
  handler(
    new NextRequest('http://localhost/api/seniority-levels', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  )

beforeEach(() => {
  state.role = 'pnc_admin'
  state.created = []
  state.updated = []
})

describe('POST /api/seniority-levels', () => {
  it('adds a level', async () => {
    const res = await send(POST, { name: '  Lead  ', rank: 3, description: ' Leads a team ' })
    expect(res.status).toBe(201)
    expect(state.created).toEqual([{ name: 'Lead', rank: 3, description: ' Leads a team ' }])
  })

  it.each([
    ['platform_admin'],
    ['platform_ops'],
    ['pnc_ops'],
    ['fin_admin'],
    ['employee'],
  ])('refuses %s, and writes nothing', async (role) => {
    state.role = role
    const res = await send(POST, { name: 'Lead', rank: 3 })
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ success: false, error: REFUSED })
    expect(state.created).toEqual([])
  })

  it('refuses a level with no name', async () => {
    for (const name of [undefined, '', '   ', 7]) {
      state.created = []
      const res = await send(POST, { name, rank: 1 })
      expect(res.status).toBe(400)
      expect(state.created).toEqual([])
    }
  })

  it('refuses a position that is not a whole number of 1 or more', async () => {
    for (const rank of [undefined, 0, -1, 1.5, 'top', null, {}]) {
      state.created = []
      const res = await send(POST, { name: 'Lead', rank })
      expect(res.status).toBe(400)
      expect(await res.json()).toMatchObject({ error: expect.stringContaining('position') })
      expect(state.created).toEqual([])
    }
  })

  it('takes a position sent as a numeric string, the way a form sends it', async () => {
    const res = await send(POST, { name: 'Lead', rank: '3' })
    expect(res.status).toBe(201)
    expect(state.created).toEqual([expect.objectContaining({ rank: 3 })])
  })
})

describe('PATCH /api/seniority-levels', () => {
  it('drops anything the handler does not name', async () => {
    const res = await send(PATCH, {
      id: 'l1',
      name: 'Principal',
      rank: 2,
      description: 'Sets direction',
      is_archived: false,
      // Not the handler's to write.
      created_at: '1999-01-01',
      pay_band: 'B3',
    })
    expect(res.status).toBe(200)
    expect(state.updated).toEqual([
      {
        id: 'l1',
        updates: { name: 'Principal', rank: 2, description: 'Sets direction', is_archived: false },
      },
    ])
  })

  it('refuses a Platform Admin, and writes nothing', async () => {
    state.role = 'platform_admin'
    const res = await send(PATCH, { id: 'l1', name: 'Principal' })
    expect(res.status).toBe(403)
    expect(state.updated).toEqual([])
  })

  it('archives and restores through one action', async () => {
    expect((await send(PATCH, { id: 'l1', action: 'toggle_archive', is_archived: true })).status).toBe(200)
    expect(state.updated).toEqual([{ id: 'l1', updates: { is_archived: true } }])
  })

  it('refuses a rename to nothing, a bad position, no id, and an empty body', async () => {
    for (const body of [{ id: 'l1', name: '  ' }, { id: 'l1', rank: 0 }, { name: 'Lead' }, { id: 'l1' }]) {
      state.updated = []
      const res = await send(PATCH, body)
      expect(res.status).toBe(400)
      expect(state.updated).toEqual([])
    }
  })
})
