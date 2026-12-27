import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  role: 'pnc_admin' as string,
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

vi.mock('@/lib/locations/service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/locations/service')>(
    '@/lib/locations/service'
  );
  return {
    ...actual,
    getLocations: async () => {
      if (state.getError) throw state.getError;
      return [];
    },
    getStates: async () => [],
    createLocation: async (input: unknown) => {
      if (state.createError) throw state.createError;
      return { id: 'loc-1', ...(input as object) };
    },
    updateLocation: async (id: string, updates: unknown) => {
      if (state.updateError) throw state.updateError;
      return { id, ...(updates as object) };
    },
  };
});

const { GET, POST, PATCH } = await import('./route');
const { LocationError } = await import('@/lib/locations/service');

const send = (
  handler: (req: NextRequest) => Promise<Response>,
  method: string,
  body: Record<string, unknown>
) =>
  handler(
    new NextRequest('http://localhost/api/locations', {
      method,
      body: JSON.stringify(body),
    })
  );

beforeEach(() => {
  state.role = 'pnc_admin';
  state.getError = null;
  state.createError = null;
  state.updateError = null;
});

describe('locations route error handling (#279)', () => {
  const DB_DETAIL = 'relation "ng_locations" violates constraint "ng_locations_internal_chk"';

  it('GET, POST, and PATCH return generic 500 messages without database details', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    state.getError = new Error(DB_DETAIL);
    const getRes = await GET(new NextRequest('http://localhost/api/locations'));
    const getBody = await getRes.json();
    expect(getRes.status).toBe(500);
    expect(getBody).toEqual({ success: false, error: 'Failed to fetch locations' });
    expect(JSON.stringify(getBody)).not.toContain('ng_locations_internal_chk');

    state.createError = new Error(DB_DETAIL);
    const postRes = await send(POST, 'POST', { name: 'Pune Campus' });
    const postBody = await postRes.json();
    expect(postRes.status).toBe(500);
    expect(postBody).toEqual({ success: false, error: 'Failed to create location' });
    expect(JSON.stringify(postBody)).not.toContain('ng_locations_internal_chk');

    state.updateError = new Error(DB_DETAIL);
    const patchRes = await send(PATCH, 'PATCH', { id: 'loc-1', name: 'Pune Hub' });
    const patchBody = await patchRes.json();
    expect(patchRes.status).toBe(500);
    expect(patchBody).toEqual({ success: false, error: 'Failed to update location' });
    expect(JSON.stringify(patchBody)).not.toContain('ng_locations_internal_chk');

    errSpy.mockRestore();
  });

  it('forwards mapped LocationError refusals with their status and message', async () => {
    state.createError = new LocationError('A location with that name already exists.', 409);
    const res = await send(POST, 'POST', { name: 'Pune Campus' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      success: false,
      error: 'A location with that name already exists.',
    });
  });
});
