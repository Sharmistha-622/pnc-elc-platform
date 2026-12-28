import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  EmployeePicker,
  clampActiveIndex,
  filterEmployees,
  scrollActiveOptionIntoView,
  scrollReconciliationKey,
  visibleResultIdsKey,
  type PickableEmployee,
} from './employee-picker';

const SAMPLE_EMPLOYEES: PickableEmployee[] = [
  { id: 'emp-1', name: 'Asha Verma', email: 'asha@example.com', team: 'Platform Dev' },
  { id: 'emp-2', name: 'Dev Malhotra', email: 'dev@example.com', team: 'Finance' },
  { id: 'emp-3', name: 'Ritika Das', email: 'ritika@example.com', team: 'CEO Office' },
];

describe('EmployeePicker helpers (#283)', () => {
  it('filters employees by name, email, or team ignoring case and whitespace', () => {
    expect(filterEmployees(SAMPLE_EMPLOYEES, '  ')).toEqual(SAMPLE_EMPLOYEES);
    expect(filterEmployees(SAMPLE_EMPLOYEES, ' ASHA ').map((e) => e.id)).toEqual(['emp-1']);
    expect(filterEmployees(SAMPLE_EMPLOYEES, 'dev@example').map((e) => e.id)).toEqual(['emp-2']);
    expect(filterEmployees(SAMPLE_EMPLOYEES, 'ceo').map((e) => e.id)).toEqual(['emp-3']);
    expect(filterEmployees(SAMPLE_EMPLOYEES, 'nonexistent')).toEqual([]);
  });

  it('clamps activeIndex safely when the visible list shrinks or empties', () => {
    expect(clampActiveIndex(0, 3)).toBe(0);
    expect(clampActiveIndex(2, 3)).toBe(2);
    expect(clampActiveIndex(10, 3)).toBe(2);
    expect(clampActiveIndex(-1, 3)).toBe(0);
    expect(clampActiveIndex(0, 0)).toBe(-1);
    expect(clampActiveIndex(5, 0)).toBe(-1);
  });

  it('builds a collision-free key from rendered result ids that reflects order and membership', () => {
    const k1 = visibleResultIdsKey(SAMPLE_EMPLOYEES);
    const kSame = visibleResultIdsKey([...SAMPLE_EMPLOYEES]);
    const kReordered = visibleResultIdsKey([SAMPLE_EMPLOYEES[1], SAMPLE_EMPLOYEES[0], SAMPLE_EMPLOYEES[2]]);
    const kRemoved = visibleResultIdsKey(SAMPLE_EMPLOYEES.slice(0, 2));

    expect(k1).toBe(kSame);
    expect(k1).not.toBe(kReordered);
    expect(k1).not.toBe(kRemoved);
    expect(
      visibleResultIdsKey([
        { id: 'ab', name: 'A', email: null, team: null },
        { id: 'c', name: 'B', email: null, team: null },
      ])
    ).not.toBe(
      visibleResultIdsKey([
        { id: 'a', name: 'A', email: null, team: null },
        { id: 'bc', name: 'B', email: null, team: null },
      ])
    );
  });

  it('triggers scroll reconciliation on open/re-enable, query change, and row change, but not on hover', () => {
    const allIds = visibleResultIdsKey(SAMPLE_EMPLOYEES);
    const filteredIds = visibleResultIdsKey(SAMPLE_EMPLOYEES.slice(0, 1));

    // Closed or disabled -> null (no scroll reconciliation)
    expect(
      scrollReconciliationKey({ isOpen: false, disabled: false, query: '', resultIdsKey: allIds })
    ).toBeNull();
    expect(
      scrollReconciliationKey({ isOpen: true, disabled: true, query: '', resultIdsKey: allIds })
    ).toBeNull();

    // Opening or re-enabling while open transitions from null to a non-null key
    const openKey = scrollReconciliationKey({
      isOpen: true,
      disabled: false,
      query: '',
      resultIdsKey: allIds,
    });
    expect(openKey).not.toBeNull();

    // Query change produces a new key even when visible ids stay identical
    const queryChangedSameIds = scrollReconciliationKey({
      isOpen: true,
      disabled: false,
      query: '@example.com',
      resultIdsKey: allIds,
    });
    expect(queryChangedSameIds).not.toBe(openKey);

    // Visible rows changing while open produces a new key
    const rowsChanged = scrollReconciliationKey({
      isOpen: true,
      disabled: false,
      query: '',
      resultIdsKey: filteredIds,
    });
    expect(rowsChanged).not.toBe(openKey);

    // Mouse hover only changes activeIndex, which is not an input — key stays identical
    const afterHover = scrollReconciliationKey({
      isOpen: true,
      disabled: false,
      query: '',
      resultIdsKey: allIds,
    });
    expect(afterHover).toBe(openKey);
  });

  it('scrolls the active [aria-selected="true"] option into view with block: nearest', () => {
    const scrollIntoView = vi.fn();
    const querySelector = vi.fn(() => ({ scrollIntoView }) as unknown as HTMLElement);

    expect(scrollActiveOptionIntoView({ querySelector })).toBe(true);
    expect(querySelector).toHaveBeenCalledWith('[aria-selected="true"]');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    // Missing listbox, missing active row, or environment without scrollIntoView does not throw
    expect(scrollActiveOptionIntoView(null)).toBe(false);
    expect(scrollActiveOptionIntoView({ querySelector: () => null })).toBe(false);
    expect(
      scrollActiveOptionIntoView({
        querySelector: () => ({}) as unknown as HTMLElement,
      })
    ).toBe(true);
  });
});

describe('EmployeePicker rendering', () => {
  it('renders selected employee name and clear button when enabled, and hides clear when disabled', () => {
    const selectedHtml = renderToStaticMarkup(
      <EmployeePicker
        id="hod-picker"
        employees={SAMPLE_EMPLOYEES}
        value="emp-2"
        onValueChange={() => {}}
      />
    );
    expect(selectedHtml).toContain('Dev Malhotra');
    expect(selectedHtml).toContain('Clear selection');

    const disabledHtml = renderToStaticMarkup(
      <EmployeePicker
        id="hod-picker"
        employees={SAMPLE_EMPLOYEES}
        value="emp-2"
        disabled
        onValueChange={() => {}}
      />
    );
    expect(disabledHtml).toContain('Dev Malhotra');
    expect(disabledHtml).not.toContain('Clear selection');

    const unknownHtml = renderToStaticMarkup(
      <EmployeePicker
        employees={SAMPLE_EMPLOYEES}
        value="emp-missing"
        onValueChange={() => {}}
      />
    );
    expect(unknownHtml).toContain('Person not in active list');
  });
});
