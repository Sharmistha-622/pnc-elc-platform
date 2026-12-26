import { requireFeature } from '@/lib/rbac/requireFeature';
import { FEATURE_ACCESS } from '@/lib/role-constants';

import { DepartmentsClient } from './departments-client';

// The route group's layout gates this on `dataManagement`. Calling the gate
// again here is what hands back the resolved role, which decides whether the
// tree may be reshaped: a department's name, description and archived flag
// are `masterData`, but nesting one team inside another is `teamStructure` —
// Super Admin and PnC Admin only. Both the effective and the original role
// must pass, so an emulated role never widens what is on offer. Every write
// is checked again in `POST`/`PATCH /api/departments`, by
// `departments_parent_roles`, and by the `departments_check_tree` trigger.
export default async function DepartmentsManagementPage() {
  const caller = await requireFeature('dataManagement');
  const canEditTeamStructure =
    Boolean(caller.role && FEATURE_ACCESS.teamStructure.includes(caller.role)) &&
    Boolean(caller.originalRole && FEATURE_ACCESS.teamStructure.includes(caller.originalRole));

  return <DepartmentsClient canEditTeamStructure={canEditTeamStructure} />;
}
