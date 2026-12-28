// Where a reporting line set by a head of department came from.

export interface DepartmentRow {
  id: string
  name: string
  parent_id: string | null
  head_of_department_id: string | null
  is_archived?: boolean | null
}

export interface ReportsTo {
  name: string
  source: 'department_head' | 'explicit'
  /** The team the manager heads that put this person under them, if it can be told. */
  headOf: string | null
}

/**
 * The team whose head `managerId` is, as far as this person is concerned: the
 * first team with a head, going up from their own. That is the walk
 * `department_head_for` makes, so a head inherited from a parent team is named
 * for the parent. Null when that head is somebody else.
 */
export function headedTeamFor(
  departments: DepartmentRow[],
  departmentId: string | null,
  managerId: string | null,
): string | null {
  if (!managerId) return null
  const byId = new Map(departments.map((d) => [d.id, d]))
  const seen = new Set<string>()
  let team = departmentId ? byId.get(departmentId) : undefined
  while (team && !seen.has(team.id)) {
    if (team.head_of_department_id) {
      return team.head_of_department_id === managerId ? team.name : null
    }
    seen.add(team.id)
    team = team.parent_id ? byId.get(team.parent_id) : undefined
  }
  return null
}

export function reportingLineNote({ source, headOf }: ReportsTo): string {
  if (source === 'explicit') return 'set for this person'
  return headOf ? `from ${headOf}` : 'from department head'
}
