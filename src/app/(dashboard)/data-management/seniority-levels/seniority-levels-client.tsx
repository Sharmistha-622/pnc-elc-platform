'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowLeft, Archive, Layers, Loader2, Pencil, Plus, RotateCcw, Search } from 'lucide-react';

import { DataTablePagination } from '@/components/shared/data-table-pagination';
import { PageBanner } from '@/components/shared/page-banner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { SeniorityLevel } from '@/lib/seniority-levels/types';

// ============================================================================
// Data Management → Seniority levels
// ----------------------------------------------------------------------------
// The ordered list of how senior a role is, which P&C maintains. Every write
// goes through `/api/seniority-levels`, which checks `seniorityLevels` before
// it writes; `canEdit` only decides what is drawn.
//
// NOT a pay band. The wording on this screen says so, because the first
// question anyone asks of a list with ranks in it is what it pays.
// ============================================================================

interface SeniorityLevelsClientProps {
  initialLevels: SeniorityLevel[];
  canEdit: boolean;
}

interface Draft {
  id: string | null;
  name: string;
  rank: string;
  description: string;
}

const EMPTY_DRAFT: Draft = { id: null, name: '', rank: '', description: '' };

export function SeniorityLevelsClient({ initialLevels, canEdit }: SeniorityLevelsClientProps) {
  const [levels, setLevels] = useState<SeniorityLevel[]>(initialLevels);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [isOpen, setOpen] = useState(false);
  const [isSaving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('all');
  const [pageIndex, setPageIndex] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const ordered = useMemo(() => [...levels].sort((a, b) => a.rank - b.rank), [levels]);
  const activeCount = ordered.filter((l) => !l.is_archived).length;

  // Rank is the sort key throughout, so filtering and paging never reorder the
  // list: page two carries on down the ranks rather than starting again.
  const filtered = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return ordered.filter((level) => {
      if (statusFilter === 'active' && level.is_archived) return false;
      if (statusFilter === 'archived' && !level.is_archived) return false;
      if (!needle) return true;
      return (
        level.name.toLowerCase().includes(needle) ||
        (level.description ?? '').toLowerCase().includes(needle)
      );
    });
  }, [ordered, searchQuery, statusFilter]);

  const paged = useMemo(() => {
    const start = (pageIndex - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, pageIndex, pageSize]);

  const reload = async () => {
    const res = await fetch('/api/seniority-levels');
    const body = await res.json().catch(() => ({ success: false }));
    if (body.success) setLevels(body.data as SeniorityLevel[]);
  };

  const nextRank = () => String(ordered.reduce((highest, l) => Math.max(highest, l.rank), 0) + 1);

  const openNew = () => {
    setDraft({ ...EMPTY_DRAFT, rank: nextRank() });
    setOpen(true);
  };

  const openEdit = (level: SeniorityLevel) => {
    setDraft({
      id: level.id,
      name: level.name,
      rank: String(level.rank),
      description: level.description ?? '',
    });
    setOpen(true);
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = draft.name.trim();
    const rank = Number(draft.rank);
    if (!name) {
      toast.error('A level needs a name.');
      return;
    }
    if (!Number.isInteger(rank) || rank < 1) {
      toast.error('A position is a whole number, 1 being the most senior.');
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/seniority-levels', {
        method: draft.id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(draft.id ? { id: draft.id } : {}),
          name,
          rank,
          description: draft.description.trim() || null,
        }),
      });
      const body = await res.json().catch(() => ({ success: false }));
      if (!res.ok || !body.success) {
        toast.error(body.error || 'The level could not be saved.');
        return;
      }
      toast.success(draft.id ? `${name} updated.` : `${name} added.`);
      setOpen(false);
      setDraft(EMPTY_DRAFT);
      await reload();
    } catch {
      toast.error('The level could not be saved. Try again in a moment.');
    } finally {
      setSaving(false);
    }
  };

  const toggleArchive = async (level: SeniorityLevel) => {
    setBusyId(level.id);
    try {
      const res = await fetch('/api/seniority-levels', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: level.id, action: 'toggle_archive', is_archived: !level.is_archived }),
      });
      const body = await res.json().catch(() => ({ success: false }));
      if (!res.ok || !body.success) {
        toast.error(body.error || 'That did not work.');
        return;
      }
      toast.success(level.is_archived ? `${level.name} restored.` : `${level.name} archived.`);
      await reload();
    } catch {
      toast.error('That did not work. Try again in a moment.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 md:p-6 lg:p-8 max-w-7xl mx-auto w-full pb-20 animate-in fade-in duration-300">
      <PageBanner
        title="Seniority Levels"
        description="How senior a role is in the organisation, most senior first. Used for decision rights and for reading the org chart — not a pay band."
        icon={<Layers className="h-8 w-8 text-sky-700 dark:text-sky-300" />}
        actions={
          <div className="flex items-center gap-2">
            <Link href="/data-management">
              <Button variant="outline" size="sm" className="rounded-lg gap-1.5 h-9">
                <ArrowLeft className="h-4 w-4" />
                Data Hub
              </Button>
            </Link>
            {canEdit ? (
              <Button size="sm" className="rounded-lg gap-1.5 h-9" onClick={openNew}>
                <Plus className="h-4 w-4" />
                Add Level
              </Button>
            ) : null}
          </div>
        }
      />

      {!canEdit ? (
        <p role="status" className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-slate-600 dark:text-slate-400">
          You can read the levels here. Super Admin and PnC Admin maintain them.
        </p>
      ) : null}

      {/* Search and Action Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 bg-card/60 backdrop-blur-md p-2.5 rounded-lg border border-border shadow-xs">
        <div className="flex flex-1 flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search by level or what it means..."
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPageIndex(1);
              }}
              className="pl-8 h-8 text-xs rounded-lg"
            />
          </div>

          <Select
            value={statusFilter}
            onValueChange={(val: 'all' | 'active' | 'archived') => {
              setStatusFilter(val);
              setPageIndex(1);
            }}
          >
            <SelectTrigger className="w-full sm:w-[130px] h-8 text-xs rounded-lg bg-card">
              <SelectValue placeholder="All Statuses" />
            </SelectTrigger>
            <SelectContent className="rounded-lg text-xs">
              <SelectItem value="all" className="rounded-lg">All Statuses</SelectItem>
              <SelectItem value="active" className="rounded-lg">Active Only</SelectItem>
              <SelectItem value="archived" className="rounded-lg">Archived Only</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card/60 backdrop-blur-md shadow-xs overflow-hidden">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead className="w-[90px] py-2.5 px-3 text-xs font-semibold">Position</TableHead>
              <TableHead className="w-[220px] py-2.5 px-3 text-xs font-semibold">Level</TableHead>
              <TableHead className="hidden py-2.5 px-3 text-xs font-semibold md:table-cell">What it means</TableHead>
              <TableHead className="w-[110px] py-2.5 px-3 text-center text-xs font-semibold">Status</TableHead>
              {canEdit ? (
                <TableHead className="w-[110px] py-2.5 px-3 text-right text-xs font-semibold">Actions</TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={canEdit ? 5 : 4} className="h-40 text-center text-xs text-muted-foreground">
                  {ordered.length === 0
                    ? `No levels yet. ${canEdit ? 'Add the most senior one first.' : 'P&C have not added any yet.'}`
                    : 'No level matches that search.'}
                </TableCell>
              </TableRow>
            ) : (
              paged.map((level) => (
                <TableRow key={level.id} className="transition-colors hover:bg-muted/40">
                  <TableCell className="px-3 py-2 text-sm font-semibold tabular-nums">{level.rank}</TableCell>
                  <TableCell className="px-3 py-2 text-sm font-medium">{level.name}</TableCell>
                  <TableCell className="hidden px-3 py-2 text-xs text-muted-foreground md:table-cell">
                    {level.description || '—'}
                  </TableCell>
                  <TableCell className="px-3 py-2 text-center">
                    <Badge variant={level.is_archived ? 'outline' : 'secondary'} className="rounded-lg text-[11px]">
                      {level.is_archived ? 'Archived' : 'Active'}
                    </Badge>
                  </TableCell>
                  {canEdit ? (
                    <TableCell className="px-3 py-2 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        onClick={() => openEdit(level)}
                        aria-label={`Edit ${level.name}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        disabled={busyId === level.id}
                        onClick={() => toggleArchive(level)}
                        aria-label={level.is_archived ? `Restore ${level.name}` : `Archive ${level.name}`}
                      >
                        {busyId === level.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : level.is_archived ? (
                          <RotateCcw className="h-4 w-4" />
                        ) : (
                          <Archive className="h-4 w-4" />
                        )}
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>

        <DataTablePagination
          pageIndex={pageIndex}
          pageSize={pageSize}
          totalItems={filtered.length}
          pageSizeOptions={[10, 25, 50, 100]}
          onPageChange={setPageIndex}
          onPageSizeChange={setPageSize}
          itemLabel="levels"
        />
      </div>

      <p className="text-xs text-muted-foreground">
        {activeCount} active {activeCount === 1 ? 'level' : 'levels'}. Archiving a level leaves everyone who holds
        it where they are; it only stops it being offered for someone new.
      </p>

      <Dialog open={isOpen} onOpenChange={(next) => (isSaving ? null : setOpen(next))}>
        <DialogContent className="sm:max-w-[460px]">
          <form onSubmit={save}>
            <DialogHeader>
              <DialogTitle>{draft.id ? 'Edit level' : 'New level'}</DialogTitle>
              <DialogDescription>
                An org seniority level, for decision rights and for reading the org chart. Not a pay band.
              </DialogDescription>
            </DialogHeader>

            <div className="my-4 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="level-name">Name</Label>
                <Input
                  id="level-name"
                  value={draft.name}
                  onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
                  placeholder="e.g. Lead"
                  maxLength={120}
                  autoFocus
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="level-rank">Position</Label>
                <Input
                  id="level-rank"
                  type="number"
                  min={1}
                  step={1}
                  value={draft.rank}
                  onChange={(event) => setDraft((d) => ({ ...d, rank: event.target.value }))}
                  required
                />
                <p className="text-xs text-muted-foreground">
                  1 is the most senior. Two levels cannot share a position.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="level-description">What it means (optional)</Label>
                <Input
                  id="level-description"
                  value={draft.description}
                  onChange={(event) => setDraft((d) => ({ ...d, description: event.target.value }))}
                  placeholder="e.g. Leads a team"
                  maxLength={300}
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={isSaving}>
                Cancel
              </Button>
              <Button type="submit" disabled={isSaving || !draft.name.trim()}>
                {isSaving ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
                {draft.id ? 'Save level' : 'Add level'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
