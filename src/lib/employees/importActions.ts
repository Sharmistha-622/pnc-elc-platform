'use server'

import { revalidatePath } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { guard, guardResource } from '@/lib/rbac/guard'
import { allowedEmailDomains } from '@/lib/auth/allowedEmail'
import { getAuditTrail, recordAuditEvent, recordAuditEvents } from '@/lib/audit/service'
import type { AuditEventInput } from '@/lib/audit/types'
import { endPlatformAccess } from '@/lib/rbac/endPlatformAccess'
import { IMMUTABLE_SUPER_ADMIN_EMAILS } from '@/lib/rbac/resolveRole'
import {
  MAX_IMPORT_FILE_BYTES,
  accessChangesFor,
  parseCsv,
  planEmployeeImport,
  type ExistingEmployee,
  type ImportContext,
  type ImportPlan,
} from '@/lib/employees/import'
import { parseXlsx } from '@/lib/employees/xlsx'

// Importing changes the directory, which the matrix makes `general: edit`:
// Super Admin, PnC Admin and PnC Ops. The writes go through the caller's own
// session, so the database's "pnc insert" / "pnc and exits update" policies
// check the same thing a second time.

const PAGE = 1000

export type ImportFileInput =
  | string
  | {
      fileName?: string
      csvText?: string
      xlsxBase64?: string
      xlsxBytes?: Uint8Array | ArrayBuffer
      byteLength?: number
    }

export interface ImportHistoryBatch {
  id: string
  file_name: string
  file_type: 'csv' | 'xlsx'
  uploaded_by: string
  uploaded_at: string
  processed: number
  created: number
  updated: number
  unchanged: number
  failed: number
  status: 'completed' | 'failed'
}

async function extractTableFromInput(
  input: ImportFileInput,
): Promise<
  | { ok: true; rows: string[][]; fileName: string; fileType: 'csv' | 'xlsx' }
  | { ok: false; error: string }
> {
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MAX_IMPORT_FILE_BYTES) {
      return { ok: false, error: 'The file is too large (maximum 5 MB).' }
    }
    return {
      ok: true,
      rows: parseCsv(input),
      fileName: 'employees.csv',
      fileType: 'csv',
    }
  }

  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'No file.' }
  }

  if (typeof input.byteLength === 'number' && input.byteLength > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, error: 'The file is too large (maximum 5 MB).' }
  }

  const hasXlsx = Boolean(
    input.xlsxBase64 !== undefined ||
      input.xlsxBytes !== undefined ||
      (input.fileName && /\.xlsx$/i.test(input.fileName)),
  )
  const fileName =
    input.fileName?.trim() || (hasXlsx ? 'employees.xlsx' : 'employees.csv')

  if (hasXlsx) {
    if (typeof input.xlsxBase64 === 'string') {
      const estimatedBytes = Math.floor((input.xlsxBase64.length * 3) / 4)
      if (estimatedBytes > MAX_IMPORT_FILE_BYTES) {
        return { ok: false, error: 'The file is too large (maximum 5 MB).' }
      }
      const buf = Buffer.from(input.xlsxBase64, 'base64')
      if (buf.byteLength > MAX_IMPORT_FILE_BYTES) {
        return { ok: false, error: 'The file is too large (maximum 5 MB).' }
      }
      const rows = await parseXlsx(buf)
      return { ok: true, rows, fileName, fileType: 'xlsx' }
    }
    if (input.xlsxBytes) {
      if (input.xlsxBytes.byteLength > MAX_IMPORT_FILE_BYTES) {
        return { ok: false, error: 'The file is too large (maximum 5 MB).' }
      }
      const rows = await parseXlsx(input.xlsxBytes)
      return { ok: true, rows, fileName, fileType: 'xlsx' }
    }
    return { ok: false, error: 'No file.' }
  }

  if (typeof input.csvText !== 'string') {
    return { ok: false, error: 'No file.' }
  }
  if (Buffer.byteLength(input.csvText, 'utf8') > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, error: 'The file is too large (maximum 5 MB).' }
  }
  return {
    ok: true,
    rows: parseCsv(input.csvText),
    fileName,
    fileType: 'csv',
  }
}

// Postgres "undefined column", and PostgREST's "column not in the schema
// cache". A database that has not had the seniority-level migration applied
// answers with one of these.
const MISSING_COLUMN = new Set(['42703', 'PGRST204'])

const DIRECTORY_COLUMNS =
  'id, email, employee_code, name, employee_type, joining_date, manager_id, team, status, confirmation_date, conversion_date, is_alumni, designation, seniority_level_id'
const LEGACY_DIRECTORY_COLUMNS =
  'id, email, employee_code, name, employee_type, joining_date, manager_id, team, status, confirmation_date, conversion_date, is_alumni'

/**
 * Everyone already in the directory.
 *
 * Falls back to the columns every database has when the designation and the
 * seniority level are not there yet, and says which it used. Without that, a
 * database waiting on the migration could not import anything at all, not
 * even a file that never mentions those two columns.
 */
async function loadDirectory(
  db: SupabaseClient
): Promise<{ rows: ExistingEmployee[]; supportsPersonDetails: boolean }> {
  const out: ExistingEmployee[] = []
  let columns = DIRECTORY_COLUMNS
  let supportsPersonDetails = true

  for (let from = 0; ; from += PAGE) {
    let { data, error } = await db.from('employees').select(columns).order('id').range(from, from + PAGE - 1)
    if (error && MISSING_COLUMN.has((error as { code?: string }).code ?? '')) {
      columns = LEGACY_DIRECTORY_COLUMNS
      supportsPersonDetails = false
      ;({ data, error } = await db.from('employees').select(columns).order('id').range(from, from + PAGE - 1))
    }
    if (error) throw new Error(`Could not read the directory: ${error.message}`)
    out.push(...((data ?? []) as unknown as ExistingEmployee[]))
    if (!data || data.length < PAGE) return { rows: out, supportsPersonDetails }
  }
}

async function loadContext(db: SupabaseClient): Promise<ImportContext & { teamIds: Map<string, string> }> {
  const [directory, types, departments, teams, levels] = await Promise.all([
    loadDirectory(db),
    db.from('employee_types').select('id, code, name'),
    // Sub-teams are rows here like any other department, so a sub-team's own
    // name resolves in the `team` column with no mention of its parent.
    db.from('departments').select('name, is_archived'),
    db.from('teams').select('id, name'),
    db.from('seniority_levels').select('id, name, is_archived'),
  ])
  if (types.error) throw new Error(`Could not read employment types: ${types.error.message}`)
  if (departments.error) throw new Error(`Could not read departments: ${departments.error.message}`)
  // A missing table is not fatal: the plan refuses the two columns by name
  // instead, which reads better than a Postgres error.
  const levelRows = levels.error
    ? []
    : ((levels.data ?? []) as { id: string; name: string; is_archived: boolean }[]).filter((l) => !l.is_archived)

  return {
    existing: directory.rows,
    seniorityLevels: levelRows.map((l) => ({ id: l.id, name: l.name })),
    supportsPersonDetails: directory.supportsPersonDetails && !levels.error,
    employeeTypes: ((types.data ?? []) as { id: string; code: string | null; name: string | null }[])
      .filter((t): t is { id: string; code: string; name: string | null } => Boolean(t.code)),
    departments: ((departments.data ?? []) as { name: string; is_archived: boolean }[])
      .filter((d) => !d.is_archived)
      .map((d) => d.name),
    allowedDomains: allowedEmailDomains(),
    teamIds: new Map(
      ((teams.data ?? []) as { id: string; name: string }[]).map((t) => [t.name.trim().toLowerCase(), t.id])
    ),
  }
}

export type PreviewResult = { ok: true; plan: ImportPlan } | { ok: false; error: string }

/** Checks the file against the directory as it stands. Writes nothing. */
export async function previewEmployeeImport(input: ImportFileInput): Promise<PreviewResult> {
  const allowed = await guardResource('general', 'edit')
  if (!allowed.ok) return { ok: false, error: allowed.error }

  try {
    const extracted = await extractTableFromInput(input)
    if (!extracted.ok) return { ok: false, error: extracted.error }
    const db = await createServerSupabaseClient()
    const ctx = await loadContext(db)
    return { ok: true, plan: planEmployeeImport(extracted.rows, ctx) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not check the file.' }
  }
}

export type RunResult =
  | { ok: true; created: number; updated: number; unchanged: number; warning?: string }
  | { ok: false; error: string; plan?: ImportPlan; created?: number; updated?: number }

/**
 * Writes the file. The plan is worked out again here from the file and the
 * directory as they are now, and nothing is written unless every row passes.
 */
export async function runEmployeeImport(input: ImportFileInput): Promise<RunResult> {
  const allowed = await guardResource('general', 'edit')
  if (!allowed.ok) return { ok: false, error: allowed.error }
  const caller = allowed.caller

  let extracted: Extract<Awaited<ReturnType<typeof extractTableFromInput>>, { ok: true }>
  try {
    const parsed = await extractTableFromInput(input)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    extracted = parsed
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not read the file.' }
  }

  let db: SupabaseClient
  let ctx: Awaited<ReturnType<typeof loadContext>>
  try {
    db = await createServerSupabaseClient()
    ctx = await loadContext(db)
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not read the directory.' }
  }

  const plan = planEmployeeImport(extracted.rows, ctx)
  if (!plan.canImport) {
    return {
      ok: false,
      plan,
      error: plan.fileErrors[0] ?? (plan.counts.error ? 'Fix the rows marked with errors, then upload again.' : 'Nothing to import.'),
    }
  }

  const now = new Date().toISOString()
  const idByEmail = new Map<string, string>()
  for (const e of ctx.existing) {
    const key = e.email?.trim().toLowerCase()
    if (key) idByEmail.set(key, e.id)
  }
  const teamIdFor = (team: string | null | undefined) =>
    team ? ctx.teamIds.get(team.trim().toLowerCase()) ?? null : null

  let created = 0
  let updated = 0
  const fail = (line: number | null, message: string): RunResult => ({
    ok: false,
    created,
    updated,
    error: `${line ? `Stopped at line ${line}: ` : ''}${message}. ${created} added and ${updated} updated before that; upload the same file again to finish — rows already in are matched by email.`,
  })

  // 1. New people, in one insert. Every key is present on every row so the
  //    insert's column list is the same for all of them.
  const creates = plan.rows.filter((r) => r.action === 'create')
  if (creates.length) {
    const { data, error } = await db
      .from('employees')
      .insert(
        creates.map((r) => ({
          email: r.write.email,
          employee_code: r.write.employee_code ?? null,
          name: r.write.name,
          employee_type: r.write.employee_type,
          employee_type_id: r.write.employee_type_id ?? null,
          joining_date: r.write.joining_date,
          status: r.write.status ?? 'active',
          team: r.write.team ?? null,
          team_id: teamIdFor(r.write.team),
          confirmation_date: r.write.confirmation_date ?? null,
          conversion_date: r.write.conversion_date ?? null,
          is_alumni: r.write.is_alumni,
          // Left out entirely on a database that has no such columns yet.
          // The plan has already refused a file that names them, so this is
          // about the files that do not.
          ...(ctx.supportsPersonDetails === false
            ? {}
            : {
                designation: r.write.designation ?? null,
                seniority_level_id: r.write.seniority_level_id ?? null,
              }),
        }))
      )
      .select('id, email')
    if (error) return fail(null, `Adding new people failed (${error.message})`)
    for (const row of (data ?? []) as { id: string; email: string }[]) {
      idByEmail.set(row.email.toLowerCase(), row.id)
    }
    created = data?.length ?? 0
    if (created !== creates.length) return fail(null, 'The database added fewer people than the file has')
  }

  // 2. Changes to people already in the directory, only in the filled cells.
  for (const r of plan.rows.filter((row) => row.action === 'update')) {
    // Every filled cell but the email, which is how the person was found.
    const patch: Record<string, unknown> = { ...r.write, updated_at: now }
    delete patch.email
    if ('team' in r.write) patch.team_id = teamIdFor(r.write.team)
    const onlyManager = r.changes.every((c) => c.field === 'manager_email')
    if (!onlyManager) {
      const { data, error } = await db.from('employees').update(patch).eq('id', r.existingId!).select('id')
      if (error) return fail(r.line, error.message)
      if (!data?.length) return fail(r.line, 'the update was refused')
    }
    updated++
  }

  // 3. Managers, once everyone in the file has an id.
  const byManager = new Map<string, string[]>()
  for (const r of plan.rows) {
    if (!r.managerEmail || (r.action !== 'create' && !r.changes.some((c) => c.field === 'manager_email'))) continue
    const managerId = idByEmail.get(r.managerEmail)
    const personId = idByEmail.get(r.email)
    if (!managerId || !personId) return fail(r.line, `could not find ${managerId ? r.email : r.managerEmail}`)
    byManager.set(managerId, [...(byManager.get(managerId) ?? []), personId])
  }
  for (const [managerId, ids] of byManager) {
    const { data, error } = await db
      .from('employees')
      .update({ manager_id: managerId, manager_source: 'explicit', updated_at: now })
      .in('id', ids)
      .select('id')
    if (error) return fail(null, `Setting managers failed (${error.message})`)
    if ((data?.length ?? 0) !== ids.length) return fail(null, 'Setting managers was refused for some people')
  }

  // 4. One audit event per person changed, plus one batch record for Import History.
  const actor = {
    actor_id: caller.userId,
    actor_email: caller.email,
    actor_name: caller.email ? caller.email.split('@')[0] : 'PnC',
    actor_type: 'pnc' as const,
  }
  const events: AuditEventInput[] = plan.rows
    .filter((r) => r.action === 'create' || r.action === 'update')
    .map((r) => ({
      subject: { employee_id: idByEmail.get(r.email) ?? null, employee_email: r.email, employee_name: r.name },
      actor,
      module: 'employee',
      action: r.action === 'create' ? 'employee.imported' : 'employee.updated_by_import',
      description:
        r.action === 'create'
          ? `Added ${r.name} to the directory by import.`
          : `Updated ${r.name} by import: ${r.changes.map((c) => c.field).join(', ')}.`,
      changes: r.action === 'update' ? r.changes : null,
      metadata: {
        source: 'employee_import',
        file_name: extracted.fileName,
        file_type: extracted.fileType,
        line: r.line,
        actor_role: caller.role,
      },
    }))
  await recordAuditEvents(events)

  await recordAuditEvent({
    subject: {
      employee_email: caller.email ?? 'pnc@navgurukul.org',
      employee_name: caller.email ? caller.email.split('@')[0] : 'PnC',
    },
    actor,
    module: 'data_management',
    action: 'employee.import.completed',
    description: `Imported ${extracted.fileName} (${extracted.fileType.toUpperCase()}): ${created} added, ${updated} updated, ${plan.counts.unchanged} unchanged.`,
    metadata: {
      source: 'employee_import_batch',
      file_name: extracted.fileName,
      file_type: extracted.fileType,
      processed: plan.rows.length,
      created,
      updated,
      unchanged: plan.counts.unchanged,
      failed: plan.counts.error,
      status: 'completed',
      actor_role: caller.role,
    },
  })

  // 5. Someone the file marks exited leaves the platform as closing an exit
  //    does: their stored role goes and their account is closed. The daily
  //    pre-exit job (`/api/cron/pre-exit-roles`) closes any it could not.
  let accessNotEnded = 0
  const revoked: AuditEventInput[] = []
  const { end: leavers, kept: ownerRows } = accessChangesFor(plan, IMMUTABLE_SUPER_ADMIN_EMAILS)
  for (const r of leavers) {
    const ended = await endPlatformAccess(r.email, { endedBy: caller.email ?? 'Employee import', now: new Date(now) })
    if (!ended.ok) {
      accessNotEnded++
      continue
    }
    revoked.push({
      subject: { employee_id: idByEmail.get(r.email) ?? null, employee_email: r.email, employee_name: r.name },
      actor,
      module: 'access',
      action: 'access.revoked',
      description: 'ELC platform access revoked.',
      severity: 'warning',
      metadata: { source: 'employee_import', line: r.line, account_found: ended.userId !== null },
    })
  }
  if (revoked.length) await recordAuditEvents(revoked)

  revalidatePath('/employees')
  revalidatePath('/manage/users')
  revalidatePath('/reviews')
  revalidatePath('/data-management/import-history')

  const warnings = [
    ...(accessNotEnded
      ? [
          `${accessNotEnded} ${accessNotEnded === 1 ? 'person is' : 'people are'} marked exited, but their platform access could not be ended yet. It will be retried tonight; Users & Roles shows who still has access.`,
        ]
      : []),
    ...(ownerRows.length ? ["The owner's platform access is not changed by an import."] : []),
  ]

  return {
    ok: true,
    created,
    updated,
    unchanged: plan.counts.unchanged,
    ...(warnings.length ? { warning: warnings.join(' ') } : {}),
  }
}

/** Lists recorded employee imports for `/data-management/import-history`. */
export async function getEmployeeImportHistory(): Promise<ImportHistoryBatch[]> {
  const allowed = await guard('dataManagement')
  if (!allowed.ok) return []

  const events = await getAuditTrail({ module: 'data_management', limit: 200 })
  return events
    .filter(
      (e) =>
        e.action === 'employee.import.completed' ||
        (e.metadata && (e.metadata as Record<string, unknown>).source === 'employee_import_batch'),
    )
    .map((e) => {
      const meta = (e.metadata ?? {}) as Record<string, unknown>
      const fileName =
        typeof meta.file_name === 'string' && meta.file_name.trim()
          ? meta.file_name.trim()
          : 'employees.csv'
      const fileType: 'csv' | 'xlsx' =
        meta.file_type === 'xlsx' || /\.xlsx$/i.test(fileName) ? 'xlsx' : 'csv'
      const created = Number(meta.created ?? 0)
      const updated = Number(meta.updated ?? 0)
      const unchanged = Number(meta.unchanged ?? 0)
      const failed = Number(meta.failed ?? 0)
      const processed = Number(meta.processed ?? created + updated + unchanged + failed)
      return {
        id: e.id,
        file_name: fileName,
        file_type: fileType,
        uploaded_by: e.actor_email || e.actor_name || 'PnC',
        uploaded_at: e.occurred_at,
        processed,
        created,
        updated,
        unchanged,
        failed,
        status: meta.status === 'failed' ? 'failed' : 'completed',
      }
    })
}
