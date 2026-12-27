import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/rbac/guard';
import {
  getCampuses,
  createCampus,
  updateCampus,
} from '@/lib/campuses/service';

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
    if (!body.name || !body.name.trim()) {
      return NextResponse.json(
        { success: false, error: 'Campus name is required' },
        { status: 400 }
      );
    }

    const newCampus = await createCampus({
      name: body.name.trim(),
      status: body.status || 'active',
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
    const { id, ...updates } = body;

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Campus ID is required' },
        { status: 400 }
      );
    }

    const updated = await updateCampus(id, updates);
    return NextResponse.json({ success: true, data: updated });
  } catch (error: unknown) {
    return routeFailure('campuses PATCH', error, 'Failed to update campus');
  }
}
