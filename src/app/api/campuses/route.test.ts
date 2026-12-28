import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  role: 'pnc_admin' as string,
  created: [] as unknown[],
  updated: [] as unknown[],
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

vi.mock('@/lib/campuses/service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/campuses/service')>(
    '@/lib/campuses/service'
  );
  return {
    ...actual,
    getCampuses: async () => {
      if (state.getError) throw state.getError;
      return [];
    },
    createCampus: async (input: unknown) => {
      if (state.createError) throw state.createError;
      state.created.push(input);
      return { id: 'camp-new', ...(input as object) };
    },
    updateCampus: async (id: string, updates: unknown) => {
      if (state.updateError) throw state.updateError;
      state.updated.push({ id, updates });
      return { id, ...(updates as object) };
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
    new NextRequest('http://localhost/api/campuses', {
      method,
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  state.role = 'pnc_admin';
  state.created = [];
  state.updated = [];
  state.getError = null;
  state.createError = null;
  state.updateError = null;
});

describe('campuses route error handling (#279)', () => {
  const DB_DETAIL = 'relation "ng_campuses" violates constraint "ng_campuses_internal_chk"';

  it('GET, POST, and PATCH return generic 500 messages without database details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    state.getError = new Error(DB_DETAIL);
    const getRes = await GET(new NextRequest('http://localhost/api/campuses'));
    const getBody = await getRes.json();
    expect(getRes.status).toBe(500);
    expect(getBody).toEqual({ success: false, error: 'Failed to fetch campuses' });
    expect(JSON.stringify(getBody)).not.toContain('ng_campuses_internal_chk');

    state.createError = new Error(DB_DETAIL);
    const postRes = await send(POST, 'POST', { name: 'Bhopal' });
    const postBody = await postRes.json();
    expect(postRes.status).toBe(500);
    expect(postBody).toEqual({ success: false, error: 'Failed to create campus' });
    expect(JSON.stringify(postBody)).not.toContain('ng_campuses_internal_chk');

    state.updateError = new Error(DB_DETAIL);
    const patchRes = await send(PATCH, 'PATCH', { id: 'camp-001', name: 'Bengaluru' });
    const patchBody = await patchRes.json();
    expect(patchRes.status).toBe(500);
    expect(patchBody).toEqual({ success: false, error: 'Failed to update campus' });
    expect(JSON.stringify(patchBody)).not.toContain('ng_campuses_internal_chk');

    errSpy.mockRestore();
  });
});

describe('PATCH /api/campuses: allowlisted fields (#252)', () => {
  it('drops fields the handler does not name', async () => {
    const res = await send(PATCH, 'PATCH', {
      id: 'camp-001',
      name: '  Bengaluru  ',
      status: 'closed',
      created_at: '1999-01-01T00:00:00.000Z',
      extra_column: 'ignored',
    });

    expect(res.status).toBe(200);
    expect(state.updated).toEqual([
      {
        id: 'camp-001',
        updates: { name: 'Bengaluru', status: 'closed' },
      },
    ]);
  });

  it('handles toggle_archive explicitly without forwarding extra fields', async () => {
    const res = await send(PATCH, 'PATCH', {
      id: 'camp-001',
      action: 'toggle_archive',
      is_archived: true,
      created_at: '1999-01-01',
    });

    expect(res.status).toBe(200);
    expect(state.updated).toEqual([{ id: 'camp-001', updates: { status: 'closed' } }]);
  });

  it('refuses invalid status, empty name, missing id, or only unrecognised fields', async () => {
    for (const body of [
      { id: 'camp-001', status: 'deleted' },
      { id: 'camp-001', name: '   ' },
      { name: 'Pune' },
      { id: 'camp-001', created_at: '1999-01-01' },
    ]) {
      state.updated = [];
      const res = await send(PATCH, 'PATCH', body);
      expect(res.status).toBe(400);
      expect(state.updated).toEqual([]);
    }
  });

  it('POST forwards only allowlisted fields and validates status', async () => {
    const okRes = await send(POST, 'POST', {
      name: '  Bhopal  ',
      status: 'active',
      created_at: '1999-01-01',
      extra_column: 'ignored',
    });
    expect(okRes.status).toBe(201);
    expect(state.created).toEqual([{ name: 'Bhopal', status: 'active' }]);

    state.created = [];
    const badRes = await send(POST, 'POST', { name: 'Bhopal', status: 'unknown' });
    expect(badRes.status).toBe(400);
    expect(state.created).toEqual([]);
  });

  it('refuses unauthorised roles with 403', async () => {
    state.role = 'employee';
    expect((await send(POST, 'POST', { name: 'Bhopal' })).status).toBe(403);
    expect((await send(PATCH, 'PATCH', { id: 'camp-001', name: 'Pune' })).status).toBe(403);
    expect(state.created).toEqual([]);
    expect(state.updated).toEqual([]);
  });
});
