// @vitest-environment jsdom

// ============================================================================
// Clicking through the Assign / Edit HOD dialog.
// ----------------------------------------------------------------------------
// Naming a head gives that person a team's appraisals and feedback, and this
// dialog is all that tells the administrator so. The wording for each shape of
// preview is covered in `hod-dialog.test.tsx`; here it is what happens over
// time: picking, clearing, waiting, saving.
//
// Everybody below is invented.
// ============================================================================

import React, { Profiler } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Department } from '@/lib/departments/types';
import { EditHodDialog, type HodPreviewData } from './_components/edit-hod-dialog';
import { DepartmentsClient } from './departments-client';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ASHA = '00000000-0000-0000-0000-0000000000a1';
const BILAL = '00000000-0000-0000-0000-0000000000b1';

const employees = [
  { id: ASHA, name: 'Asha Kumar', email: 'asha.kumar@example.com', team: 'Design' },
  { id: BILAL, name: 'Bilal Sheikh', email: 'bilal.sheikh@example.com', team: 'Design' },
];

const department = (over: Partial<Department> = {}): Department => ({
  id: '00000000-0000-0000-0000-0000000000d1',
  name: 'Design',
  head_of_department_id: null,
  is_archived: false,
  employee_count: 3,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...over,
});

const preview = (over: Partial<HodPreviewData> = {}): HodPreviewData => ({
  moving: [],
  keeping: [],
  headHasNoManager: false,
  newHead: { id: ASHA, name: 'Asha Kumar' },
  clearing: false,
  ...over,
});

const forAsha = preview({ moving: [{ id: 'e1', name: 'Dev Mehta' }] });
const forBilal = preview({
  moving: [{ id: 'e2', name: 'Kiran Rao' }],
  newHead: { id: BILAL, name: 'Bilal Sheikh' },
});

const manyPeople = (prefix: string) =>
  Array.from({ length: 7 }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix} ${i + 1}` }));

// -- A server the test answers by hand ---------------------------------------

interface Call {
  url: string;
  method: string;
  body: unknown;
  signal?: AbortSignal | null;
  respond: (json: unknown, ok?: boolean) => Promise<void>;
  fail: (error: Error) => Promise<void>;
}

let calls: Call[];

/** Lets a settled fetch, its `json()` and the state update all run. */
const settle = (finish: () => void) =>
  act(async () => {
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

/** Deliberately ignores the abort signal: a late answer must still be dropped. */
const fakeFetch = (url: string, init?: RequestInit) =>
  new Promise((resolve, reject) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(init.body as string) : undefined,
      signal: init?.signal,
      respond: (json, ok = true) => settle(() => resolve({ ok, json: async () => json })),
      fail: (error) => settle(() => reject(error)),
    });
  });

const lastCall = () => calls[calls.length - 1];
const answer = (data: HodPreviewData) => lastCall().respond({ success: true, data });
const saves = () => calls.filter((call) => call.method === 'PATCH');

// -- Harness ------------------------------------------------------------------

let consoleSpies: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  calls = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  consoleSpies = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')];
});

afterEach(() => {
  cleanup();
  // An `act()` or accessibility warning is a failure, not background noise.
  const noise = consoleSpies.flatMap((spy) => spy.mock.calls);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(noise).toEqual([]);
});

function setup(over: Partial<Department> = {}) {
  const user = userEvent.setup();
  const onOpenChange = vi.fn();
  const onSaved = vi.fn();
  /** What was on screen at any commit where Save named one person and the preview another. */
  const mismatches: string[] = [];
  /** The dialog's text at every commit. */
  const commits: string[] = [];

  const checkCommit = () => {
    commits.push(document.querySelector('[role="dialog"] form')?.textContent ?? '');
    const save = screen.queryByRole('button', { name: 'Save Assignment' });
    if (!save || (save as HTMLButtonElement).disabled) return;
    const picked = document.getElementById('hodPicker')?.textContent ?? '';
    const shown = status().textContent ?? '';
    const named = employees.find((e) => shown.includes(e.name));
    if (named && !picked.includes(named.name)) {
      mismatches.push(`picker "${picked}", preview "${shown}"`);
    }
  };

  const ui = (props: { open: boolean; department: Department | null }) => (
    <Profiler id="hod" onRender={checkCommit}>
      <EditHodDialog
        {...props}
        employees={employees}
        onOpenChange={onOpenChange}
        onSaved={onSaved}
      />
    </Profiler>
  );
  const view = render(ui({ open: true, department: department(over) }));
  const show = (open: boolean, next: Department | null) =>
    view.rerender(ui({ open, department: next }));

  return { user, onOpenChange, onSaved, mismatches, commits, show };
}

type User = ReturnType<typeof userEvent.setup>;

async function pick(user: User, name: string) {
  await user.click(screen.getByRole('button', { name: /^Head of Department/ }));
  await user.click(screen.getByRole('option', { name: new RegExp(name) }));
}

const clearHead = (user: User) => user.click(screen.getByRole('button', { name: 'Clear selection' }));
const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Sav/ });
const dialogText = () => screen.getByRole('dialog').textContent ?? '';
/** The preview's own region. The picker's list has one too, outside the form. */
const status = () => {
  const regions = document.querySelectorAll('[role="dialog"] form [role="status"]');
  expect(regions).toHaveLength(1);
  return regions[0];
};

/** A dialog on a team Asha heads, with its preview loaded. */
async function loaded(data: HodPreviewData = forAsha) {
  const context = setup({ head_of_department_id: ASHA });
  await answer(data);
  return context;
}

// -- Tests --------------------------------------------------------------------

describe('picking and clearing a head', () => {
  it('previews the person picked', async () => {
    const { user } = setup();
    await answer(preview({ clearing: true, newHead: null }));

    await pick(user, 'Asha Kumar');
    expect(lastCall().url).toContain(`headId=${ASHA}`);
    await answer(forAsha);

    expect(dialogText()).toContain('Will report to Asha Kumar (1)');
    expect(dialogText()).toContain('Dev Mehta');
  });

  it('asks again when the head changes, and drops the old answer at once', async () => {
    const { user } = await loaded();

    await pick(user, 'Bilal Sheikh');
    expect(lastCall().url).toContain(`headId=${BILAL}`);
    expect(dialogText()).not.toContain('Dev Mehta');
    expect(dialogText()).toContain('Checking whose reporting line will change...');

    await answer(forBilal);
    expect(dialogText()).toContain('Will report to Bilal Sheikh (1)');
    expect(dialogText()).not.toContain('Dev Mehta');
  });

  it('says where people go when the head is cleared', async () => {
    const { user } = await loaded();

    await clearHead(user);
    expect(lastCall().url).not.toContain('headId');
    await answer(
      preview({
        clearing: true,
        newHead: { id: 'h9', name: 'Mira Nair' },
        moving: [{ id: 'e1', name: 'Dev Mehta' }],
      })
    );

    expect(dialogText()).toContain('takes the head of a team above it: Mira Nair.');
    expect(dialogText()).toContain('Will report to Mira Nair (1)');
    expect(status().textContent).toBe(
      '1 person will report to Mira Nair. Mira Nair will be able to open their confirmations, appraisals and peer feedback.'
    );
  });

  it('says people will have no manager when there is no head above', async () => {
    const { user } = await loaded();

    await clearHead(user);
    await answer(
      preview({ clearing: true, newHead: null, moving: [{ id: 'e1', name: 'Dev Mehta' }] })
    );

    expect(dialogText()).toContain('no team above this one has a head');
    expect(dialogText()).toContain('Will have no manager (1)');
    expect(status().textContent).toBe('1 person will have no manager.');
  });

  it('gives no all-clear for an empty preview, which a refused caller also gets', async () => {
    await loaded(preview());

    expect(dialogText()).toContain('This preview lists no reporting lines to change.');
    expect(status().textContent).toBe('This preview lists no reporting lines to change.');
    expect(dialogText()).not.toMatch(/nobody|no one|nothing|no changes?\b|not affected|safe/i);
    // What saving still grants, later joiners included, stays on screen.
    expect(dialogText()).toContain('will report to Asha Kumar');
    expect(dialogText()).toContain('peer feedback');
  });
});

describe('answers that arrive out of order', () => {
  it('never shows the slow answer for one head against another', async () => {
    const { user } = setup();
    await answer(preview({ clearing: true, newHead: null }));

    await pick(user, 'Asha Kumar');
    const slow = lastCall();
    await pick(user, 'Bilal Sheikh');
    const fast = lastCall();
    expect(slow.signal?.aborted).toBe(true);

    await fast.respond({ success: true, data: forBilal });
    await slow.respond({ success: true, data: forAsha });

    expect(dialogText()).toContain('Will report to Bilal Sheikh (1)');
    expect(dialogText()).not.toContain('Dev Mehta');
    expect(status().textContent).toBe(
      '1 person will report to Bilal Sheikh. Bilal Sheikh will be able to open their confirmations, appraisals and peer feedback.'
    );
  });

  it('keeps waiting when only the superseded answer has arrived', async () => {
    const { user } = await loaded();
    await pick(user, 'Bilal Sheikh');
    const slow = lastCall();
    await clearHead(user);

    await slow.respond({ success: true, data: forBilal });

    expect(dialogText()).not.toContain('Kiran Rao');
    expect(status().textContent).toBe('Checking whose reporting line will change...');
    expect(saveButton().disabled).toBe(true);
  });

  it('ignores a late failure from a superseded request', async () => {
    const { user } = setup({ head_of_department_id: ASHA });
    const slow = lastCall();
    await pick(user, 'Bilal Sheikh');
    await answer(forBilal);

    await slow.fail(new TypeError('network'));

    expect(dialogText()).toContain('Kiran Rao');
    expect(saveButton().disabled).toBe(false);
  });
});

describe('the Save button', () => {
  it('is disabled, and the form inert, until the preview has loaded', async () => {
    setup({ head_of_department_id: ASHA });
    expect(saveButton().disabled).toBe(true);

    await act(async () => {
      fireEvent.submit(saveButton().closest('form')!);
    });
    expect(saves()).toHaveLength(0);

    await answer(forAsha);
    expect(saveButton().disabled).toBe(false);
  });

  it('is disabled again as soon as the selection changes', async () => {
    const { user } = await loaded();

    await pick(user, 'Bilal Sheikh');
    expect(saveButton().disabled).toBe(true);
    await answer(forBilal);
    expect(saveButton().disabled).toBe(false);
  });

  it('is never enabled beside a preview for somebody else, in any commit', async () => {
    const { user, mismatches } = await loaded();

    await pick(user, 'Bilal Sheikh');
    await answer(forBilal);
    await clearHead(user);
    await answer(preview({ clearing: true, newHead: null }));

    expect(mismatches).toEqual([]);
  });

  it('does not carry one team’s preview into the next team opened', async () => {
    const { show, commits } = await loaded();
    show(false, null);
    commits.length = 0;

    show(
      true,
      department({ id: '00000000-0000-0000-0000-0000000000d2', head_of_department_id: BILAL })
    );

    expect(commits.filter((text) => text.includes('Dev Mehta'))).toEqual([]);
    expect(saveButton().disabled).toBe(true);
    expect(lastCall().url).toContain(`headId=${BILAL}`);
  });
});

describe('saving', () => {
  it('saves the person previewed, then toasts, closes and refreshes', async () => {
    const { user, onOpenChange, onSaved } = await loaded();
    await pick(user, 'Bilal Sheikh');
    await answer(forBilal);

    await user.click(saveButton());
    expect(saves()).toHaveLength(1);
    expect(saves()[0].body).toMatchObject({ head_of_department_id: BILAL });
    expect(saveButton().textContent).toBe('Saving...');
    expect(saveButton().disabled).toBe(true);
    expect(onOpenChange).not.toHaveBeenCalled();

    await saves()[0].respond({ success: true });

    expect(toast.success).toHaveBeenCalledWith('Updated Head of Department for Design');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('stays open, with the choice and preview intact, when the save is refused', async () => {
    const { user, onOpenChange, onSaved } = await loaded();

    await user.click(saveButton());
    await saves()[0].respond({ success: false, error: 'You cannot assign a head.' }, false);

    expect(toast.error).toHaveBeenCalledWith('You cannot assign a head.');
    expect(toast.success).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(dialogText()).toContain('Dev Mehta');
    expect(saveButton().disabled).toBe(false);
  });

  it('stays open when the save never reaches the server', async () => {
    const { user, onOpenChange } = await loaded();

    await user.click(saveButton());
    await saves()[0].fail(new TypeError('network'));

    expect(toast.error).toHaveBeenCalledWith('Error updating HOD');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(saveButton().disabled).toBe(false);
  });

  it('cannot be dismissed while the save is in flight', async () => {
    const { user, onOpenChange } = await loaded();
    await user.click(saveButton());

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onOpenChange).not.toHaveBeenCalled();
    await saves()[0].respond({ success: true });
    expect(onOpenChange).toHaveBeenCalledTimes(1);
  });

  it('can be dismissed when nothing is being saved', async () => {
    const { user, onOpenChange } = await loaded();
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('loading, errors and what is announced', () => {
  it('carries loading, result and error through one live region', async () => {
    const { user } = setup({ head_of_department_id: ASHA });
    const region = status();
    expect(region.textContent).toBe('Checking whose reporting line will change...');

    await answer(forAsha);
    expect(status()).toBe(region);
    expect(region.textContent).toBe(
      '1 person will report to Asha Kumar. Asha Kumar will be able to open their confirmations, appraisals and peer feedback.'
    );

    await pick(user, 'Bilal Sheikh');
    expect(status()).toBe(region);
    expect(region.textContent).toBe('Checking whose reporting line will change...');

    await lastCall().respond({ success: false, error: 'That person cannot be a head.' }, false);
    expect(status()).toBe(region);
    expect(region.textContent).toBe('That person cannot be a head.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the server’s reason when the preview is refused, and blocks Save', async () => {
    setup({ head_of_department_id: ASHA });
    await lastCall().respond({ success: false, error: 'That person cannot be a head.' }, false);

    // Once in the live region, once on screen.
    expect(screen.getAllByText('That person cannot be a head.')).toHaveLength(2);
    expect(dialogText()).not.toContain('Checking whose');
    expect(saveButton().disabled).toBe(true);
  });

  it('shows an error when the preview cannot be fetched, and recovers on a new pick', async () => {
    const { user } = setup({ head_of_department_id: ASHA });
    await lastCall().fail(new TypeError('network'));

    expect(screen.getAllByText('Could not preview reporting line changes.')).toHaveLength(2);
    expect(saveButton().disabled).toBe(true);

    await pick(user, 'Bilal Sheikh');
    await answer(forBilal);
    expect(dialogText()).not.toContain('Could not preview');
    expect(saveButton().disabled).toBe(false);
  });
});

describe('a long list', () => {
  it('opens in full on request, each list on its own, and closes for a new head', async () => {
    const long = preview({
      moving: manyPeople('Mover'),
      keeping: manyPeople('Keeper').map((p) => ({ ...p, reason: 'explicit' as const })),
    });
    const { user } = await loaded(long);
    expect(dialogText()).not.toContain('Mover 6');

    await user.click(screen.getByRole('button', { name: /^Show all 7\s*who will move$/ }));
    expect(dialogText()).toContain('Mover 7');
    expect(dialogText()).not.toContain('Keeper 6');
    expect(saves()).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: /^Show all 7\s*who keep their manager$/ }));
    expect(dialogText()).toContain('Keeper 7');

    await user.click(screen.getByRole('button', { name: /^Show fewer\s*who will move$/ }));
    expect(dialogText()).not.toContain('Mover 6');

    await pick(user, 'Bilal Sheikh');
    await answer({ ...long, newHead: { id: BILAL, name: 'Bilal Sheikh' } });
    expect(dialogText()).not.toContain('Keeper 6');
  });
});

describe('from the departments screen', () => {
  const list = [department({ head_of_department_id: ASHA })];
  const listCalls = () => calls.filter((call) => call.url.startsWith('/api/departments?'));

  it('opens on the team’s current head, and reloads the list after saving', async () => {
    const user = userEvent.setup();
    render(<DepartmentsClient canEditTeamStructure employees={employees} />);
    await lastCall().respond({ success: true, data: list });

    const row = screen.getByRole('row', { name: /Design/ });
    await user.click(within(row).getByRole('button', { name: 'Actions for Design' }));
    await user.click(screen.getByRole('menuitem', { name: 'Assign / Edit HOD' }));

    expect(lastCall().url).toContain(`headId=${ASHA}`);
    await answer(forAsha);
    await user.click(saveButton());
    await saves()[0].respond({ success: true });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(listCalls()).toHaveLength(2);
    await listCalls()[1].respond({ success: true, data: list });
  });
});
