import { requireFeature } from '@/lib/rbac/requireFeature';
import { FEATURE_ACCESS } from '@/lib/role-constants';
import { getSeniorityLevels } from '@/lib/seniority-levels/service';

import { SeniorityLevelsClient } from './seniority-levels-client';

// The route group's layout gates this on `dataManagement`. Calling the gate
// again here is what hands back the resolved role, which decides whether the
// screen is read-only: maintaining the levels is `seniorityLevels`, narrower
// than the screen itself, so Platform Admin and Platform Ops read the list
// and change nothing. Both the effective and the original role must pass, so
// an emulated role never widens what is on offer. Every write is checked
// again in `POST`/`PATCH /api/seniority-levels` and by RLS.
export default async function SeniorityLevelsPage() {
  const caller = await requireFeature('dataManagement');
  const canEdit =
    Boolean(caller.role && FEATURE_ACCESS.seniorityLevels.includes(caller.role)) &&
    Boolean(caller.originalRole && FEATURE_ACCESS.seniorityLevels.includes(caller.originalRole));

  const levels = await getSeniorityLevels(true);

  return <SeniorityLevelsClient initialLevels={levels} canEdit={canEdit} />;
}
