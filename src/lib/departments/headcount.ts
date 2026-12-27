import { departmentIdByName, type TeamRecord } from '@/lib/org/teamTree';
import type { Department } from './types';

export interface HeadcountEmployee {
  department_id?: string | null;
  team?: string | null;
  status?: string | null;
}

/**
 * Computes active employee counts per department, rolling sub-teams up into
 * their parent department (matching `buildTeamTree` and the MCP directory).
 * Pure and cycle-safe so it can be shared between server and client and
 * unit-tested without a database.
 */
export function attachDepartmentHeadcounts(
  departments: Omit<Department, 'employee_count'>[],
  employees: HeadcountEmployee[]
): Department[] {
  const records: TeamRecord[] = departments.map((d) => ({
    id: d.id,
    name: d.name,
    parentId: d.parent_id ?? null,
  }));
  const knownIds = new Set(departments.map((d) => d.id));
  const idByName = departmentIdByName(records);

  const directCounts = new Map<string, number>();
  for (const emp of employees) {
    if (emp.status !== undefined && emp.status !== null && emp.status !== 'active') continue;
    const deptId =
      emp.department_id && knownIds.has(emp.department_id)
        ? emp.department_id
        : idByName(emp.team);
    if (!deptId) continue;
    directCounts.set(deptId, (directCounts.get(deptId) ?? 0) + 1);
  }

  const childrenOf = new Map<string, string[]>();
  for (const d of departments) {
    if (!d.parent_id || d.parent_id === d.id || !knownIds.has(d.parent_id)) continue;
    const list = childrenOf.get(d.parent_id) ?? [];
    list.push(d.id);
    childrenOf.set(d.parent_id, list);
  }

  const rolledUpCache = new Map<string, number>();
  const rolledUpCount = (id: string, visiting: Set<string>): number => {
    const cached = rolledUpCache.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let total = directCounts.get(id) ?? 0;
    for (const childId of childrenOf.get(id) ?? []) {
      total += rolledUpCount(childId, visiting);
    }
    visiting.delete(id);
    rolledUpCache.set(id, total);
    return total;
  };

  return departments.map((d) => ({
    ...d,
    employee_count: rolledUpCount(d.id, new Set()),
  }));
}

/**
 * Total active staff across a list of departments whose `employee_count`
 * already rolls up sub-teams. Sums only top-level rows (departments whose
 * parent is absent from the list) so sub-team members are never double-counted.
 */
export function totalDepartmentHeadcount(
  departments: Pick<Department, 'id' | 'parent_id' | 'employee_count'>[]
): number {
  const byId = new Set(departments.map((d) => d.id));
  return departments.reduce((sum, d) => {
    if (d.parent_id && byId.has(d.parent_id)) return sum;
    return sum + d.employee_count;
  }, 0);
}
