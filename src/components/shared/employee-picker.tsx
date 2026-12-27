'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronsUpDown, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

// ============================================================================
// Picking a person, by name or email
// ----------------------------------------------------------------------------
// The value is an employee id, never typed text, so a caller cannot be handed
// somebody who does not exist. The whole list is filtered in the browser.
//
// Display only. The caller fetches the list and decides who belongs in it
// (active people, say); who may assign anyone is decided on the server.
// ============================================================================

export interface PickableEmployee {
  id: string;
  name: string;
  email: string | null;
  team: string | null;
}

export interface EmployeePickerProps {
  employees: PickableEmployee[];
  /** An employee id, or null for nobody. */
  value: string | null;
  onValueChange: (id: string | null) => void;
  /** Goes on the trigger button, for a `<label htmlFor>`. */
  id?: string;
  disabled?: boolean;
  placeholder?: string;
  emptyText?: string;
}

export interface ScrollReconciliationState {
  isOpen: boolean;
  disabled: boolean;
  query: string;
  resultIdsKey: string;
}

/** Filters pickable employees by name, email, or team (case-insensitive). */
export const filterEmployees = (
  employees: readonly PickableEmployee[],
  query: string
): PickableEmployee[] => {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...employees];
  return employees.filter(
    (e) =>
      e.name.toLowerCase().includes(needle) ||
      (e.email ?? '').toLowerCase().includes(needle) ||
      (e.team ?? '').toLowerCase().includes(needle)
  );
};

/** Clamps an active index to the current visible result list, or -1 when empty. */
export const clampActiveIndex = (activeIndex: number, resultCount: number): number => {
  if (resultCount <= 0) return -1;
  if (activeIndex < 0) return 0;
  return Math.min(activeIndex, resultCount - 1);
};

/** Stable key representing the ordered list of currently visible option ids. */
export const visibleResultIdsKey = (results: readonly PickableEmployee[]): string =>
  results.map((e) => e.id).join('\0');

/**
 * Reconciliation key for scrolling the active option into view.
 *
 * Changes on open/re-enable transitions, query edits, and visible row changes,
 * and intentionally omits `activeIndex` so mouse hover never scrolls the list.
 */
export const scrollReconciliationKey = ({
  isOpen,
  disabled,
  query,
  resultIdsKey,
}: ScrollReconciliationState): string | null =>
  isOpen && !disabled ? `${query}\u001f${resultIdsKey}` : null;

/** Scrolls the active `[aria-selected="true"]` option inside a listbox into view. */
export const scrollActiveOptionIntoView = (
  listbox: Pick<HTMLElement, 'querySelector'> | null | undefined
): boolean => {
  const activeOption = listbox?.querySelector?.<HTMLElement>('[aria-selected="true"]');
  if (!activeOption) return false;
  activeOption.scrollIntoView?.({ block: 'nearest' });
  return true;
};

/** A searchable single-person picker over a list the caller supplies. */
export const EmployeePicker = ({
  employees,
  value,
  onValueChange,
  id,
  disabled,
  placeholder = 'Select an active employee...',
  emptyText = 'No matching employees found.',
}: EmployeePickerProps) => {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const baseId = useId();
  const valueId = `${baseId}-value`;
  const listId = `${baseId}-list`;
  const optionId = (employeeId: string) => `${baseId}-option-${employeeId}`;

  const selected = employees.find((e) => e.id === value);
  const results = filterEmployees(employees, query);
  const [prevResultCount, setPrevResultCount] = useState(results.length);
  if (results.length !== prevResultCount) {
    setPrevResultCount(results.length);
    const clamped = results.length > 0 ? Math.min(activeIndex, results.length - 1) : 0;
    if (clamped !== activeIndex) {
      setActiveIndex(clamped);
    }
  }

  const clampedIndex = clampActiveIndex(activeIndex, results.length);
  const active: PickableEmployee | undefined = clampedIndex >= 0 ? results[clampedIndex] : undefined;
  const isPopoverOpen = isOpen && !disabled;
  const resultIdsKey = visibleResultIdsKey(results);
  const reconciliationKey = scrollReconciliationKey({
    isOpen,
    disabled: Boolean(disabled),
    query,
    resultIdsKey,
  });

  // Runs when the Radix portal mounts the listbox on open or after re-enabling
  // while open; stable callback identity avoids re-firing on hover renders.
  const attachListRef = useCallback((node: HTMLUListElement | null) => {
    listRef.current = node;
    if (node) {
      scrollActiveOptionIntoView(node);
    }
  }, []);

  // Reconcile scroll position with the active option whenever visible rows,
  // query, or open/disabled visibility changes — never on hover alone.
  useLayoutEffect(() => {
    if (reconciliationKey === null) return;
    scrollActiveOptionIntoView(listRef.current);
  }, [reconciliationKey]);

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  };

  const choose = (employeeId: string) => {
    onValueChange(employeeId);
    setIsOpen(false);
  };

  const clear = () => {
    onValueChange(null);
    triggerRef.current?.focus();
  };

  const moveTo = (index: number) => {
    const next = results[index];
    if (!next) return;
    setActiveIndex(index);
    document.getElementById(optionId(next.id))?.scrollIntoView?.({ block: 'nearest' });
  };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    handleOpenChange(true);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const current = active ? results.indexOf(active) : -1;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveTo(current + 1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveTo(current - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (active) choose(active.id);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      setIsOpen(false);
    }
  };

  return (
    <div className="flex w-full items-center gap-2">
      {/* `modal` so the list can still be scrolled when this sits in a Dialog. */}
      <Popover open={isPopoverOpen} onOpenChange={handleOpenChange} modal>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            aria-describedby={valueId}
            onKeyDown={handleTriggerKeyDown}
            className="min-w-0 flex-1 justify-between rounded-lg font-normal text-sm"
          >
            <span id={valueId} className={cn('truncate', !selected && 'text-muted-foreground')}>
              {selected?.name ?? (value ? 'Person not in active list' : placeholder)}
            </span>
            <ChevronsUpDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label="Choose a person"
          className="w-(--radix-popover-trigger-width) min-w-72 space-y-2 p-2"
        >
          <Input
            role="combobox"
            aria-label="Search by name or email"
            aria-expanded={results.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active ? optionId(active.id) : undefined}
            autoComplete="off"
            autoFocus
            placeholder="Search by name, email, or team..."
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <ul
            ref={attachListRef}
            id={listId}
            role="listbox"
            aria-label="People"
            hidden={results.length === 0}
            className="max-h-60 overflow-y-auto"
          >
            {results.map((employee, index) => {
              const isActive = employee.id === active?.id;
              const secondary = isActive ? 'text-accent-foreground' : 'text-muted-foreground';
              return (
                <li
                  key={employee.id}
                  id={optionId(employee.id)}
                  role="option"
                  aria-selected={isActive}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActiveIndex(index)}
                  onClick={() => choose(employee.id)}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5',
                    isActive && 'bg-accent text-accent-foreground'
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span data-slot="employee-name" className="block truncate text-sm font-medium">
                      {employee.name}
                    </span>
                    {employee.email ? (
                      <span className={cn('block truncate text-xs', secondary)}>
                        {employee.email}
                      </span>
                    ) : null}
                  </span>
                  {employee.team ? (
                    <span className={cn('shrink-0 text-xs', secondary)}>{employee.team}</span>
                  ) : null}
                  {employee.id === value ? (
                    <>
                      <Check aria-hidden="true" className="size-4 shrink-0" />
                      <span className="sr-only">(current choice)</span>
                    </>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p
            role="status"
            className={cn(
              results.length > 0 ? 'sr-only' : 'text-muted-foreground px-2 py-4 text-center text-sm'
            )}
          >
            {results.length === 0 ? emptyText : ''}
          </p>
        </PopoverContent>
      </Popover>
      {value !== null && !disabled ? (
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Clear selection"
          className="rounded-lg shrink-0"
          onClick={clear}
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </Button>
      ) : null}
    </div>
  );
};
