import { createServerSupabaseClient } from '@/lib/supabase/server'
import { profileAccess } from './access'
import { departmentOf } from '@/lib/employees/department'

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
  reportsTo: { name: string; source: 'department_head' | 'explicit' } | null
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

  const [profileResult, relationTypesResult, idProofTypesResult, employeeData, headedDeptResult] = await Promise.all([
    access.identity
      ? supabase.from('employee_profiles').select('*').eq('employee_id', employeeId).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('relationship_types').select('*').order('name'),
    supabase.from('id_proof_types').select('*').order('name'),
    getEmployee(),
    supabase
      .from('departments')
      .select('name')
      .eq('head_of_department_id', employeeId)
      .eq('is_archived', false)
      .order('name')
      .limit(1),
  ])

  const managerRaw = (employeeData as any)?.manager
  const managerRow = Array.isArray(managerRaw) ? managerRaw[0] : managerRaw
  const managerName =
    typeof managerRow?.name === 'string' && managerRow.name.trim() ? managerRow.name : null
  const managerSource: 'department_head' | 'explicit' =
    (employeeData as any)?.manager_source === 'department_head' ? 'department_head' : 'explicit'

  const headedRaw = headedDeptResult?.data
  const headedRow = Array.isArray(headedRaw) ? headedRaw[0] : headedRaw
  const headsDepartment =
    typeof headedRow?.name === 'string' && headedRow.name.trim() ? headedRow.name : null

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
        reportsTo: managerName ? { name: managerName, source: managerSource } : null,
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