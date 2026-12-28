import { createServerSupabaseClient } from '@/lib/supabase/server'
import { profileAccess } from './access'
import { departmentOf } from '@/lib/employees/department'
import { headedTeamFor, type DepartmentRow, type ReportsTo } from './reportingLine'

export type EmployeeDetail = {
  id: string
  name: string
  email: string | null
  joining_date: string
  exit_date?: string | null
  status: string
  employee_type: string
  team: string | null
  headsDepartment: string | null
  reportsTo: ReportsTo | null
}

export async function getProfileData(employeeId: string) {
  // `employee_profiles` is identity data and loads only for the person or the
  // roles that handle ID documents. A directory role without identity access
  // still gets the general row, and is told why the rest is missing.
  const access = await profileAccess(employeeId)
  if (!access.general && !access.identity) {
    return {
      profile: null,
      relationshipTypes: [],
      idProofTypes: [],
      employee: null,
      employeeName: 'Employee',
      canViewIdentity: false,
    }
  }

  const supabase = await createServerSupabaseClient()

  // Query employee with safe fallback if exit_date doesn't exist
  const getEmployee = async () => {
    const withExit = await supabase
      .from('employees')
      .select(`
        id,
        name,
        email,
        joining_date,
        exit_date,
        status,
        team,
        department_id,
        manager_id,
        manager_source,
        manager:manager_id ( name ),
        employee_types ( name ),
        teams ( name )
      `)
      .eq('id', employeeId)
      .maybeSingle()

    if (withExit.error) {
      const fallback = await supabase
        .from('employees')
        .select(`
          id,
          name,
          email,
          joining_date,
          status,
          team,
          department_id,
          manager_id,
          manager_source,
          manager:manager_id ( name ),
          employee_types ( name ),
          teams ( name )
        `)
        .eq('id', employeeId)
        .maybeSingle()

      return fallback.data
    }
    return withExit.data
  }

  const [profileResult, relationTypesResult, idProofTypesResult, employeeData, departmentsResult] = await Promise.all([
    access.identity
      ? supabase.from('employee_profiles').select('*').eq('employee_id', employeeId).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('relationship_types').select('*').order('name'),
    supabase.from('id_proof_types').select('*').order('name'),
    getEmployee(),
    supabase
      .from('departments')
      .select('id, name, parent_id, head_of_department_id, is_archived')
      .order('name'),
  ])

  const managerRaw = (employeeData as any)?.manager
  const managerRow = Array.isArray(managerRaw) ? managerRaw[0] : managerRaw
  const managerName =
    typeof managerRow?.name === 'string' && managerRow.name.trim() ? managerRow.name : null
  const managerSource: 'department_head' | 'explicit' =
    (employeeData as any)?.manager_source === 'department_head' ? 'department_head' : 'explicit'

  // Archived teams stay in the list: `department_head_for` walks through them.
  const departments = (departmentsResult?.data ?? []) as DepartmentRow[]
  const headsDepartment =
    departments.find((d) => d.head_of_department_id === employeeId && !d.is_archived)?.name || null

  const employee: EmployeeDetail | null = employeeData
    ? {
        id: employeeData.id,
        name: employeeData.name,
        email: employeeData.email || null,
        joining_date: employeeData.joining_date,
        exit_date: (employeeData as any).exit_date || null,
        status: employeeData.status || 'active',
        employee_type: (employeeData.employee_types as any)?.name || 'Full-Time',
        team: departmentOf(employeeData as { team?: string | null; teams?: { name?: string | null } | null }),
        headsDepartment,
        reportsTo: managerName
          ? {
              name: managerName,
              source: managerSource,
              headOf: headedTeamFor(
                departments,
                (employeeData as any).department_id ?? null,
                (employeeData as any).manager_id ?? null,
              ),
            }
          : null,
      }
    : null

  return {
    profile: profileResult.data,
    relationshipTypes: relationTypesResult.data || [],
    idProofTypes: idProofTypesResult.data || [],
    employee,
    employeeName: employee?.name || 'Employee',
    canViewIdentity: access.identity,
  }
}