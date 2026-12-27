'use client';

import React, { useEffect, useState } from 'react';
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

function keepingReasonLabel(reason: HodPreviewKeepingPerson['reason']): string {
  return reason === 'manages_the_head' ? 'manages the new head' : 'manager set directly';
}

interface HodPreviewPanelProps {
  preview: HodPreviewState;
  chosenHeadName: string | null;
}

export function HodPreviewPanel({ preview, chosenHeadName }: HodPreviewPanelProps) {
  if (preview.status === 'loading') {
    return (
      <div
        className={`rounded-lg border p-3 text-xs flex items-center gap-2 ${tone('neutral', 'soft')}`}
        aria-live="polite"
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
        <span>Checking whose reporting line will change...</span>
      </div>
    );
  }

  if (preview.status === 'error') {
    return (
      <div
        className={`rounded-lg border p-3 text-xs ${tone('danger', 'soft')}`}
        role="alert"
      >
        {preview.message}
      </div>
    );
  }

  const { moving, keeping, headHasNoManager } = preview.data;

  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-muted/30 p-3 text-xs">
      {moving.length === 0 ? (
        <p className="text-muted-foreground">
          Nobody moves — no reporting lines will change.
        </p>
      ) : (
        <div className="space-y-1">
          <p className="font-semibold text-foreground">
            {chosenHeadName
              ? `Will report to ${chosenHeadName} (${moving.length}):`
              : `Reporting line will update (${moving.length}):`}
          </p>
          <ul className="list-disc pl-4 space-y-0.5 text-foreground max-h-32 overflow-y-auto">
            {moving.map((person) => (
              <li key={person.id}>{person.name}</li>
            ))}
          </ul>
        </div>
      )}

      {keeping.length > 0 ? (
        <div className="space-y-1 pt-1 border-t border-border/60">
          <p className="font-semibold text-muted-foreground">
            Keeps their current manager ({keeping.length}):
          </p>
          <ul className="list-disc pl-4 space-y-0.5 text-muted-foreground max-h-32 overflow-y-auto">
            {keeping.map((person) => (
              <li key={person.id}>
                <span>{person.name}</span>{' '}
                <span className="italic">({keepingReasonLabel(person.reason)})</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {headHasNoManager && chosenHeadName ? (
        <p className={`rounded-md border px-2.5 py-1.5 text-[11px] ${tone('warning', 'soft')}`}>
          {chosenHeadName} has no manager set on their own profile.
        </p>
      ) : null}

      <p className="text-[11px] text-muted-foreground pt-1 border-t border-border/60">
        {REPORTING_LINE_NOTE}
      </p>
    </div>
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
  const [preview, setPreview] = useState<HodPreviewState>({ status: 'loading' });
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open && department) {
      setSelectedHodId(department.head_of_department_id ?? null);
    }
  }, [open, department]);

  useEffect(() => {
    if (!open || !department) return;
    const controller = new AbortController();
    setPreview({ status: 'loading' });

    fetchHodPreview(department.id, selectedHodId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) {
          setPreview({ status: 'ready', data: result.data });
        } else {
          setPreview({ status: 'error', message: result.error });
        }
      })
      .catch(() => {
        // Aborted when the selection changed or the dialog closed.
      });

    return () => controller.abort();
  }, [open, department, selectedHodId]);

  const chosenHeadName = selectedHodId
    ? employees.find((e) => e.id === selectedHodId)?.name ?? null
    : null;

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-lg sm:max-w-[460px]">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <UserCheck className="h-5 w-5 text-indigo-700 dark:text-indigo-300" />
              Assign Head of Department
            </DialogTitle>
            <DialogDescription className="text-xs">
              Set or update the designated leader for <strong>{department?.name}</strong>.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-3">
            <div className="space-y-2">
              <Label htmlFor="hodPicker" className="text-xs font-semibold">
                Head of Department
              </Label>
              <EmployeePicker
                id="hodPicker"
                employees={employees}
                value={selectedHodId}
                onValueChange={setSelectedHodId}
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

            <HodPreviewPanel preview={preview} chosenHeadName={chosenHeadName} />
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
