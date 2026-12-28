import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/rbac/guard';
import {
  getCampuses,
  createCampus,
  updateCampus,
  pickCampusUpdates,
} from '@/lib/campuses/service';
import type { CampusStatus } from '@/lib/campuses/types';

function isCampusStatus(value: unknown): value is CampusStatus {
  return value === 'active' || value === 'closed';
}

function routeFailure(context: string, error: unknown, fallback: string) {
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
    const includeClosed = searchParams.get('includeClosed') !== 'false';
    const campuses = await getCampuses(includeClosed);
    return NextResponse.json({ success: true, data: campuses });
  } catch (error: unknown) {
    return routeFailure('campuses GET', error, 'Failed to fetch campuses');
  }
}

export async function POST(req: NextRequest) {
  // Reading the list is open to staff; changing master data is not.
  const access = await guard('masterData');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: 'Invalid request body' },
        { status: 400 }
      );
    }
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return NextResponse.json(
        { success: false, error: 'Campus name is required' },
        { status: 400 }
      );
    }

    let status: CampusStatus = 'active';
    if (body.status !== undefined) {
      if (!isCampusStatus(body.status)) {
        return NextResponse.json(
          { success: false, error: 'Campus status must be active or closed' },
          { status: 400 }
        );
      }
      status = body.status;
    }

    const newCampus = await createCampus({
      name: body.name.trim(),
      status,
    });

    return NextResponse.json({ success: true, data: newCampus }, { status: 201 });
  } catch (error: unknown) {
    return routeFailure('campuses POST', error, 'Failed to create campus');
  }
}

export async function PATCH(req: NextRequest) {
  const access = await guard('masterData');
  if (!access.ok) return NextResponse.json({ success: false, error: access.error }, { status: 403 });

  try {
    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { success: false, error: 'Invalid request body' },
        { status: 400 }
      );
    }

    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Campus ID is required' },
        { status: 400 }
      );
    }

    if (body.action === 'toggle_archive') {
      const status: CampusStatus = body.is_archived ? 'closed' : 'active';
      const updated = await updateCampus(id, { status });
      return NextResponse.json({ success: true, data: updated });
    }

    const updates = pickCampusUpdates(body as Record<string, unknown>);

    if ('name' in updates) {
      const name = typeof updates.name === 'string' ? updates.name.trim() : '';
      if (!name) {
        return NextResponse.json(
          { success: false, error: 'Campus name is required' },
          { status: 400 }
        );
      }
      updates.name = name;
    }

    if ('status' in updates) {
      if (!isCampusStatus(updates.status)) {
        return NextResponse.json(
          { success: false, error: 'Campus status must be active or closed' },
          { status: 400 }
        );
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ success: false, error: 'Nothing to update' }, { status: 400 });
    }

    const updated = await updateCampus(id, updates);
    return NextResponse.json({ success: true, data: updated });
  } catch (error: unknown) {
    return routeFailure('campuses PATCH', error, 'Failed to update campus');
  }
}
