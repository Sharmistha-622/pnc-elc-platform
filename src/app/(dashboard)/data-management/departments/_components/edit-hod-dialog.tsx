'use client';

import React, { useEffect, useId, useState } from 'react';
import { Loader2, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { EmployeePicker, type PickableEmployee } from '@/components/shared/employee-picker';
import { Department } from '@/lib/departments/types';
import { tone } from '@/lib/ui/tone';

export interface HodPreviewPerson {
  id: string;
  name: string;
}

export interface HodPreviewKeepingPerson extends HodPreviewPerson {
  reason: 'explicit' | 'manages_the_head';
}

export interface HodPreviewData {
  moving: HodPreviewPerson[];
  keeping: HodPreviewKeepingPerson[];
  headHasNoManager: boolean;
  /** Who people report to once saved: the chosen head, or an inherited one. */
  newHead: { id: string; name: string | null } | null;
  /** No head is chosen, so `newHead` is inherited from a team above, or null. */
  clearing: boolean;
}

export type HodPreviewState =
  | { status: 'loading' }
  | { status: 'ready'; data: HodPreviewData }
  | { status: 'error'; message: string };

export const REPORTING_LINE_NOTE =
  "Managers decide who can open a person's confirmation, appraisal and peer feedback.";

export function buildHodPreviewUrl(departmentId: string, headId: string | null): string {
  const params = new URLSearchParams({ departmentId });
  if (headId) params.set('headId', headId);
  return `/api/departments/hod-preview?${params.toString()}`;
}

export async function fetchHodPreview(
  departmentId: string,
  headId: string | null,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; data: HodPreviewData } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(buildHodPreviewUrl(departmentId, headId), { signal });
    const json = await res.json();
    if (res.ok && json?.success && json.data) {
      return { ok: true, data: json.data as HodPreviewData };
    }
    return {
      ok: false,
      error: json?.error || 'Could not preview reporting line changes.',
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    return { ok: false, error: 'Could not preview reporting line changes.' };
  }
}

export async function saveHodAssignment(
  departmentId: string,
  headId: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl('/api/departments', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: departmentId,
        head_of_department_id: headId,
      }),
    });
    const json = await res.json();
    if (res.ok && json?.success) {
      return { ok: true };
    }
    return { ok: false, error: json?.error || 'Failed to update HOD' };
  } catch {
    return { ok: false, error: 'Error updating HOD' };
  }
}

export function canSubmitHodDialog(preview: HodPreviewState, submitting: boolean): boolean {
  return !submitting && preview.status === 'ready';
}

const COLLAPSED_COUNT = 5;

export function visiblePeople<T>(people: T[], expanded: boolean): T[] {
  return expanded ? people : people.slice(0, COLLAPSED_COUNT);
}

/** A list of names, cut short until asked for in full. */
function PersonList({
  people,
  listName,
  className,
}: {
  people: { id: string; name: string; note?: string }[];
  /** Completes "Show all 12 ...", so the two buttons read differently aloud. */
  listName: string;
  className: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  return (
    <div className="space-y-1">
      <ul id={listId} className={`list-disc pl-4 space-y-0.5 ${className}`}>
        {visiblePeople(people, expanded).map((person) => (
          <li key={person.id}>
            <span>{person.name}</span>
            {person.note ? <span className="italic"> ({person.note})</span> : null}
          </li>
        ))}
      </ul>
      {people.length > COLLAPSED_COUNT ? (
        <button
          type="button"
          className="rounded-sm font-semibold text-foreground underline underline-offset-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Show fewer' : `Show all ${people.length}`}
          <span className="sr-only"> {listName}</span>
        </button>
      ) : null}
    </div>
  );
}

/** The new head's name, or how to refer to them if it could not be read. */
function headLabel(newHead: HodPreviewData['newHead']): string | null {
  return newHead ? newHead.name ?? 'the head of a team above' : null;
}

/** What naming a head opens to them: shown in the panel and read out. */
function accessSentence(head: string): string {
  return `${head} will be able to open their confirmations, appraisals and peer feedback.`;
}

/** The few sentences a screen reader hears when the preview changes. */
export function previewAnnouncement(preview: HodPreviewState): string {
  if (preview.status === 'loading') return 'Checking whose reporting line will change...';
  if (preview.status === 'error') return preview.message;

  const { moving, keeping, newHead } = preview.data;
  const head = headLabel(newHead);
  const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);

  let summary = 'This preview lists no reporting lines to change.';
  if (moving.length > 0) {
    summary = head
      ? `${people(moving.length)} will report to ${head}. ${accessSentence(head)}`
      : `${people(moving.length)} will have no manager.`;
  }
  if (keeping.length > 0) {
    summary += ` ${people(keeping.length)} will keep their current manager.`;
  }
  return summary;
}

function PreviewDetails({ data }: { data: HodPreviewData }) {
  const { moving, keeping, headHasNoManager, newHead, clearing } = data;
  const head = headLabel(newHead);

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3 text-xs">
      {clearing ? (
        <p className="text-foreground">
          {head
            ? `No head is chosen, so this team takes the head of a team above it: ${head}.`
            : 'No head is chosen, and no team above this one has a head.'}
        </p>
      ) : null}

      {moving.length === 0 ? (
        <p className="text-muted-foreground">This preview lists no reporting lines to change.</p>
      ) : (
        <div className="space-y-1">
          <p className="font-semibold text-foreground">
            {head
              ? `Will report to ${head} (${moving.length}):`
              : `Will have no manager (${moving.length}):`}
          </p>
          <PersonList people={moving} listName="who will move" className="text-foreground" />
          {head ? (
            <p className="text-foreground">
              {accessSentence(head)}
            </p>
          ) : null}
        </div>
      )}

      {keeping.length > 0 ? (
        <div className="space-y-1 pt-1 border-t border-border/60">
          <p className="font-semibold text-muted-foreground">
            Keeps their current manager ({keeping.length}):
          </p>
          <PersonList
            people={keeping.map((person) => ({
              id: person.id,
              name: person.name,
              note:
                person.reason === 'explicit'
                  ? 'manager set directly'
                  : clearing
                    ? `manages ${head}`
                    : 'manages the new head',
            }))}
            listName="who keep their manager"
            className="text-muted-foreground"
          />
        </div>
      ) : null}

      <p className="text-muted-foreground">
        {head
          ? `Once this is saved, people who join this team, or a sub-team with no head of its own, will report to ${head}, unless their manager is set directly or they manage ${head}.`
          : 'Once this is saved, people who join this team, or a sub-team with no head of its own, will have no manager unless one is set directly.'}
      </p>

      {headHasNoManager && head ? (
        <p className={`rounded-md border px-2.5 py-1.5 text-[11px] ${tone('warning', 'soft')}`}>
          {head} has no manager set on their own profile.
        </p>
      ) : null}

      <p className="text-[11px] text-muted-foreground pt-1 border-t border-border/60">
        {REPORTING_LINE_NOTE}
      </p>
    </div>
  );
}

export function HodPreviewPanel({ preview }: { preview: HodPreviewState }) {
  return (
    <>
      {/* Stays mounted through loading, result and error: a live region is
          only announced reliably when its text changes, not when it appears. */}
      <p role="status" className="sr-only">
        {previewAnnouncement(preview)}
      </p>

      {preview.status === 'loading' ? (
        <div
          className={`rounded-lg border p-3 text-xs flex items-center gap-2 ${tone('neutral', 'soft')}`}
          aria-hidden="true"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
          <span>Checking whose reporting line will change...</span>
        </div>
      ) : preview.status === 'error' ? (
        <div className={`rounded-lg border p-3 text-xs ${tone('danger', 'soft')}`}>
          {preview.message}
        </div>
      ) : (
        <PreviewDetails data={preview.data} />
      )}
    </>
  );
}

interface EditHodDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  department: Department | null;
  employees: PickableEmployee[];
  onSaved: () => void;
}

export function EditHodDialog({
  open,
  onOpenChange,
  department,
  employees,
  onSaved,
}: EditHodDialogProps) {
  const [selectedHodId, setSelectedHodId] = useState<string | null>(null);
  /** The last answer, with the team and head it was asked about. */
  const [answered, setAnswered] = useState<{
    departmentId: string;
    headId: string | null;
    state: HodPreviewState;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Worked out while rendering, not reset by an effect, so that no render
  // shows one person's preview, or enables Save, beside another's name.
  const preview: HodPreviewState =
    answered && answered.departmentId === department?.id && answered.headId === selectedHodId
      ? answered.state
      : { status: 'loading' };

  useEffect(() => {
    if (open && department) {
      setSelectedHodId(department.head_of_department_id ?? null);
    }
  }, [open, department]);

  useEffect(() => {
    if (!open || !department) return;
    const controller = new AbortController();
    const asked = { departmentId: department.id, headId: selectedHodId };

    fetchHodPreview(department.id, selectedHodId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setAnswered({
          ...asked,
          state: result.ok
            ? { status: 'ready', data: result.data }
            : { status: 'error', message: result.error },
        });
      })
      .catch(() => {
        // Aborted when the selection changed or the dialog closed.
      });

    return () => {
      controller.abort();
      setAnswered(null);
    };
  }, [open, department, selectedHodId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!department || !canSubmitHodDialog(preview, submitting)) return;

    setSubmitting(true);
    const result = await saveHodAssignment(department.id, selectedHodId);
    setSubmitting(false);

    if (result.ok) {
      toast.success(`Updated Head of Department for ${department.name}`);
      onOpenChange(false);
      onSaved();
    } else {
      toast.error(result.error);
    }
  };

  return (
    <Dialog
      open={open}
      // Escape, the overlay and the close button wait for a save, as Cancel
      // does: a save that finishes later would close whatever is open by then.
      onOpenChange={(next) => {
        if (!submitting) onOpenChange(next);
      }}
    >
      <DialogContent className="rounded-lg sm:max-w-[460px]">
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <UserCheck className="h-5 w-5 text-indigo-700 dark:text-indigo-300" />
              Assign Head of Department
            </DialogTitle>
            <DialogDescription className="text-xs">
              Set or update the designated leader for <strong>{department?.name}</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto py-4 space-y-3">
            <div className="space-y-2">
              <Label htmlFor="hodPicker" className="text-xs font-semibold">
                Head of Department
              </Label>
              <EmployeePicker
                id="hodPicker"
                employees={employees}
                value={selectedHodId}
                onValueChange={setSelectedHodId}
                disabled={submitting}
                placeholder="Search active employees by name or email..."
              />
              {department &&
              !department.head_of_department_id &&
              department.head_of_department_name ? (
                <p className={`text-[11px] ${tone('warning', 'text')}`}>
                  Currently stored as unlinked text (&ldquo;{department.head_of_department_name}
                  &rdquo;). Pick an active employee above to link, or save empty to clear.
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Clear the selection and save to leave this department unassigned.
                </p>
              )}
            </div>

            <HodPreviewPanel preview={preview} />
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              className="rounded-lg"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              className="rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
              disabled={!canSubmitHodDialog(preview, submitting)}
            >
              {submitting ? 'Saving...' : 'Save Assignment'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
