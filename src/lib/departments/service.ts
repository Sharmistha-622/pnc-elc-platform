// The server client, bound to the caller's session. These run inside API
// route handlers, where the browser client has no session and was querying
// as the anonymous role — which the database no longer serves.
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { Department, CreateDepartmentInput, UpdateDepartmentInput } from './types';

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

export async function getDepartments(includeArchived: boolean = true): Promise<Department[]> {
  try {
    const supabase = await createServerSupabaseClient();
    let query = supabase.from('departments').select('*').order('name');
    if (!includeArchived) {
      query = query.eq('is_archived', false);
    }
    const { data, error } = await query;
    if (!error && data && data.length > 0) {
      return data as Department[];
    }
  } catch (err) {
    // Supabase unavailable, use in-memory store
  }

  return includeArchived
    ? memoryDepartments
    : memoryDepartments.filter((d) => !d.is_archived);
}

/**
 * Why a write to `departments` was refused, in words the person editing can
 * act on. Anything unrecognised keeps its own message, so a new database rule
 * is never swallowed.
 *
 * `23505` is the unique index on `name`; `23514` is the check violation the
 * tree trigger raises for a cycle or a fifth level, and the one
 * `departments_parent_roles` raises for a role that may not nest teams.
 */
function writeRefusal(error: { code?: string; message?: string }, name?: string): string {
  if (error.code === '23505') {
    return name ? `A team called "${name}" already exists.` : 'A team with that name already exists.';
  }
  if (error.code === '23514' && error.message) return error.message;
  if (error.code === '42501') return 'You do not have access to do that.';
  return error.message || 'The team could not be saved.';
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
    console.error('department create failed', { code: (error as { code?: string } | null)?.code ?? null });
    throw new Error(writeRefusal(error ?? {}, input.name.trim()));
  }

  memoryDepartments = [data as Department, ...memoryDepartments];
  return data as Department;
}

/** Fields a caller may change. Anything else in a request body is dropped. */
const UPDATABLE_FIELDS = [
  'name',
  'parent_id',
  'head_of_department_id',
  'head_of_department_name',
  'description',
  'is_archived',
] as const;

/**
 * Keeps only the fields of `UpdateDepartmentInput` that are present, so a
 * request body cannot carry an extra column through to the table. `parent_id`
 * is listed here, but who may send it is decided before this is called
 * (`teamStructure` in the route handler).
 */
export function pickDepartmentUpdates(body: Record<string, unknown>): UpdateDepartmentInput {
  const updates: Record<string, unknown> = {};
  for (const field of UPDATABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) updates[field] = body[field];
  }
  return updates as UpdateDepartmentInput;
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
    console.error('department update failed', { code: (error as { code?: string } | null)?.code ?? null });
    throw new Error(writeRefusal(error ?? {}, typeof updates.name === 'string' ? updates.name : undefined));
  }

  memoryDepartments = memoryDepartments.map((d) => (d.id === id ? (data as Department) : d));
  return data as Department;
}

export async function toggleArchiveDepartment(id: string, is_archived: boolean): Promise<Department | null> {
  return updateDepartment(id, { is_archived });
}
