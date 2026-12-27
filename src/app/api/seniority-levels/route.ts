import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/rbac/guard';
import {
  archiveSeniorityLevel,
  createSeniorityLevel,
  getSeniorityLevels,
  pickSeniorityLevelUpdates,
  SeniorityLevelError,
  updateSeniorityLevel,
} from '@/lib/seniority-levels/service';

// ============================================================================
// The seniority levels
// ----------------------------------------------------------------------------
// Reading is open to staff (`/api/seniority-levels` is mapped to `self`):
// every screen that shows how senior a colleague is needs the list. Writing
// is `seniorityLevels` — Super Admin and PnC Admin — checked here and again
// by the "people roles write" policy in the database.
//
// Only the fields named in `pickSeniorityLevelUpdates` ever reach the table.
// ============================================================================

/** A rank as the table needs it: a whole number, 1 or more. */
function parseRank(value: unknown): number | null {
  const rank = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof rank !== 'number' || !Number.isInteger(rank) || rank < 1) return null;
  return rank;
}

function routeFailure(context: string, error: unknown, fallback: string) {
  if (error instanceof SeniorityLevelError) {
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
    const levels = await getSeniorityLevels(includeArchived);
    return NextResponse.json({ success: true, data: levels });
  } catch (error: unknown) {
    return routeFailure('seniority-levels GET', error, 'Failed to fetch seniority levels');
  }
}

export async function POST(req: NextRequest) {
  const access = await guard('seniorityLevels');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const body = await req.json();

    if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
      return NextResponse.json({ success: false, error: 'A level needs a name.' }, { status: 400 });
    }
    const rank = parseRank(body.rank);
    if (rank === null) {
      return NextResponse.json(
        { success: false, error: 'A level needs a position: a whole number, 1 being the most senior.' },
        { status: 400 }
      );
    }

    const level = await createSeniorityLevel({
      name: body.name.trim(),
      rank,
      description: typeof body.description === 'string' ? body.description : null,
    });
    return NextResponse.json({ success: true, data: level }, { status: 201 });
  } catch (error: unknown) {
    return routeFailure('seniority-levels POST', error, 'Failed to create the level');
  }
}

export async function PATCH(req: NextRequest) {
  const access = await guard('seniorityLevels');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const body = await req.json();
    const { id, action } = body;

    if (!id || typeof id !== 'string') {
      return NextResponse.json({ success: false, error: 'Level ID is required' }, { status: 400 });
    }

    if (action === 'toggle_archive') {
      const level = await archiveSeniorityLevel(id, Boolean(body.is_archived));
      return NextResponse.json({ success: true, data: level });
    }

    const updates = pickSeniorityLevelUpdates(body);

    if ('name' in updates) {
      const name = typeof updates.name === 'string' ? updates.name.trim() : '';
      if (!name) return NextResponse.json({ success: false, error: 'A level needs a name.' }, { status: 400 });
      updates.name = name;
    }

    if ('rank' in updates) {
      const rank = parseRank(updates.rank);
      if (rank === null) {
        return NextResponse.json(
          { success: false, error: 'A position is a whole number, 1 being the most senior.' },
          { status: 400 }
        );
      }
      updates.rank = rank;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ success: false, error: 'Nothing to update' }, { status: 400 });
    }

    const level = await updateSeniorityLevel(id, updates);
    return NextResponse.json({ success: true, data: level });
  } catch (error: unknown) {
    return routeFailure('seniority-levels PATCH', error, 'Failed to update the level');
  }
}
