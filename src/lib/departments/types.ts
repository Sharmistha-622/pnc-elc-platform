export interface Department {
  id: string;
  name: string;
  /**
   * The team this one sits inside, or null for a top-level team. Set only by
   * Super Admin and PnC Admin (`teamStructure`); the database trigger
   * `departments_check_tree` refuses a cycle or a fifth level whatever the
   * caller's role, and `departments_parent_roles` refuses the write itself to
   * any other signed-in role.
   */
  parent_id?: string | null;
  head_of_department_id?: string | null;
  head_of_department_name?: string | null;
  description?: string | null;
  is_archived: boolean;
  /** Active employees in this department and its sub-teams, computed server-side. */
  employee_count: number;
  created_at: string;
  updated_at: string;
}

export interface CreateDepartmentInput {
  name: string;
  parent_id?: string | null;
  head_of_department_id?: string | null;
  head_of_department_name?: string | null;
  description?: string | null;
}

export interface UpdateDepartmentInput {
  name?: string;
  parent_id?: string | null;
  head_of_department_id?: string | null;
  head_of_department_name?: string | null;
  description?: string | null;
  is_archived?: boolean;
}
