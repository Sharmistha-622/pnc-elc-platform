// ============================================================================
// Reading and writing the seniority levels
// ----------------------------------------------------------------------------
// SERVER ONLY. Everything here runs on the caller's own session, never the
// service-role client: the list is `staff read` and `people roles write` in
// the database (202612251100_seniority_levels.sql), so RLS is a second check
// behind the `seniorityLevels` guard in the route handler.
//
// There is no in-memory fallback list. The other lookup services keep one, and
// it is why creating a department used to report success without saving
// anything: a row that exists in one server's memory is worse than a refusal.
// ============================================================================

import { createServerSupabaseClient } from '@/lib/supabase/server';
import type {
  CreateSeniorityLevelInput,
  SeniorityLevel,
  UpdateSeniorityLevelInput,
} from './types';

const COLUMNS = 'id, name, rank, description, is_archived, created_at, updated_at';

/** Why a write was refused, in words the person editing can act on. */
function writeRefusal(error: { code?: string; message?: string }): string {
  // 23505: the unique index on `name` or on `rank`.
  if (error.code === '23505') {
    return error.message?.includes('rank')
      ? 'Another level already sits at that position. Give this one a different position.'
      : 'A level with that name already exists.';
  }
  if (error.code === '23514') return 'A level needs a name, and a position of 1 or more.';
  if (error.code === '42501') return 'You do not have access to do that.';
  // 42P01 / PGRST205: the table is not there yet on this database.
  if (error.code === '42P01' || error.code === 'PGRST205') {
    return 'Seniority levels will be available once the database update is applied.';
  }
  return error.message || 'The level could not be saved.';
}

/**
 * The list, most senior first. Returns an empty list — never a made-up one —
 * when the database has not had the migration applied yet, so the screens
 * that read it degrade to "nothing to pick" instead of failing.
 */
export async function getSeniorityLevels(includeArchived = true): Promise<SeniorityLevel[]> {
  const supabase = await createServerSupabaseClient();
  let query = supabase.from('seniority_levels').select(COLUMNS).order('rank');
  if (!includeArchived) query = query.eq('is_archived', false);

  const { data, error } = await query;
  if (error) {
    console.error('seniority levels: load failed', { code: (error as { code?: string }).code ?? null });
    return [];
  }
  return (data ?? []) as SeniorityLevel[];
}

export async function createSeniorityLevel(input: CreateSeniorityLevelInput): Promise<SeniorityLevel> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from('seniority_levels')
    .insert({
      name: input.name.trim(),
      rank: input.rank,
      description: input.description?.trim() || null,
    })
    .select(COLUMNS)
    .single();

  if (error || !data) {
    console.error('seniority level create failed', { code: (error as { code?: string } | null)?.code ?? null });
    throw new Error(writeRefusal(error ?? {}));
  }
  return data as SeniorityLevel;
}

/** Fields a caller may change. Anything else in a request body is dropped. */
const UPDATABLE_FIELDS = ['name', 'rank', 'description', 'is_archived'] as const;

export function pickSeniorityLevelUpdates(body: Record<string, unknown>): UpdateSeniorityLevelInput {
  const updates: Record<string, unknown> = {};
  for (const field of UPDATABLE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(body, field)) updates[field] = body[field];
  }
  return updates as UpdateSeniorityLevelInput;
}

export async function updateSeniorityLevel(
  id: string,
  updates: UpdateSeniorityLevelInput
): Promise<SeniorityLevel> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from('seniority_levels')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select(COLUMNS)
    .single();

  if (error || !data) {
    console.error('seniority level update failed', { code: (error as { code?: string } | null)?.code ?? null });
    throw new Error(writeRefusal(error ?? {}));
  }
  return data as SeniorityLevel;
}

export async function archiveSeniorityLevel(id: string, is_archived: boolean): Promise<SeniorityLevel> {
  return updateSeniorityLevel(id, { is_archived });
}
