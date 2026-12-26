import type { DirectoryLookupClient } from './auth'

// ============================================================================
// Org-directory projection and read-only queries (`public.directory` only)
// ----------------------------------------------------------------------------
// Layer 1 of #258:
//   - Only `public.directory` and `public.departments` are ever read.
//   - Active staff only (`status === 'active'`). Someone who has exited never
//     appears as a search hit, a team member, a manager, a direct report, a
//     reporting-chain link, a team head, or in a team's headcount — and asking
//     about them returns "no match", never "they have left".
//   - Every person in every tool response is built by `toDirectoryPerson()`,
//     producing the exact eight fields approved for it and nothing else: the
//     seven of #258 §4, plus `employment_type` (owner, 25 Dec 2026).
// ============================================================================

/** The exact keys allowed on any person object leaving the MCP server. */
export const DIRECTORY_PERSON_KEYS = [
  'name',
  'work_email',
  'designation',
  'employment_type',
  'team',
  'seniority_level',
  'manager',
  'heads_team',
] as const

export const DIRECTORY_SELECT =
  'id, name, email, status, manager_id, department_id, team, designation, seniority_level, seniority_rank, employment_type'
const LEGACY_DIRECTORY_SELECT =
  'id, name, email, status, manager_id, department_id, team, designation'

export const DEPARTMENTS_SELECT =
  'id, name, parent_id, head_of_department_id, is_archived, description'
const LEGACY_DEPARTMENTS_SELECT =
  'id, name, head_of_department_id, is_archived, description'

const MISSING_COLUMN_CODES = new Set(['42703', 'PGRST204'])
const PATH_SEPARATOR = ' \u203a '
const MAX_FIND_RESULTS = 10

export interface DirectoryPerson {
  name: string
  work_email: string | null
  designation: string | null
  /** The engagement model's name ("Intern"), never a pay band. */
  employment_type: string | null
  team: { name: string; path: string } | null
  seniority_level: { name: string; rank: number } | null
  manager: { name: string; work_email: string | null } | null
  heads_team: string | null
}

export interface OrgTeamNode {
  name: string
  path: string
  parent: string | null
  /** What the team does, as People & Culture maintain it on the department. */
  description: string | null
  head: { name: string; work_email: string | null } | null
  member_count: number
  headcount: number
  sub_teams: OrgTeamNode[]
}

export interface RawDirectoryRow {
  id: string
  name: string
  email: string | null
  status: string | null
  manager_id: string | null
  department_id: string | null
  team?: string | null
  designation: string | null
  seniority_level?: string | null
  seniority_rank?: number | null
  employment_type?: string | null
}

export interface RawDepartmentRow {
  id: string
  name: string
  parent_id?: string | null
  head_of_department_id?: string | null
  is_archived?: boolean | null
  description?: string | null
}

interface TeamMeta {
  id: string
  name: string
  description: string | null
  parentId: string | null
  parentName: string | null
  path: string
  headEmployeeId: string | null
  childrenIds: string[]
}

export interface DirectorySnapshot {
  activeById: Map<string, RawDirectoryRow>
  activeRows: RawDirectoryRow[]
  teamsById: Map<string, TeamMeta>
  rootTeamIds: string[]
  teamIdByLowerName: Map<string, string[]>
  teamIdByNormalizedPath: Map<string, string>
  headedTeamPathsByEmployeeId: Map<string, string[]>
  resolvedTeamIdByEmployeeId: Map<string, string | null>
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

const normalizeText = (value: string) =>
  value
    .toLocaleLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .trim()

/** Normalizes `"Tech > Platform"`, `"Tech / Platform"` and `"Tech › Platform"` identically. */
const normalizeTeamPath = (value: string) =>
  value
    .split(/\s*(?:\u203a|>|\/)\s*/)
    .map(normalizeText)
    .filter(Boolean)
    .join(PATH_SEPARATOR)

/**
 * Builds an indexed, cycle-safe snapshot from raw `public.directory` and
 * `public.departments` rows. Non-active staff and archived departments are
 * excluded up front so no downstream query can leak them.
 */
export function createDirectorySnapshot(
  directoryRows: RawDirectoryRow[],
  departmentRows: RawDepartmentRow[],
): DirectorySnapshot {
  const activeRows = directoryRows
    .filter((row) => row.status === 'active' && Boolean(row.id) && Boolean(row.name?.trim()))
    .sort(byName)

  const activeById = new Map<string, RawDirectoryRow>()
  for (const row of activeRows) {
    activeById.set(row.id, row)
  }

  const activeDepts = departmentRows
    .filter((dept) => !dept.is_archived && Boolean(dept.id) && Boolean(dept.name?.trim()))
    .sort(byName)

  const rawDeptById = new Map(activeDepts.map((d) => [d.id, d]))

  // Identify roots (including broken parents or cycles, matching `teamTree.ts`).
  const roots = new Set<string>()
  for (const dept of activeDepts) {
    if (!dept.parent_id || !rawDeptById.has(dept.parent_id)) {
      roots.add(dept.id)
    }
  }
  const reachesRoot = (id: string): boolean => {
    const seen = new Set<string>()
    let cur = rawDeptById.get(id)
    while (cur) {
      if (roots.has(cur.id)) return true
      if (seen.has(cur.id) || !cur.parent_id) return false
      seen.add(cur.id)
      cur = rawDeptById.get(cur.parent_id)
    }
    return false
  }
  for (const dept of activeDepts) {
    if (!reachesRoot(dept.id)) roots.add(dept.id)
  }

  const childrenMap = new Map<string, RawDepartmentRow[]>()
  for (const dept of activeDepts) {
    if (roots.has(dept.id) || !dept.parent_id) continue
    const list = childrenMap.get(dept.parent_id) ?? []
    list.push(dept)
    childrenMap.set(dept.parent_id, list)
  }

  const teamsById = new Map<string, TeamMeta>()
  const teamIdByLowerName = new Map<string, string[]>()
  const teamIdByNormalizedPath = new Map<string, string>()
  const headedTeamPathsByEmployeeId = new Map<string, string[]>()
  const visited = new Set<string>()

  const visitTeam = (dept: RawDepartmentRow, trail: string[], parentId: string | null, parentName: string | null) => {
    if (visited.has(dept.id)) return
    visited.add(dept.id)

    const cleanName = dept.name.trim()
    const nextTrail = [...trail, cleanName]
    const fullPath = nextTrail.join(PATH_SEPARATOR)
    const kids = (childrenMap.get(dept.id) ?? []).sort(byName)
    const headId =
      dept.head_of_department_id && activeById.has(dept.head_of_department_id)
        ? dept.head_of_department_id
        : null

    teamsById.set(dept.id, {
      id: dept.id,
      name: cleanName,
      description: dept.description?.trim() || null,
      parentId,
      parentName,
      path: fullPath,
      headEmployeeId: headId,
      childrenIds: kids.map((k) => k.id),
    })

    const lowerName = normalizeText(cleanName)
    const sameName = teamIdByLowerName.get(lowerName) ?? []
    sameName.push(dept.id)
    teamIdByLowerName.set(lowerName, sameName)

    teamIdByNormalizedPath.set(normalizeTeamPath(fullPath), dept.id)

    if (headId) {
      const headed = headedTeamPathsByEmployeeId.get(headId) ?? []
      headed.push(fullPath)
      headedTeamPathsByEmployeeId.set(headId, headed)
    }

    for (const child of kids) {
      visitTeam(child, nextTrail, dept.id, cleanName)
    }
  }

  const rootDepts = activeDepts.filter((d) => roots.has(d.id)).sort(byName)
  for (const root of rootDepts) {
    visitTeam(root, [], null, null)
  }

  const resolvedTeamIdByEmployeeId = new Map<string, string | null>()
  for (const row of activeRows) {
    if (row.department_id && teamsById.has(row.department_id)) {
      resolvedTeamIdByEmployeeId.set(row.id, row.department_id)
      continue
    }
    const fallbackName = row.team?.trim()
    if (fallbackName && normalizeText(fallbackName) !== 'none') {
      const matchingIds = teamIdByLowerName.get(normalizeText(fallbackName))
      if (matchingIds && matchingIds.length === 1) {
        resolvedTeamIdByEmployeeId.set(row.id, matchingIds[0])
        continue
      }
    }
    resolvedTeamIdByEmployeeId.set(row.id, null)
  }

  return {
    activeById,
    activeRows,
    teamsById,
    rootTeamIds: rootDepts.map((d) => d.id),
    teamIdByLowerName,
    teamIdByNormalizedPath,
    headedTeamPathsByEmployeeId,
    resolvedTeamIdByEmployeeId,
  }
}

/**
 * The single projection function for every person returned by any MCP tool
 * (#258 §4). Produces the exact seven permitted keys and nothing else.
 */
export function toDirectoryPerson(
  row: RawDirectoryRow,
  snapshot: DirectorySnapshot,
): DirectoryPerson {
  const teamId = snapshot.resolvedTeamIdByEmployeeId.get(row.id) ?? null
  const teamMeta = teamId ? snapshot.teamsById.get(teamId) ?? null : null
  const fallbackTeamName = row.team?.trim()
  const team = teamMeta
    ? { name: teamMeta.name, path: teamMeta.path }
    : fallbackTeamName && normalizeText(fallbackTeamName) !== 'none'
      ? { name: fallbackTeamName, path: fallbackTeamName }
      : null

  const seniorityName = row.seniority_level?.trim() || null
  const seniorityRank =
    typeof row.seniority_rank === 'number' && Number.isFinite(row.seniority_rank)
      ? row.seniority_rank
      : null
  const seniority_level =
    seniorityName !== null && seniorityRank !== null
      ? { name: seniorityName, rank: seniorityRank }
      : null

  const managerRow = row.manager_id ? snapshot.activeById.get(row.manager_id) ?? null : null
  const manager = managerRow
    ? {
        name: managerRow.name.trim(),
        work_email: managerRow.email?.trim() || null,
      }
    : null

  const headed = snapshot.headedTeamPathsByEmployeeId.get(row.id)
  const heads_team = headed && headed.length > 0 ? headed.join(', ') : null

  return {
    name: row.name.trim(),
    work_email: row.email?.trim() || null,
    designation: row.designation?.trim() || null,
    employment_type: row.employment_type?.trim() || null,
    team,
    seniority_level,
    manager,
    heads_team,
  }
}

/** Loads `public.directory` and `public.departments` under the caller's RLS session. */
export async function loadDirectorySnapshot(
  supabase: Pick<DirectoryLookupClient, 'from'>,
): Promise<DirectorySnapshot> {
  const [dirRes, deptRes] = await Promise.all([
    supabase.from('directory').select(DIRECTORY_SELECT),
    supabase.from('departments').select(DEPARTMENTS_SELECT),
  ])

  let directoryData = dirRes.data as RawDirectoryRow[] | null
  let directoryError = dirRes.error
  if (directoryError && MISSING_COLUMN_CODES.has(directoryError.code ?? '')) {
    const fallback = await supabase.from('directory').select(LEGACY_DIRECTORY_SELECT)
    directoryData = (fallback.data ?? null) as RawDirectoryRow[] | null
    directoryError = fallback.error
  }
  if (directoryError) {
    console.error('mcp directory: load failed', { code: directoryError.code ?? null })
    throw new Error('Could not read the directory.')
  }

  let departmentData = deptRes.data as RawDepartmentRow[] | null
  let departmentError = deptRes.error
  if (departmentError && MISSING_COLUMN_CODES.has(departmentError.code ?? '')) {
    const fallback = await supabase.from('departments').select(LEGACY_DEPARTMENTS_SELECT)
    departmentData = (fallback.data ?? null) as RawDepartmentRow[] | null
    departmentError = fallback.error
  }
  if (departmentError) {
    console.error('mcp departments: load failed', { code: departmentError.code ?? null })
    throw new Error('Could not read the team structure.')
  }

  return createDirectorySnapshot(directoryData ?? [], departmentData ?? [])
}

export type PersonResolution =
  | { status: 'resolved'; row: RawDirectoryRow }
  | { status: 'no_match' }
  | { status: 'ambiguous'; matches: DirectoryPerson[] }

/**
 * Shared person resolver for `direct_reports` and `reporting_chain`, so "no
 * match" and "matches several people" behave identically everywhere (#258 §3).
 */
export function resolvePerson(snapshot: DirectorySnapshot, query: string): PersonResolution {
  const q = normalizeText(query)
  if (!q) return { status: 'no_match' }

  const exactEmail = snapshot.activeRows.filter(
    (r) => r.email && normalizeText(r.email) === q,
  )
  if (exactEmail.length === 1) return { status: 'resolved', row: exactEmail[0] }

  const exactName = snapshot.activeRows.filter((r) => normalizeText(r.name) === q)
  if (exactName.length === 1) return { status: 'resolved', row: exactName[0] }
  if (exactName.length > 1) {
    return {
      status: 'ambiguous',
      matches: exactName.slice(0, MAX_FIND_RESULTS).map((r) => toDirectoryPerson(r, snapshot)),
    }
  }

  const partial = snapshot.activeRows.filter(
    (r) =>
      normalizeText(r.name).includes(q) ||
      (r.email ? normalizeText(r.email).includes(q) : false),
  )
  if (partial.length === 0) return { status: 'no_match' }
  if (partial.length === 1) return { status: 'resolved', row: partial[0] }

  return {
    status: 'ambiguous',
    matches: partial.slice(0, MAX_FIND_RESULTS).map((r) => toDirectoryPerson(r, snapshot)),
  }
}

/** Tool 1: `find_person(query)` — active staff by name or work email (up to 10). */
export function queryFindPerson(snapshot: DirectorySnapshot, query: string) {
  const q = normalizeText(query)
  if (!q) {
    return { matches: [] as DirectoryPerson[], total_matches: 0, truncated: false }
  }

  const exact: RawDirectoryRow[] = []
  const prefix: RawDirectoryRow[] = []
  const substring: RawDirectoryRow[] = []

  for (const row of snapshot.activeRows) {
    const nameNorm = normalizeText(row.name)
    const emailNorm = row.email ? normalizeText(row.email) : ''
    if (nameNorm === q || (emailNorm && emailNorm === q)) {
      exact.push(row)
    } else if (nameNorm.startsWith(q) || (emailNorm && emailNorm.startsWith(q))) {
      prefix.push(row)
    } else if (nameNorm.includes(q) || (emailNorm && emailNorm.includes(q))) {
      substring.push(row)
    }
  }

  const combined = [...exact, ...prefix, ...substring]
  return {
    matches: combined.slice(0, MAX_FIND_RESULTS).map((row) => toDirectoryPerson(row, snapshot)),
    total_matches: combined.length,
    truncated: combined.length > MAX_FIND_RESULTS,
  }
}

/** Tool 2: `team_members(team, include_sub_teams?)` — members of a team or sub-team. */
export function queryTeamMembers(
  snapshot: DirectorySnapshot,
  teamQuery: string,
  includeSubTeams: boolean = false,
) {
  const raw = teamQuery.trim()
  if (!raw) {
    return {
      status: 'not_found' as const,
      message: 'No matching team found.',
      members: [] as DirectoryPerson[],
    }
  }

  const normalizedPath = normalizeTeamPath(raw)
  const normalizedName = normalizeText(raw)

  let matchedTeamId: string | null = snapshot.teamIdByNormalizedPath.get(normalizedPath) ?? null

  if (!matchedTeamId) {
    const byShortName = snapshot.teamIdByLowerName.get(normalizedName) ?? []
    if (byShortName.length === 1) {
      matchedTeamId = byShortName[0]
    } else if (byShortName.length > 1) {
      return {
        status: 'ambiguous' as const,
        message: 'More than one team has that name. Specify the full team path.',
        matching_teams: byShortName
          .map((id) => snapshot.teamsById.get(id)!)
          .map((t) => ({ name: t.name, path: t.path })),
        members: [] as DirectoryPerson[],
      }
    }
  }

  if (!matchedTeamId) {
    const partialTeams = [...snapshot.teamsById.values()].filter(
      (t) =>
        normalizeText(t.name).includes(normalizedName) ||
        normalizeTeamPath(t.path).includes(normalizedPath),
    )
    if (partialTeams.length === 1) {
      matchedTeamId = partialTeams[0].id
    } else if (partialTeams.length > 1) {
      return {
        status: 'ambiguous' as const,
        message: 'More than one team matches that query. Specify the full team path.',
        matching_teams: partialTeams.map((t) => ({ name: t.name, path: t.path })),
        members: [] as DirectoryPerson[],
      }
    }
  }

  if (!matchedTeamId) {
    return {
      status: 'not_found' as const,
      message: 'No matching team found.',
      members: [] as DirectoryPerson[],
    }
  }

  const targetTeam = snapshot.teamsById.get(matchedTeamId)!
  const allowedTeamIds = new Set<string>([targetTeam.id])
  if (includeSubTeams) {
    const queue = [...targetTeam.childrenIds]
    while (queue.length > 0) {
      const nextId = queue.shift()!
      if (allowedTeamIds.has(nextId)) continue
      allowedTeamIds.add(nextId)
      const childMeta = snapshot.teamsById.get(nextId)
      if (childMeta) queue.push(...childMeta.childrenIds)
    }
  }

  const members = snapshot.activeRows
    .filter((row) => {
      const empTeamId = snapshot.resolvedTeamIdByEmployeeId.get(row.id) ?? null
      return empTeamId !== null && allowedTeamIds.has(empTeamId)
    })
    .map((row) => toDirectoryPerson(row, snapshot))

  return {
    status: 'ok' as const,
    team: { name: targetTeam.name, path: targetTeam.path },
    include_sub_teams: includeSubTeams,
    members,
  }
}

/** Tool 3: `direct_reports(person)` — active staff whose `manager_id` is this person. */
export function queryDirectReports(snapshot: DirectorySnapshot, personQuery: string) {
  const resolved = resolvePerson(snapshot, personQuery)
  if (resolved.status === 'no_match') {
    return {
      status: 'no_match' as const,
      message: 'No matching active person found.',
      direct_reports: [] as DirectoryPerson[],
    }
  }
  if (resolved.status === 'ambiguous') {
    return {
      status: 'ambiguous' as const,
      message: 'More than one active person matches that query. Specify their full name or work email.',
      matches: resolved.matches,
      direct_reports: [] as DirectoryPerson[],
    }
  }

  const reports = snapshot.activeRows
    .filter((row) => row.manager_id === resolved.row.id && row.id !== resolved.row.id)
    .map((row) => toDirectoryPerson(row, snapshot))

  return {
    status: 'ok' as const,
    person: toDirectoryPerson(resolved.row, snapshot),
    direct_reports: reports,
  }
}

/** Tool 4: `reporting_chain(person)` — person → manager → ... → top, cycle-safe. */
export function queryReportingChain(snapshot: DirectorySnapshot, personQuery: string) {
  const resolved = resolvePerson(snapshot, personQuery)
  if (resolved.status === 'no_match') {
    return {
      status: 'no_match' as const,
      message: 'No matching active person found.',
      chain: [] as DirectoryPerson[],
    }
  }
  if (resolved.status === 'ambiguous') {
    return {
      status: 'ambiguous' as const,
      message: 'More than one active person matches that query. Specify their full name or work email.',
      matches: resolved.matches,
      chain: [] as DirectoryPerson[],
    }
  }

  const chain: DirectoryPerson[] = []
  const seen = new Set<string>()
  let current: RawDirectoryRow | undefined = resolved.row

  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.push(toDirectoryPerson(current, snapshot))
    current = current.manager_id ? snapshot.activeById.get(current.manager_id) : undefined
  }

  return {
    status: 'ok' as const,
    chain,
  }
}

/** Tool 5: `org_structure()` — the team tree with each team's head and headcount, no member list. */
export function queryOrgStructure(snapshot: DirectorySnapshot): { teams: OrgTeamNode[] } {
  const directCountByTeamId = new Map<string, number>()
  for (const row of snapshot.activeRows) {
    const teamId = snapshot.resolvedTeamIdByEmployeeId.get(row.id)
    if (teamId) {
      directCountByTeamId.set(teamId, (directCountByTeamId.get(teamId) ?? 0) + 1)
    }
  }

  const visited = new Set<string>()
  const buildNode = (teamId: string): OrgTeamNode | null => {
    if (visited.has(teamId)) return null
    visited.add(teamId)
    const meta = snapshot.teamsById.get(teamId)
    if (!meta) return null

    const sub_teams = meta.childrenIds
      .map(buildNode)
      .filter((child): child is OrgTeamNode => child !== null)

    const member_count = directCountByTeamId.get(teamId) ?? 0
    const headcount = member_count + sub_teams.reduce((sum, child) => sum + child.headcount, 0)
    const headRow = meta.headEmployeeId ? snapshot.activeById.get(meta.headEmployeeId) ?? null : null
    const head = headRow
      ? { name: headRow.name.trim(), work_email: headRow.email?.trim() || null }
      : null

    return {
      name: meta.name,
      path: meta.path,
      parent: meta.parentName,
      description: meta.description,
      head,
      member_count,
      headcount,
      sub_teams,
    }
  }

  const teams = snapshot.rootTeamIds
    .map(buildNode)
    .filter((node): node is OrgTeamNode => node !== null)

  return { teams }
}
