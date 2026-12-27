import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/rbac/guard';
import { headRefusal } from '@/lib/departments/service';
import { isUuid } from '@/lib/offboarding/records';
import { createServerSupabaseClient } from '@/lib/supabase/server';

// ============================================================================
// Whose reporting line a change of head of department would move.
// ----------------------------------------------------------------------------
// `teamStructure`, like the save it previews. The answer comes from the rule
// the save uses (`hod_claim_set`, 202612261000), read as `apply_hod_sweep`
// reads it, on the caller's own session: `manager_id` decides who may open a
// person's appraisal and feedback, so the screen must not show one thing and
// the save do another.
//
// `headId` omitted previews clearing the head. The team then takes the head
// of the nearest department above it, if there is one.
//
// The database checks the caller again and answers a caller it refuses with
// no rows, so it cannot be told apart here from "nobody moves".
// ============================================================================

interface ClaimRow {
  employee_id: string;
  employee_name: string;
  current_manager_id: string | null;
  claimed: boolean;
  skip_reason: 'explicit' | 'is_the_head' | 'manages_the_head' | null;
}

type Client = Awaited<ReturnType<typeof createServerSupabaseClient>>;

/** Logs the code only, and throws the one message the caller may see. */
function check(error: { code?: string } | null) {
  if (!error) return;
  console.error('head of department preview failed', { code: error.code ?? null });
  throw new Error('The reporting lines could not be previewed.');
}

/** The head a department would inherit with none of its own, or null. */
async function inheritedHead(supabase: Client, departmentId: string): Promise<string | null> {
  const department = await supabase
    .from('departments')
    .select('parent_id')
    .eq('id', departmentId)
    .maybeSingle();
  check(department.error);
  if (!department.data?.parent_id) return null;

  const head = await supabase.rpc('department_head_for', {
    p_department_id: department.data.parent_id,
  });
  check(head.error);
  return head.data ?? null;
}

export async function GET(req: NextRequest) {
  const access = await guard('teamStructure');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const { searchParams } = new URL(req.url);
    const departmentId = searchParams.get('departmentId');
    let headId = searchParams.get('headId');

    if (!isUuid(departmentId)) {
      return NextResponse.json({ success: false, error: 'That department is not valid.' }, { status: 400 });
    }
    // The same refusal the save gives, so a head it would reject is never previewed.
    let chosenName: string | null = null;
    if (headId !== null) {
      const head = await headRefusal(headId);
      if ('error' in head) {
        return NextResponse.json({ success: false, error: head.error }, { status: 400 });
      }
      // The stored spelling: the query takes either case, but the ids it is
      // compared with below come back lower-case.
      headId = head.employee.id;
      chosenName = head.employee.name;
    }

    const supabase = await createServerSupabaseClient();

    // Who the team's people would report to once saved. `name` is for the
    // screen: an administrator has to see who is being given access.
    let newHead: { id: string; name: string | null } | null = null;
    let headHasNoManager = false;
    if (headId !== null) {
      const own = await supabase.from('employees').select('manager_id').eq('id', headId).maybeSingle();
      check(own.error);
      headHasNoManager = own.data?.manager_id === null;
      newHead = { id: headId, name: chosenName };
    } else {
      const inherited = await inheritedHead(supabase, departmentId);
      if (inherited) {
        const named = await supabase.from('employees').select('name').eq('id', inherited).maybeSingle();
        check(named.error);
        newHead = { id: inherited, name: named.data?.name ?? null };
      }
    }

    const newHeadId = newHead?.id ?? null;
    const claim = await supabase.rpc('hod_claim_set', {
      p_department_id: departmentId,
      p_new_head: newHeadId,
    });
    check(claim.error);
    const rows = (claim.data ?? []) as ClaimRow[];

    // A claimed person already reporting to that head is not moved by the save.
    const moving = rows
      .filter((row) => row.claimed && row.current_manager_id !== newHeadId)
      .map((row) => ({ id: row.employee_id, name: row.employee_name }));
    const keeping = rows
      .filter((row) => row.skip_reason === 'explicit' || row.skip_reason === 'manages_the_head')
      .map((row) => ({ id: row.employee_id, name: row.employee_name, reason: row.skip_reason }));

    return NextResponse.json({
      success: true,
      data: { moving, keeping, headHasNoManager, newHead, clearing: headId === null },
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'The reporting lines could not be previewed.' },
      { status: 500 }
    );
  }
}
