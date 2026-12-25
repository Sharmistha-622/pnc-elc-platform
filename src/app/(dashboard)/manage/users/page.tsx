import React from "react";
import { requireFeatureOrBreakGlass } from "@/lib/rbac/breakGlassAccess";
import { FEATURE_ACCESS } from "@/lib/role-constants";
import { isAdminClientConfigured } from "@/lib/supabase/admin";
import { listUsersWithRoles } from "@/lib/rbac/listUsersWithRoles";
import { getDepartments } from "@/lib/departments/service";
import { getSeniorityLevels } from "@/lib/seniority-levels/service";
import { UsersRolesTable } from "./users-roles-table";
import { PageBanner } from "@/components/shared/page-banner";
import { Users } from "lucide-react";

export default async function ManageUsersPage() {
  const caller = await requireFeatureOrBreakGlass("manageUsers");
  // A break-glass account holding an ordinary role can edit roles and
  // departments here, and nothing else on the screen.
  const canManageAccounts =
    FEATURE_ACCESS.manageUsers.includes(caller.role) &&
    FEATURE_ACCESS.manageUsers.includes(caller.originalRole);
  const isConfigured = isAdminClientConfigured();
  const [users, departments, seniorityLevels] = await Promise.all([
    listUsersWithRoles(),
    getDepartments(false),
    getSeniorityLevels(false),
  ]);

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 md:p-6 lg:p-8 max-w-7xl mx-auto w-full pb-20 animate-in fade-in duration-300">
      <PageBanner
        title="Users & Roles"
        description="Allocate administrative privileges, department roles, and user access levels across the platform."
        icon={<Users className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />}
      />

      <UsersRolesTable
        initialUsers={users}
        initialDepartments={departments}
        initialSeniorityLevels={seniorityLevels}
        isConfigured={isConfigured}
        callerRole={caller.originalRole}
        breakGlass={caller.breakGlass}
        canManageAccounts={canManageAccounts}
      />
    </div>
  );
}
