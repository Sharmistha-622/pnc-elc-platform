import { requireFeature } from '@/lib/rbac/requireFeature';
import { FEATURE_ACCESS } from '@/lib/role-constants';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import type { PickableEmployee } from '@/components/shared/employee-picker';

import { DepartmentsClient } from './departments-client';

// The route group's layout gates this on `dataManagement`. Calling the gate
// again here is what hands back the resolved role, which decides whether the
// tree and department heads may be reshaped: a department's name, description
// and archived flag are `masterData`, but nesting one team inside another and
// assigning a Head of Department are `teamStructure` — Super Admin and PnC
// Admin only. Both the effective and the original role must pass, so an
// emulated role never widens what is on offer. Every write is checked again
// in `POST`/`PATCH /api/departments`, by `departments_parent_roles`, and by
// the `departments_check_tree` trigger.
export default async function DepartmentsManagementPage() {
  const caller = await requireFeature('dataManagement');
  const canEditTeamStructure =
    Boolean(caller.role && FEATURE_ACCESS.teamStructure.includes(caller.role)) &&
    Boolean(caller.originalRole && FEATURE_ACCESS.teamStructure.includes(caller.originalRole));

  let employees: PickableEmployee[] = [];
  if (canEditTeamStructure) {
    try {
      const supabase = await createServerSupabaseClient();
      const { data } = await supabase
        .from('directory')
        .select('id, name, email, team')
        .eq('status', 'active')
        .order('name', { ascending: true });

      employees = (data ?? [])
        .filter((e): e is { id: string; name: string; email: string | null; team: string | null } =>
          Boolean(e.id && e.name)
        )
        .map((e) => ({
          id: e.id,
          name: e.name,
          email: e.email ?? null,
          team: e.team ?? null,
        }));
    } catch {
      employees = [];
    }
  }

  return (
    <DepartmentsClient
      canEditTeamStructure={canEditTeamStructure}
      employees={employees}
    />
  );
}
