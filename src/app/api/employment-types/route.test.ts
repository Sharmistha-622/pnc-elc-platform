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

describe('PATCH /api/employment-types: allowlisted fields (#252)', () => {
  it('drops fields the handler does not name', async () => {
    const res = await send(PATCH, 'PATCH', {
      id: 'empt-001',
      code: '  fte  ',
      name: '  Full-Time Employee (FTE)  ',
      description: '  Salaried role  ',
      status: 'archived',
      created_at: '1999-01-01T00:00:00.000Z',
      updated_at: '1999-01-01T00:00:00.000Z',
      extra_column: 'ignored',
    });

    expect(res.status).toBe(200);
    expect(state.updated).toEqual([
      {
        id: 'empt-001',
        updates: {
          code: 'fte',
          name: 'Full-Time Employee (FTE)',
          description: 'Salaried role',
          status: 'archived',
        },
      },
    ]);
  });

  it('handles toggle_archive explicitly without forwarding extra fields', async () => {
    const res = await send(PATCH, 'PATCH', {
      id: 'empt-001',
      action: 'toggle_archive',
      is_archived: true,
      created_at: '1999-01-01',
    });

    expect(res.status).toBe(200);
    expect(state.updated).toEqual([{ id: 'empt-001', updates: { status: 'archived' } }]);
  });

  it('refuses invalid status, empty name/code, non-text description, missing id, or only unrecognised fields', async () => {
    for (const body of [
      { id: 'empt-001', status: 'deleted' },
      { id: 'empt-001', name: '   ' },
      { id: 'empt-001', code: '   ' },
      { id: 'empt-001', description: 42 },
      { name: 'Contractor' },
      { id: 'empt-001', created_at: '1999-01-01' },
    ]) {
      state.updated = [];
      const res = await send(PATCH, 'PATCH', body);
      expect(res.status).toBe(400);
      expect(state.updated).toEqual([]);
    }
  });

  it('POST forwards only allowlisted fields and validates status', async () => {
    const okRes = await send(POST, 'POST', {
      code: '  visiting  ',
      name: '  Visiting Faculty  ',
      description: '  Term appointment  ',
      status: 'active',
      created_at: '1999-01-01',
      extra_column: 'ignored',
    });
    expect(okRes.status).toBe(201);
    expect(state.created).toEqual([
      {
        code: 'visiting',
        name: 'Visiting Faculty',
        description: 'Term appointment',
        status: 'active',
      },
    ]);

    state.created = [];
    const badRes = await send(POST, 'POST', { name: 'Visiting Faculty', status: 'unknown' });
    expect(badRes.status).toBe(400);
    expect(state.created).toEqual([]);
  });

  it('refuses unauthorised roles with 403', async () => {
    state.role = 'employee';
    expect((await send(POST, 'POST', { name: 'Visiting Faculty' })).status).toBe(403);
    expect((await send(PATCH, 'PATCH', { id: 'empt-001', status: 'archived' })).status).toBe(403);
    expect(state.created).toEqual([]);
    expect(state.updated).toEqual([]);
  });
});
