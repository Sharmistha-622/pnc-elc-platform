import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/rbac/guard';
import {
  getDepartments,
  createDepartment,
  updateDepartment,
  toggleArchiveDepartment,
  pickDepartmentUpdates,
  headRefusal,
  DepartmentError,
} from '@/lib/departments/service';
import { MOVE_REFUSALS, validateTeamParent, type TeamRecord } from '@/lib/org/teamTree';

// ============================================================================
// The departments lookup list, and the shape of the organisation.
// ----------------------------------------------------------------------------
// Reading is open to staff (`/api/departments` is mapped to `self`): every
// form in the app offers the list. Writing is `masterData` — a department's
// name, description and archived flag are lookup data that Platform Admin
// maintains.
//
// `parent_id` is not lookup data. Nesting one team inside another changes who
// sits where in the organisation, so it is `teamStructure`: Super Admin and
// PnC Admin only, checked here before anything is written, and held again by
// `departments_parent_roles` in the database. Only the fields named in
// `pickDepartmentUpdates` ever reach the table: the handler used to spread the
// whole request body, which let any `masterData` role set `parent_id`.
// ============================================================================

/** Every department, as the tree validator reads them. */
async function teamRecords(): Promise<TeamRecord[]> {
  const departments = await getDepartments(true);
  return departments.map((d) => ({ id: d.id, name: d.name, parentId: d.parent_id ?? null }));
}

/**
 * The refusal for a proposed parent, or null when it is allowed. Also refuses
 * a value that is not a string, so `parent_id: {}` cannot reach the table.
 */
async function parentRefusal(teamId: string | null, parentId: unknown): Promise<string | null> {
  if (parentId === null || parentId === undefined) return null;
  if (typeof parentId !== 'string' || !parentId.trim()) return 'That parent team is not valid.';
  const refusal = validateTeamParent(await teamRecords(), teamId, parentId);
  return refusal ? MOVE_REFUSALS[refusal] : null;
}

/**
 * The two head columns to write for a requested head id (`null` unassigns),
 * or the response refusing it. Setting an HOD is `teamStructure` (Super Admin
 * and PnC Admin only), and the stored name always comes from the active
 * employee record rather than free text from the request.
 */
async function headColumns(headId: unknown) {
  const access = await guard('teamStructure');
  if (!access.ok) {
    return { refused: NextResponse.json({ success: false, error: access.error }, { status: 403 }) };
  }
  if (headId === null) {
    return { columns: { head_of_department_id: null, head_of_department_name: null } };
  }
  const head = await headRefusal(headId);
  if ('error' in head) {
    return { refused: NextResponse.json({ success: false, error: head.error }, { status: 400 }) };
  }
  return {
    columns: { head_of_department_id: head.employee.id, head_of_department_name: head.employee.name },
  };
}

function routeFailure(context: string, error: unknown, fallback: string) {
  if (error instanceof DepartmentError) {
    return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  }
  const code =
    error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : null;
  const detail = error instanceof Error ? error.message : null;
  console.error(`${context} failed`, { code, detail });
  return NextResponse.json({ success: false, error: fallback }, { status: 500 });
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const includeArchived = searchParams.get('includeArchived') !== 'false';
    const departments = await getDepartments(includeArchived);
    return NextResponse.json({ success: true, data: departments });
  } catch (error: unknown) {
    return routeFailure('departments GET', error, 'Failed to fetch departments');
  }
}

export async function POST(req: NextRequest) {
  // Reading the list is open to staff; changing master data is not.
  const access = await guard('masterData');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const body = await req.json();
    if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
      return NextResponse.json(
        { success: false, error: 'Department name is required' },
        { status: 400 }
      );
    }

    // A sub-team is a department with a parent, so creating one is a change to
    // the shape of the organisation, not to a lookup list.
    const wantsParent = body.parent_id !== null && body.parent_id !== undefined;
    if (wantsParent) {
      const nesting = await guard('teamStructure');
      if (!nesting.ok) {
        return NextResponse.json({ success: false, error: nesting.error }, { status: 403 });
      }
      const refusal = await parentRefusal(null, body.parent_id);
      if (refusal) return NextResponse.json({ success: false, error: refusal }, { status: 400 });
    }

    const head =
      'head_of_department_id' in body && body.head_of_department_id !== undefined
        ? await headColumns(body.head_of_department_id)
        : null;
    if (head?.refused) return head.refused;

    const newDepartment = await createDepartment({
      name: body.name.trim(),
      parent_id: wantsParent ? String(body.parent_id) : null,
      ...(head?.columns ?? { head_of_department_id: null, head_of_department_name: null }),
      description: body.description || null,
    });

    return NextResponse.json({ success: true, data: newDepartment }, { status: 201 });
  } catch (error: unknown) {
    return routeFailure('departments POST', error, 'Failed to create department');
  }
}

export async function PATCH(req: NextRequest) {
  const access = await guard('masterData');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const body = await req.json();
    const { id, action } = body;

    if (!id || typeof id !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Department ID is required' },
        { status: 400 }
      );
    }

    if (action === 'toggle_archive') {
      const updated = await toggleArchiveDepartment(id, Boolean(body.is_archived));
      return NextResponse.json({ success: true, data: updated });
    }

    const updates = pickDepartmentUpdates(body);

    if ('parent_id' in updates) {
      const nesting = await guard('teamStructure');
      if (!nesting.ok) {
        return NextResponse.json({ success: false, error: nesting.error }, { status: 403 });
      }
      const refusal = await parentRefusal(id, updates.parent_id);
      if (refusal) return NextResponse.json({ success: false, error: refusal }, { status: 400 });
    }

    if ('head_of_department_id' in updates) {
      const head = await headColumns(updates.head_of_department_id);
      if (head.refused) return head.refused;
      Object.assign(updates, head.columns);
    }

    if ('name' in updates) {
      const name = typeof updates.name === 'string' ? updates.name.trim() : '';
      if (!name) {
        return NextResponse.json(
          { success: false, error: 'Department name is required' },
          { status: 400 }
        );
      }
      updates.name = name;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ success: false, error: 'Nothing to update' }, { status: 400 });
    }

    const updated = await updateDepartment(id, updates);
    return NextResponse.json({ success: true, data: updated });
  } catch (error: unknown) {
    return routeFailure('departments PATCH', error, 'Failed to update department');
  }
}
