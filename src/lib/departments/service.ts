// The server client, bound to the caller's session. These run inside API
// route handlers, where the browser client has no session and was querying
// as the anonymous role — which the database no longer serves.
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { isUuid } from '@/lib/offboarding/records';
import { MOVE_REFUSALS } from '@/lib/org/teamTree';
import {
  attachDepartmentHeadcounts,
  totalDepartmentHeadcount,
  type HeadcountEmployee,
} from './headcount';
import { Department, CreateDepartmentInput, UpdateDepartmentInput } from './types';

export { attachDepartmentHeadcounts, totalDepartmentHeadcount, type HeadcountEmployee };

// Default initial state matching the requested 10 NavGurukul departments
export const DEFAULT_DEPARTMENTS: Department[] = [
  {
    id: 'dept-001',
    name: 'AI LAB',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Artificial Intelligence, LLM research, and automation lab',
    is_archived: false,
    employee_count: 14,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-002',
    name: 'CEO Office',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Executive strategy, leadership, and institutional coordination',
    is_archived: false,
    employee_count: 5,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-003',
    name: 'Finance',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Financial operations, accounts, audit, compliance, and payroll',
    is_archived: false,
    employee_count: 8,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-004',
    name: 'Growth',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Strategic expansion, partnerships, fundraising, and student admissions',
    is_archived: false,
    employee_count: 12,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-005',
    name: 'PnC',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'People & Culture (HR, Talent acquisition, Onboarding, and Lifecycle)',
    is_archived: false,
    employee_count: 10,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-006',
    name: 'Residential',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Residential campus management, student facilities, and campus operations',
    is_archived: false,
    employee_count: 22,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-007',
    name: 'Sama',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Sama initiative, social inclusion, and gender transformative programs',
    is_archived: false,
    employee_count: 9,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-008',
    name: 'SOSC',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'School of Software Development / Open Source community programs',
    is_archived: false,
    employee_count: 16,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-009',
    name: 'Tech & Product',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Engineering, product architecture, platform services, and IT infrastructure',
    is_archived: false,
    employee_count: 28,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'dept-010',
    name: 'Zuvy',
    head_of_department_id: null,
    head_of_department_name: null,
    description: 'Zuvy learning portal, placement tracking, and technical upskilling',
    is_archived: false,
    employee_count: 15,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  },
];

// In-memory runtime cache
let memoryDepartments: Department[] = [...DEFAULT_DEPARTMENTS];

// Postgres "undefined column" / "undefined table" and PostgREST schema-cache equivalents.
const MISSING_COLUMN_CODES = new Set(['42703', 'PGRST204']);
const MISSING_RELATION_CODES = new Set(['42P01', 'PGRST205']);

async function fetchActiveDirectoryStaff(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>
): Promise<HeadcountEmployee[]> {
  const primary = await supabase
    .from('directory')
    .select('department_id, team, status')
    .eq('status', 'active');
  if (!primary.error) return (primary.data ?? []) as HeadcountEmployee[];

  if (MISSING_COLUMN_CODES.has(primary.error.code ?? '')) {
    const legacy = await supabase
      .from('directory')
      .select('team, status')
      .eq('status', 'active');
    if (!legacy.error) return (legacy.data ?? []) as HeadcountEmployee[];
  }

  if (MISSING_RELATION_CODES.has(primary.error.code ?? '')) {
    const empPrimary = await supabase
      .from('employees')
      .select('department_id, team, status')
      .eq('status', 'active');
    if (!empPrimary.error) return (empPrimary.data ?? []) as HeadcountEmployee[];
    if (MISSING_COLUMN_CODES.has(empPrimary.error.code ?? '')) {
      const empLegacy = await supabase
        .from('employees')
        .select('team, status')
        .eq('status', 'active');
      if (!empLegacy.error) return (empLegacy.data ?? []) as HeadcountEmployee[];
    }
  }

  console.error('department headcount lookup failed', { code: primary.error.code ?? null });
  return [];
}

export async function getDepartments(includeArchived: boolean = true): Promise<Department[]> {
  try {
    const supabase = await createServerSupabaseClient();
    const [deptResult, staff] = await Promise.all([
      supabase.from('departments').select('*').order('name'),
      fetchActiveDirectoryStaff(supabase),
    ]);

    if (!deptResult.error && deptResult.data && deptResult.data.length > 0) {
      const withCounts = attachDepartmentHeadcounts(
        deptResult.data as Omit<Department, 'employee_count'>[],
        staff
      );
      return includeArchived ? withCounts : withCounts.filter((d) => !d.is_archived);
    }
  } catch (err) {
    // Supabase unavailable, use in-memory store
  }

  return includeArchived
    ? memoryDepartments
    : memoryDepartments.filter((d) => !d.is_archived);
}

export class DepartmentError extends Error {
  constructor(message: string, readonly status: number = 500) {
    super(message);
    this.name = 'DepartmentError';
  }
}

const TEAM_PARENT_ROLE_REFUSAL = 'Only Super Admin and PnC Admin can nest one team inside another.';
const SAFE_TREE_CHECK_REFUSALS = new Set<string>([
  MOVE_REFUSALS.self,
  MOVE_REFUSALS.cycle,
  MOVE_REFUSALS.too_deep,
]);

/**
 * Maps a database write error to a safe, user-actionable `DepartmentError`.
 *
 * Known Postgres codes (`23505`, `23514` trigger messages, `42501`) keep clear
 * user-facing sentences; unrecognised codes and raw constraint messages are
 * logged server-side and replaced with a generic refusal.
 */
function writeRefusal(error: { code?: string; message?: string }, name?: string): DepartmentError {
  if (error.code === '23505') {
    const message = name
      ? `A team called "${name}" already exists.`
      : 'A team with that name already exists.';
    return new DepartmentError(message, 409);
  }
  if (error.code === '23514') {
    if (error.message === TEAM_PARENT_ROLE_REFUSAL) {
      return new DepartmentError(TEAM_PARENT_ROLE_REFUSAL, 403);
    }
    if (error.message && SAFE_TREE_CHECK_REFUSALS.has(error.message)) {
      return new DepartmentError(error.message, 400);
    }
    return new DepartmentError('The team details are not valid.', 400);
  }
  if (error.code === '42501') {
    return new DepartmentError('You do not have access to do that.', 403);
  }
  return new DepartmentError('The team could not be saved.', 500);
}

/**
 * Creates a department, or a sub-team when `parent_id` is set.
 *
 * Only the columns the table actually has are sent: the id, the timestamps
 * and the headcount are the database's to decide. Writes are not allowed to
 * fall back to the in-memory list the way reads do — a sub-team that exists
 * only in one server's memory is worse than a refusal, because the chart
 * would show it and the next request would not.
 */
export async function createDepartment(input: CreateDepartmentInput): Promise<Department> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from('departments')
    .insert({
      name: input.name.trim(),
      parent_id: input.parent_id ?? null,
      head_of_department_id: input.head_of_department_id || null,
      head_of_department_name: input.head_of_department_name || null,
      description: input.description || null,
    })
    .select()
    .single();

  if (error || !data) {
    const err = (error ?? {}) as { code?: string; message?: string };
    console.error('department create failed', {
      code: err.code ?? null,
      detail: err.message ?? null,
    });
    throw writeRefusal(err, input.name.trim());
  }

  const created: Department = {
    ...(data as Omit<Department, 'employee_count'>),
    employee_count: 0,
  };
  memoryDepartments = [created, ...memoryDepartments];
  return created;
}

/** Fields a caller may change. Anything else in a request body is dropped. */
const UPDATABLE_FIELDS = [
  'name',
  'parent_id',
  'head_of_department_id',
  'description',
  'is_archived',
] as const;

/**
 * Keeps only the listed fields that are present, so a request body cannot
 * carry an extra column through to the table. `parent_id` and
 * `head_of_department_id` are listed, but the route handler decides who may
 * send them (`teamStructure`). `head_of_department_name` is not listed: the
 * handler derives it from the employee the id names.
 */
export function pickDepartmentUpdates(body: Record<string, unknown>): UpdateDepartmentInput {
  const updates: Record<string, unknown> = {};
  for (const field of UPDATABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) updates[field] = body[field];
  }
  return updates as UpdateDepartmentInput;
}

/**
 * The active employee a proposed head id names, or why it cannot be used.
 * Reads as the caller, so RLS applies; call it only after
 * `guard('teamStructure')`, whose roles can read every employee.
 *
 * @throws when the employee list cannot be read, with no database detail.
 */
export async function headRefusal(
  headId: unknown
): Promise<{ error: string } | { employee: { id: string; name: string } }> {
  if (!isUuid(headId)) return { error: 'That head of department is not valid.' };

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from('employees')
    .select('id, name')
    .eq('id', headId)
    .eq('status', 'active')
    .maybeSingle();

  if (error) {
    console.error('department head lookup failed', {
      code: error.code ?? null,
      detail: error.message ?? null,
    });
    throw new DepartmentError('The head of department could not be checked.', 500);
  }
  if (!data) return { error: 'The head of department must be an active employee.' };
  return { employee: data as { id: string; name: string } };
}

export async function updateDepartment(
  id: string,
  updates: UpdateDepartmentInput
): Promise<Department | null> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from('departments')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();

  if (error || !data) {
    const err = (error ?? {}) as { code?: string; message?: string };
    console.error('department update failed', {
      code: err.code ?? null,
      detail: err.message ?? null,
    });
    throw writeRefusal(err, typeof updates.name === 'string' ? updates.name : undefined);
  }

  const existing = memoryDepartments.find((d) => d.id === id);
  const updated: Department = {
    ...(data as Omit<Department, 'employee_count'>),
    employee_count: existing?.employee_count ?? 0,
  };
  memoryDepartments = memoryDepartments.map((d) => (d.id === id ? updated : d));
  return updated;
}

export async function toggleArchiveDepartment(id: string, is_archived: boolean): Promise<Department | null> {
  return updateDepartment(id, { is_archived });
}
