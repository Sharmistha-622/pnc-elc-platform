import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachDepartmentHeadcounts,
  totalDepartmentHeadcount,
  type HeadcountEmployee,
} from './headcount';
import type { Department } from './types';

const mockState = vi.hoisted(() => ({
  departments: [] as Omit<Department, 'employee_count'>[],
  directoryRows: [] as HeadcountEmployee[],
  directoryError: null as { code?: string; message?: string } | null,
  legacyDirectoryRows: [] as HeadcountEmployee[],
  employeeLookup: null as { id: string; name: string } | null,
  employeeLookupError: null as { code?: string; message?: string } | null,
}));

vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: async () => ({
    from: (table: string) => {
      if (table === 'departments') {
        return {
          select: () => ({
            order: async () => ({ data: mockState.departments, error: null }),
          }),
        };
      }
      if (table === 'directory') {
        return {
          select: (columns: string) => ({
            eq: async () => {
              if (columns.includes('department_id')) {
                if (mockState.directoryError) {
                  return { data: null, error: mockState.directoryError };
                }
                return { data: mockState.directoryRows, error: null };
              }
              return { data: mockState.legacyDirectoryRows, error: null };
            },
          }),
        };
      }
      if (table === 'employees') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: mockState.employeeLookup,
                  error: mockState.employeeLookupError,
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

const { getDepartments, headRefusal } = await import('./service');

const baseDept = (
  id: string,
  name: string,
  overrides: Partial<Omit<Department, 'employee_count'>> = {}
): Omit<Department, 'employee_count'> => ({
  id,
  name,
  parent_id: null,
  head_of_department_id: null,
  head_of_department_name: null,
  description: null,
  is_archived: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

beforeEach(() => {
  mockState.departments = [];
  mockState.directoryRows = [];
  mockState.directoryError = null;
  mockState.legacyDirectoryRows = [];
  mockState.employeeLookup = null;
  mockState.employeeLookupError = null;
});

describe('attachDepartmentHeadcounts & totalDepartmentHeadcount (#274)', () => {
  it('counts active employees per department, ignoring exited staff', () => {
    const depts = [baseDept('d-eng', 'Engineering'), baseDept('d-fin', 'Finance')];
    const staff: HeadcountEmployee[] = [
      { department_id: 'd-eng', team: 'Engineering', status: 'active' },
      { department_id: 'd-eng', team: 'Engineering', status: 'active' },
      { department_id: 'd-eng', team: 'Engineering', status: 'exited' },
      { department_id: 'd-fin', team: 'Finance', status: 'active' },
    ];

    const result = attachDepartmentHeadcounts(depts, staff);
    expect(result.map((d) => ({ id: d.id, count: d.employee_count }))).toEqual([
      { id: 'd-eng', count: 2 },
      { id: 'd-fin', count: 1 },
    ]);
    expect(totalDepartmentHeadcount(result)).toBe(3);
  });

  it('falls back to case-insensitive team name when department_id is null', () => {
    const depts = [baseDept('d-pnc', 'PnC'), baseDept('d-ai', 'AI LAB')];
    const staff: HeadcountEmployee[] = [
      { department_id: null, team: 'pnc', status: 'active' },
      { department_id: null, team: 'AI Lab', status: 'active' },
      { department_id: null, team: 'None', status: 'active' },
    ];

    const result = attachDepartmentHeadcounts(depts, staff);
    expect(result.map((d) => ({ id: d.id, count: d.employee_count }))).toEqual([
      { id: 'd-pnc', count: 1 },
      { id: 'd-ai', count: 1 },
    ]);
    expect(totalDepartmentHeadcount(result)).toBe(2);
  });

  it('rolls sub-team members up to parent departments without double-counting in the total tile', () => {
    const depts = [
      baseDept('d-ceo', 'CEO Office'),
      baseDept('d-plat', 'Platform Dev', { parent_id: 'd-ceo' }),
      baseDept('d-ops', 'Platform Ops', { parent_id: 'd-plat' }),
      baseDept('d-fin', 'Finance'),
    ];
    const staff: HeadcountEmployee[] = [
      { department_id: 'd-ceo', status: 'active' },
      { department_id: 'd-plat', status: 'active' },
      { department_id: 'd-plat', status: 'active' },
      { department_id: 'd-ops', status: 'active' },
      { department_id: 'd-fin', status: 'active' },
    ];

    const result = attachDepartmentHeadcounts(depts, staff);
    expect(result.map((d) => ({ id: d.id, count: d.employee_count }))).toEqual([
      { id: 'd-ceo', count: 4 },
      { id: 'd-plat', count: 3 },
      { id: 'd-ops', count: 1 },
      { id: 'd-fin', count: 1 },
    ]);
    expect(totalDepartmentHeadcount(result)).toBe(5);
  });
});

describe('getDepartments (#274)', () => {
  it('returns computed active employee counts per department and tile total matches active staff', async () => {
    mockState.departments = [
      baseDept('d-ceo', 'CEO Office'),
      baseDept('d-fin', 'Finance'),
      baseDept('d-old', 'Legacy Ops', { is_archived: true }),
    ];
    mockState.directoryRows = [
      { department_id: 'd-ceo', team: 'CEO Office', status: 'active' },
      { department_id: 'd-ceo', team: 'CEO Office', status: 'active' },
      { department_id: 'd-fin', team: 'Finance', status: 'active' },
    ];

    const all = await getDepartments(true);
    expect(all.map((d) => ({ name: d.name, count: d.employee_count }))).toEqual([
      { name: 'CEO Office', count: 2 },
      { name: 'Finance', count: 1 },
      { name: 'Legacy Ops', count: 0 },
    ]);
    expect(totalDepartmentHeadcount(all)).toBe(3);

    const activeOnly = await getDepartments(false);
    expect(activeOnly.map((d) => d.name)).toEqual(['CEO Office', 'Finance']);
    expect(totalDepartmentHeadcount(activeOnly)).toBe(3);
  });

  it('falls back to matching by team name when directory predates department_id', async () => {
    mockState.departments = [baseDept('d-growth', 'Growth')];
    mockState.directoryError = { code: '42703', message: 'column department_id does not exist' };
    mockState.legacyDirectoryRows = [
      { team: 'Growth', status: 'active' },
      { team: 'Growth', status: 'active' },
    ];

    const result = await getDepartments(true);
    expect(result[0].employee_count).toBe(2);
  });
});

describe('headRefusal (#275)', () => {
  const VALID_ID = '11111111-1111-4111-8111-111111111111';

  it('refuses non-UUID values', async () => {
    for (const bad of ['nitin', '', null, 123, {}]) {
      expect(await headRefusal(bad)).toEqual({
        error: 'That head of department is not valid.',
      });
    }
  });

  it('refuses a UUID with no matching active employee', async () => {
    mockState.employeeLookup = null;
    expect(await headRefusal(VALID_ID)).toEqual({
      error: 'The head of department must be an active employee.',
    });
  });

  it('returns the active employee when found', async () => {
    mockState.employeeLookup = { id: VALID_ID, name: 'Asha Rao' };
    expect(await headRefusal(VALID_ID)).toEqual({
      employee: { id: VALID_ID, name: 'Asha Rao' },
    });
  });

  it('throws a safe error without leaking database details on lookup failure', async () => {
    mockState.employeeLookupError = { code: '42501', message: 'internal rls detail' };
    await expect(headRefusal(VALID_ID)).rejects.toThrow(
      'The head of department could not be checked.'
    );
  });
});
