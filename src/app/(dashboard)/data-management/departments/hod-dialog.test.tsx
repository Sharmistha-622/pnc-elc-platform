import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHodPreviewUrl,
  canSubmitHodDialog,
  fetchHodPreview,
  HodPreviewPanel,
  REPORTING_LINE_NOTE,
  saveHodAssignment,
  type HodPreviewState,
} from './_components/edit-hod-dialog';

const DEPT_ID = '00000000-0000-0000-0000-0000000000d1';
const HEAD_ID = '00000000-0000-0000-0000-0000000000a1';

describe('EditHodDialog preview and save behaviour', () => {
  it('loads the preview when a person is picked, and names who moves', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          moving: [{ id: 'e1', name: 'Dev Mehta' }],
          keeping: [],
          headHasNoManager: false,
        },
      }),
    });

    const result = await fetchHodPreview(DEPT_ID, HEAD_ID, undefined, mockFetch as unknown as typeof fetch);
    expect(mockFetch).toHaveBeenCalledWith(
      buildHodPreviewUrl(DEPT_ID, HEAD_ID),
      { signal: undefined }
    );
    expect(result).toEqual({
      ok: true,
      data: {
        moving: [{ id: 'e1', name: 'Dev Mehta' }],
        keeping: [],
        headHasNoManager: false,
      },
    });

    const html = renderToStaticMarkup(
      <HodPreviewPanel
        preview={{ status: 'ready', data: result.ok ? result.data : { moving: [], keeping: [], headHasNoManager: false } }}
        chosenHeadName="Asha Kumar"
      />
    );
    expect(html).toContain('Will report to Asha Kumar (1)');
    expect(html).toContain('Dev Mehta');
    expect(html).toContain(REPORTING_LINE_NOTE.replace(/'/g, '&#x27;'));
  });

  it('names who keeps their own manager, and why', () => {
    const preview: HodPreviewState = {
      status: 'ready',
      data: {
        moving: [],
        keeping: [
          { id: 'e2', name: 'Kiran Rao', reason: 'explicit' },
          { id: 'e3', name: 'Mira Nair', reason: 'manages_the_head' },
        ],
        headHasNoManager: true,
      },
    };

    const html = renderToStaticMarkup(
      <HodPreviewPanel preview={preview} chosenHeadName="Asha Kumar" />
    );
    expect(html).toContain('Kiran Rao');
    expect(html).toContain('manager set directly');
    expect(html).toContain('Mira Nair');
    expect(html).toContain('manages the new head');
    expect(html).toContain('Asha Kumar has no manager set on their own profile.');
  });

  it('says nobody moves for a department with no members', () => {
    const html = renderToStaticMarkup(
      <HodPreviewPanel
        preview={{ status: 'ready', data: { moving: [], keeping: [], headHasNoManager: false } }}
        chosenHeadName="Asha Kumar"
      />
    );
    expect(html).toContain('Nobody moves');
    expect(html).toContain('no reporting lines will change');
  });

  it('does not enable Save until the preview has loaded', () => {
    expect(canSubmitHodDialog({ status: 'loading' }, false)).toBe(false);
    expect(canSubmitHodDialog({ status: 'error', message: 'Failed' }, false)).toBe(false);
    expect(
      canSubmitHodDialog(
        { status: 'ready', data: { moving: [], keeping: [], headHasNoManager: false } },
        true
      )
    ).toBe(false);
    expect(
      canSubmitHodDialog(
        { status: 'ready', data: { moving: [], keeping: [], headHasNoManager: false } },
        false
      )
    ).toBe(true);
  });

  it('sends head_of_department_id, not a typed name', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });

    const result = await saveHodAssignment(DEPT_ID, HEAD_ID, mockFetch as unknown as typeof fetch);
    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledWith('/api/departments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: DEPT_ID, head_of_department_id: HEAD_ID }),
    });
  });

  it('sends null when Unassigned is chosen and omits headId from the preview URL', async () => {
    expect(buildHodPreviewUrl(DEPT_ID, null)).toBe(
      `/api/departments/hod-preview?departmentId=${DEPT_ID}`
    );

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });
    const result = await saveHodAssignment(DEPT_ID, null, mockFetch as unknown as typeof fetch);
    expect(result).toEqual({ ok: true });
    expect(mockFetch).toHaveBeenCalledWith('/api/departments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: DEPT_ID, head_of_department_id: null }),
    });
  });

  it('surfaces the server refusal without closing the dialog', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ success: false, error: 'Only Super Admin and PnC Admin can assign a head.' }),
    });

    const result = await saveHodAssignment(DEPT_ID, HEAD_ID, mockFetch as unknown as typeof fetch);
    expect(result).toEqual({
      ok: false,
      error: 'Only Super Admin and PnC Admin can assign a head.',
    });
  });
});
