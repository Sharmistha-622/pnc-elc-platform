import { NextRequest, NextResponse } from 'next/server';
import { guard } from '@/lib/rbac/guard';
import {
  getEmploymentTypes,
  createEmploymentType,
  updateEmploymentType,
  makeAllEmploymentTypesActive,
  pickEmploymentTypeUpdates,
} from '@/lib/employment-types/service';
import type { EmploymentTypeStatus } from '@/lib/employment-types/types';

function isEmploymentTypeStatus(value: unknown): value is EmploymentTypeStatus {
  return value === 'active' || value === 'archived';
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
    const includeArchived = searchParams.get('includeArchived') !== 'false';
    const types = await getEmploymentTypes(includeArchived);
    return NextResponse.json({ success: true, data: types });
  } catch (error: unknown) {
    return routeFailure('employment-types GET', error, 'Failed to fetch employment types');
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

    if (body.action === 'make_all_active') {
      await makeAllEmploymentTypesActive();
      const allTypes = await getEmploymentTypes(true);
      return NextResponse.json({ success: true, data: allTypes });
    }

    if (typeof body.name !== 'string' || !body.name.trim()) {
      return NextResponse.json(
        { success: false, error: 'Classification title is required' },
        { status: 400 }
      );
    }

    if (body.code !== undefined && typeof body.code !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Classification code must be text' },
        { status: 400 }
      );
    }

    if (
      body.description !== undefined &&
      body.description !== null &&
      typeof body.description !== 'string'
    ) {
      return NextResponse.json(
        { success: false, error: 'Description must be text' },
        { status: 400 }
      );
    }

    let status: EmploymentTypeStatus = 'active';
    if (body.status !== undefined) {
      if (!isEmploymentTypeStatus(body.status)) {
        return NextResponse.json(
          { success: false, error: 'Status must be active or archived' },
          { status: 400 }
        );
      }
      status = body.status;
    }

    const newType = await createEmploymentType({
      code: typeof body.code === 'string' && body.code.trim() ? body.code.trim() : undefined,
      name: body.name.trim(),
      description:
        typeof body.description === 'string' && body.description.trim()
          ? body.description.trim()
          : null,
      status,
    });

    return NextResponse.json({ success: true, data: newType }, { status: 201 });
  } catch (error: unknown) {
    return routeFailure('employment-types POST', error, 'Failed to create employment type');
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
        { success: false, error: 'Employment type ID is required' },
        { status: 400 }
      );
    }

    if (body.action === 'toggle_archive') {
      const status: EmploymentTypeStatus = body.is_archived ? 'archived' : 'active';
      const updated = await updateEmploymentType(id, { status });
      return NextResponse.json({ success: true, data: updated });
    }

    const updates = pickEmploymentTypeUpdates(body as Record<string, unknown>);

    if ('name' in updates) {
      const name = typeof updates.name === 'string' ? updates.name.trim() : '';
      if (!name) {
        return NextResponse.json(
          { success: false, error: 'Classification title is required' },
          { status: 400 }
        );
      }
      updates.name = name;
    }

    if ('code' in updates) {
      const code = typeof updates.code === 'string' ? updates.code.trim() : '';
      if (!code) {
        return NextResponse.json(
          { success: false, error: 'Classification code is required' },
          { status: 400 }
        );
      }
      updates.code = code;
    }

    if ('description' in updates) {
      if (updates.description !== null && typeof updates.description !== 'string') {
        return NextResponse.json(
          { success: false, error: 'Description must be text' },
          { status: 400 }
        );
      }
      updates.description =
        typeof updates.description === 'string' && updates.description.trim()
          ? updates.description.trim()
          : null;
    }

    if ('status' in updates) {
      if (!isEmploymentTypeStatus(updates.status)) {
        return NextResponse.json(
          { success: false, error: 'Status must be active or archived' },
          { status: 400 }
        );
      }
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ success: false, error: 'Nothing to update' }, { status: 400 });
    }

    const updated = await updateEmploymentType(id, updates);
    return NextResponse.json({ success: true, data: updated });
  } catch (error: unknown) {
    return routeFailure('employment-types PATCH', error, 'Failed to update employment type');
  }
}
