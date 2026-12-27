import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  role: 'pnc_admin' as string,
  created: [] as unknown[],
  updated: [] as unknown[],
  activatedAll: false,
  getError: null as unknown,
  createError: null as unknown,
  updateError: null as unknown,
}));

const MASTER_DATA = ['super_admin', 'pnc_admin', 'platform_admin'];
const REFUSED = 'You do not have access to do that.';

vi.mock('@/lib/rbac/guard', () => ({
  guard: async () =>
    MASTER_DATA.includes(state.role)
      ? { ok: true, caller: { userId: 'u1', role: state.role, originalRole: state.role } }
      : { ok: false, error: REFUSED },
}));

vi.mock('@/lib/employment-types/service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/employment-types/service')>(
    '@/lib/employment-types/service'
  );
  return {
    ...actual,
    getEmploymentTypes: async () => {
      if (state.getError) throw state.getError;
      return [];
    },
    createEmploymentType: async (input: unknown) => {
      if (state.createError) throw state.createError;
      state.created.push(input);
      return { id: 'empt-new', ...(input as object) };
    },
    updateEmploymentType: async (id: string, updates: unknown) => {
      if (state.updateError) throw state.updateError;
      state.updated.push({ id, updates });
      return { id, ...(updates as object) };
    },
    makeAllEmploymentTypesActive: async () => {
      if (state.createError) throw state.createError;
      state.activatedAll = true;
    },
  };
});

const { GET, POST, PATCH } = await import('./route');

const send = (
  handler: (req: NextRequest) => Promise<Response>,
  method: string,
  body: Record<string, unknown>
) =>
  handler(
    new NextRequest('http://localhost/api/employment-types', {
      method,
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  state.role = 'pnc_admin';
  state.created = [];
  state.updated = [];
  state.activatedAll = false;
  state.getError = null;
  state.createError = null;
  state.updateError = null;
});

describe('employment-types route error handling (#279)', () => {
  const DB_DETAIL = 'relation "employee_types" violates constraint "employee_types_internal_chk"';

  it('GET, POST, and PATCH return generic 500 messages without database details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    state.getError = new Error(DB_DETAIL);
    const getRes = await GET(new NextRequest('http://localhost/api/employment-types'));
    const getBody = await getRes.json();
    expect(getRes.status).toBe(500);
    expect(getBody).toEqual({ success: false, error: 'Failed to fetch employment types' });
    expect(JSON.stringify(getBody)).not.toContain('employee_types_internal_chk');

    state.createError = new Error(DB_DETAIL);
    const postRes = await send(POST, 'POST', { name: 'Visiting Faculty' });
    const postBody = await postRes.json();
    expect(postRes.status).toBe(500);
    expect(postBody).toEqual({ success: false, error: 'Failed to create employment type' });
    expect(JSON.stringify(postBody)).not.toContain('employee_types_internal_chk');

    state.updateError = new Error(DB_DETAIL);
    const patchRes = await send(PATCH, 'PATCH', { id: 'empt-001', name: 'Full-Time' });
    const patchBody = await patchRes.json();
    expect(patchRes.status).toBe(500);
    expect(patchBody).toEqual({ success: false, error: 'Failed to update employment type' });
    expect(JSON.stringify(patchBody)).not.toContain('employee_types_internal_chk');

    errSpy.mockRestore();
  });
});
