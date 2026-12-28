import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHodPreviewUrl,
  canSubmitHodDialog,
  fetchHodPreview,
  HodPreviewPanel,
  previewAnnouncement,
  REPORTING_LINE_NOTE,
  saveHodAssignment,
  visiblePeople,
  type HodPreviewData,
  type HodPreviewState,
} from './_components/edit-hod-dialog';

const DEPT_ID = '00000000-0000-0000-0000-0000000000d1';
const HEAD_ID = '00000000-0000-0000-0000-0000000000a1';

const data = (over: Partial<HodPreviewData> = {}): HodPreviewData => ({
  moving: [],
  keeping: [],
  headHasNoManager: false,
  newHead: { id: HEAD_ID, name: 'Asha Kumar' },
  clearing: false,
  ...over,
});

const render = (over: Partial<HodPreviewData> = {}) =>
  renderToStaticMarkup(<HodPreviewPanel preview={{ status: 'ready', data: data(over) }} />);

const people = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Person ${i + 1}` }));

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

    const html = render(result.ok ? result.data : {});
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
        newHead: { id: HEAD_ID, name: 'Asha Kumar' },
        clearing: false,
      },
    };

    const html = renderToStaticMarkup(<HodPreviewPanel preview={preview} />);
    expect(html).toContain('Kiran Rao');
    expect(html).toContain('manager set directly');
    expect(html).toContain('Mira Nair');
    expect(html).toContain('manages the new head');
    expect(html).toContain('Asha Kumar has no manager set on their own profile.');
  });

  it('does not claim nothing will change when the preview lists nobody', () => {
    // Also what a caller the database refused gets back.
    const html = render();
    expect(html).toContain('This preview lists no reporting lines to change.');
    expect(html).not.toContain('Nobody moves');
    expect(html).toContain(
      'people who join this team, or a sub-team with no head of its own, will report to Asha Kumar, unless their manager is set directly or they manage Asha Kumar.'
    );
  });

  it('names the inherited head, and their new access, when the head is cleared', () => {
    const html = render({
      clearing: true,
      newHead: { id: 'h2', name: 'Mira Nair' },
      moving: [{ id: 'e1', name: 'Dev Mehta' }],
      keeping: [{ id: 'e3', name: 'Sunil Rao', reason: 'manages_the_head' }],
    });
    expect(html).toContain('takes the head of a team above it: Mira Nair.');
    expect(html).toContain('Will report to Mira Nair (1)');
    expect(html).toContain('Mira Nair will be able to open their confirmations, appraisals and peer feedback.');
    expect(html).toContain('manages Mira Nair');
    expect(html).not.toContain('manages the new head');
  });

  it('says people will have no manager when no team above has a head', () => {
    const html = render({ clearing: true, newHead: null, moving: [{ id: 'e1', name: 'Dev Mehta' }] });
    expect(html).toContain('no team above this one has a head');
    expect(html).toContain('Will have no manager (1)');
    expect(html).toContain('will have no manager unless one is set directly');
    expect(html).not.toContain('will be able to open');
  });

  it('keeps one status region through loading, result and error', () => {
    const states: HodPreviewState[] = [
      { status: 'loading' },
      { status: 'ready', data: data({ moving: people(3) }) },
      { status: 'error', message: 'The reporting lines could not be previewed.' },
    ];
    for (const preview of states) {
      const html = renderToStaticMarkup(<HodPreviewPanel preview={preview} />);
      expect(html.startsWith(`<p role="status" class="sr-only">${previewAnnouncement(preview)}</p>`)).toBe(true);
      expect(html).not.toContain('role="alert"');
    }
    expect(previewAnnouncement(states[1])).toBe(
      '3 people will report to Asha Kumar. Asha Kumar will be able to open their confirmations, appraisals and peer feedback.'
    );
    expect(
      previewAnnouncement({ status: 'ready', data: data({ clearing: true, newHead: null, moving: people(1) }) })
    ).toBe('1 person will have no manager.');
  });

  it('cuts a long list short, with a button to show all of it', () => {
    const html = render({ moving: people(7) });
    expect(html).toContain('Person 5');
    expect(html).not.toContain('Person 6');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Show all 7');
    expect(html).toContain('type="button"');
    expect(visiblePeople(people(7), true)).toHaveLength(7);
    expect(render({ moving: people(5) })).not.toContain('Show all');
  });

  it('does not enable Save until the preview has loaded', () => {
    expect(canSubmitHodDialog({ status: 'loading' }, false)).toBe(false);
    expect(canSubmitHodDialog({ status: 'error', message: 'Failed' }, false)).toBe(false);
    expect(
      canSubmitHodDialog(
        { status: 'ready', data: data() },
        true
      )
    ).toBe(false);
    expect(
      canSubmitHodDialog(
        { status: 'ready', data: data() },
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
