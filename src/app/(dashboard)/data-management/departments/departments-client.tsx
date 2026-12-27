'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  Building2,
  Plus,
  Search,
  Users,
  Archive,
  RotateCcw,
  UserCheck,
  MoreVertical,
  Shield,
  Layers,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  ChevronRight,
  ChevronDown,
  CornerDownRight,
} from 'lucide-react';
import { PageBanner } from '@/components/shared/page-banner';
import { DataTablePagination } from '@/components/shared/data-table-pagination';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { toast } from 'sonner';
import { Department } from '@/lib/departments/types';
import { totalDepartmentHeadcount } from '@/lib/departments/headcount';
import { MAX_TEAM_DEPTH, teamSelectOptions, type TeamRecord } from '@/lib/org/teamTree';
import { NO_TEAM_VALUE, TeamTreeSelect } from '@/components/shared/team-tree-select';
import { EmployeePicker, type PickableEmployee } from '@/components/shared/employee-picker';

interface DepartmentsClientProps {
  /** `teamStructure`: may nest one team inside another and assign HODs. Drawing only — every write is checked again on the server. */
  canEditTeamStructure: boolean;
  /** Active staff eligible to be selected as Head of Department. */
  employees: PickableEmployee[];
}

export function DepartmentsClient({ canEditTeamStructure, employees }: DepartmentsClientProps) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('all');

  // Pagination state
  const [pageIndex, setPageIndex] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Dialog states
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditHodOpen, setIsEditHodOpen] = useState(false);
  const [selectedDept, setSelectedDept] = useState<Department | null>(null);

  // Form states
  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptDesc, setNewDeptDesc] = useState('');
  const [newDeptHodId, setNewDeptHodId] = useState<string | null>(null);

  const [selectedHodId, setSelectedHodId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  /** Teams the viewer has folded shut. Ids, so a reload keeps the shape. */
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  /** The team a new one is being added under, or null for a top-level team. */
  const [newDeptParentId, setNewDeptParentId] = useState<string>(NO_TEAM_VALUE);

  const fetchDepartments = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/departments?includeArchived=true');
      const json = await res.json();
      if (json.success && json.data) {
        setDepartments(json.data);
      }
    } catch (err) {
      toast.error('Failed to load departments');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDepartments();
  }, []);

  // ==========================================================================
  // The tree
  // --------------------------------------------------------------------------
  // `departments.parent_id` has nested teams since the team-tree migration,
  // but this screen only ever drew a flat list. The rows below are the same
  // departments in depth-first order — a department, then its teams, then
  // their sub-teams — so one list covers all four levels the database allows
  // without inventing a separate "Teams" concept.
  //
  // Searching keeps a team whose own text does not match but one of whose
  // descendants does, so a sub-team is never shown orphaned from the team it
  // sits in. Folding is suspended while a search is running, for the same
  // reason: a hit must not be hidden inside a collapsed parent.
  // ==========================================================================
  const byId = useMemo(() => new Map(departments.map((d) => [d.id, d])), [departments]);

  /** Every department, depth-first, each with its depth and full path. */
  const orderedTeams = useMemo(() => {
    const records: TeamRecord[] = departments.map((d) => ({
      id: d.id,
      name: d.name,
      parentId: d.parent_id ?? null,
    }));
    return teamSelectOptions(records);
  }, [departments]);

  const childCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const dept of departments) {
      if (!dept.parent_id) continue;
      counts.set(dept.parent_id, (counts.get(dept.parent_id) ?? 0) + 1);
    }
    return counts;
  }, [departments]);

  const isSearching = searchQuery.trim().length > 0 || statusFilter !== 'all';

  /** Does this department, on its own, pass the search box and status filter? */
  const matchesFilters = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    return (dept: Department) => {
      if (statusFilter === 'active' && dept.is_archived) return false;
      if (statusFilter === 'archived' && !dept.is_archived) return false;
      if (!needle) return true;
      return (
        dept.name.toLowerCase().includes(needle) ||
        Boolean(dept.description?.toLowerCase().includes(needle)) ||
        Boolean(dept.head_of_department_name?.toLowerCase().includes(needle))
      );
    };
  }, [searchQuery, statusFilter]);

  /** Ids kept by the filters, plus every ancestor of a kept id. */
  const keptIds = useMemo(() => {
    const kept = new Set<string>();
    for (const dept of departments) {
      if (!matchesFilters(dept)) continue;
      let cursor: Department | undefined = dept;
      while (cursor && !kept.has(cursor.id)) {
        kept.add(cursor.id);
        cursor = cursor.parent_id ? byId.get(cursor.parent_id) : undefined;
      }
    }
    return kept;
  }, [departments, matchesFilters, byId]);

  /** The rows actually drawn: kept, and with no folded ancestor. */
  const visibleRows = useMemo(() => {
    return orderedTeams
      .filter((option) => keptIds.has(option.id))
      .filter((option) => {
        if (isSearching) return true;
        let parentId = byId.get(option.id)?.parent_id ?? null;
        while (parentId) {
          if (collapsedIds.has(parentId)) return false;
          parentId = byId.get(parentId)?.parent_id ?? null;
        }
        return true;
      })
      .map((option) => ({
        option,
        dept: byId.get(option.id)!,
        children: childCount.get(option.id) ?? 0,
      }))
      .filter((row) => Boolean(row.dept));
  }, [orderedTeams, keptIds, isSearching, collapsedIds, byId, childCount]);

  const paginatedRows = useMemo(() => {
    const start = (pageIndex - 1) * pageSize;
    return visibleRows.slice(start, start + pageSize);
  }, [visibleRows, pageIndex, pageSize]);

  const toggleCollapsed = (id: string) =>
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });


  // Stats calculation
  const totalCount = departments.length;
  const activeCount = departments.filter((d) => !d.is_archived).length;
  const archivedCount = departments.filter((d) => d.is_archived).length;
  const totalHeadcount = useMemo(() => totalDepartmentHeadcount(departments), [departments]);
  const employeeNameById = useMemo(
    () => new Map(employees.map((e) => [e.id, e.name])),
    [employees]
  );

  /** Opens the create dialog with the parent pre-chosen, from a row's + button. */
  const openAddUnder = (parent: Department) => {
    setNewDeptName('');
    setNewDeptDesc('');
    setNewDeptHodId(null);
    setNewDeptParentId(parent.id);
    setIsAddOpen(true);
  };

  /** Opens the create dialog for a new top-level department. */
  const openAddTopLevel = () => {
    setNewDeptName('');
    setNewDeptDesc('');
    setNewDeptHodId(null);
    setNewDeptParentId(NO_TEAM_VALUE);
    setIsAddOpen(true);
  };

  const handleCreateDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDeptName.trim()) {
      toast.error('Department name is required');
      return;
    }

    try {
      setSubmitting(true);
      const res = await fetch('/api/departments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newDeptName.trim(),
          description: newDeptDesc.trim() || undefined,
          // Only sent when a person or parent was chosen. Both fields are
          // `teamStructure`, so the server refuses them from any other role.
          ...(canEditTeamStructure && newDeptHodId
            ? { head_of_department_id: newDeptHodId }
            : {}),
          ...(canEditTeamStructure && newDeptParentId !== NO_TEAM_VALUE
            ? { parent_id: newDeptParentId }
            : {}),
        }),
      });
      const json = await res.json();
      if (json.success) {
        const parentName =
          newDeptParentId !== NO_TEAM_VALUE ? byId.get(newDeptParentId)?.name : null;
        toast.success(
          parentName
            ? `"${newDeptName.trim()}" created inside ${parentName}`
            : `Department "${newDeptName.trim()}" created successfully`,
        );
        setIsAddOpen(false);
        setNewDeptName('');
        setNewDeptDesc('');
        setNewDeptHodId(null);
        setNewDeptParentId(NO_TEAM_VALUE);
        fetchDepartments();
      } else {
        toast.error(json.error || 'Failed to create department');
      }
    } catch (err) {
      toast.error('Error creating department');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleArchive = async (dept: Department) => {
    try {
      const res = await fetch('/api/departments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: dept.id,
          action: 'toggle_archive',
          is_archived: !dept.is_archived,
        }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(
          dept.is_archived
            ? `Department "${dept.name}" restored to Active`
            : `Department "${dept.name}" archived`
        );
        fetchDepartments();
      } else {
        toast.error(json.error || 'Action failed');
      }
    } catch (err) {
      toast.error('Error modifying department');
    }
  };

  const handleSaveHod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDept) return;

    try {
      setSubmitting(true);
      const res = await fetch('/api/departments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: selectedDept.id,
          head_of_department_id: selectedHodId,
        }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(`Updated Head of Department for ${selectedDept.name}`);
        setIsEditHodOpen(false);
        setSelectedDept(null);
        setSelectedHodId(null);
        fetchDepartments();
      } else {
        toast.error(json.error || 'Failed to update HOD');
      }
    } catch (err) {
      toast.error('Error updating HOD');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-6 p-4 md:p-6 lg:p-8 max-w-7xl mx-auto w-full pb-20 animate-in fade-in duration-300">
      {/* Banner */}
      <PageBanner
        title="Departments Management"
        description="Configure organizational departments, assign department heads, monitor headcount distribution, and archive inactive divisions."
        icon={<Building2 className="h-8 w-8 text-indigo-700 dark:text-indigo-300" />}
        actions={
          <div className="flex items-center gap-2">
            <Link href="/data-management">
              <Button variant="outline" size="sm" className="rounded-lg gap-1.5 h-9">
                <ArrowLeft className="h-4 w-4" />
                Data Hub
              </Button>
            </Link>
            <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
              <DialogTrigger asChild>
                <Button
                  size="sm"
                  className="rounded-lg gap-1.5 h-9 shadow-sm bg-indigo-600 hover:bg-indigo-700 text-white"
                  onClick={openAddTopLevel}
                >
                  <Plus className="h-4 w-4" />
                  Add Department
                </Button>
              </DialogTrigger>
              <DialogContent className="rounded-lg sm:max-w-[480px]">
                <form onSubmit={handleCreateDepartment}>
                  <DialogHeader>
                    <DialogTitle className="flex items-center gap-2 text-base font-bold">
                      <Building2 className="h-5 w-5 text-indigo-700 dark:text-indigo-300" />
                      Create New Department
                    </DialogTitle>
                    <DialogDescription className="text-xs">
                      Define a new organizational team or operational department.
                    </DialogDescription>
                  </DialogHeader>
                  <div className="grid gap-4 py-4">
                    {canEditTeamStructure ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="parent" className="text-xs font-semibold">
                          Sits inside{' '}
                          <span className="font-normal text-muted-foreground">
                            (leave as None for a top-level department)
                          </span>
                        </Label>
                        <TeamTreeSelect
                          id="parent"
                          departments={departments.filter((d) => !d.is_archived)}
                          value={newDeptParentId}
                          onValueChange={setNewDeptParentId}
                          className="rounded-lg text-sm"
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Teams can be nested at most {MAX_TEAM_DEPTH} levels deep.
                        </p>
                      </div>
                    ) : null}
                    <div className="space-y-1.5">
                      <Label htmlFor="name" className="text-xs font-semibold">
                        Department Name <span className="text-rose-700 dark:text-rose-300">*</span>
                      </Label>
                      <Input
                        id="name"
                        placeholder="e.g. AI LAB, Growth, SOSC..."
                        className="rounded-lg text-sm"
                        value={newDeptName}
                        onChange={(e) => setNewDeptName(e.target.value)}
                        required
                        autoFocus
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="desc" className="text-xs font-semibold">
                        Description & Scope
                      </Label>
                      <Textarea
                        id="desc"
                        placeholder="Key responsibilities and organizational role..."
                        className="rounded-lg text-sm min-h-[70px]"
                        value={newDeptDesc}
                        onChange={(e) => setNewDeptDesc(e.target.value)}
                      />
                    </div>
                    {canEditTeamStructure ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="hod" className="text-xs font-semibold">
                          Head of Department (HOD){' '}
                          <span className="text-muted-foreground font-normal">
                            (Optional — pick an active employee)
                          </span>
                        </Label>
                        <EmployeePicker
                          id="hod"
                          employees={employees}
                          value={newDeptHodId}
                          onValueChange={setNewDeptHodId}
                          placeholder="Unassigned — search active employees..."
                        />
                      </div>
                    ) : null}
                  </div>
                  <DialogFooter className="gap-2 sm:gap-0">
                    <Button
                      type="button"
                      variant="outline"
                      className="rounded-lg"
                      onClick={() => setIsAddOpen(false)}
                      disabled={submitting}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" className="rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white" disabled={submitting}>
                      {submitting ? 'Creating...' : 'Create Department'}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        }
      />

      {/* Metric Cards - 4 Column Top Grid (Matching Users Stats Style) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {/* 1. Total Departments */}
        <div className="rounded-lg bg-card border border-border/80 shadow-xs p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Total Departments</span>
            <div className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400">
              <Layers className="h-4 w-4" />
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-2xl font-bold tracking-tight text-foreground">{totalCount}</div>
            <p className="text-xs text-muted-foreground">Organizational functional units</p>
          </div>
        </div>

        {/* 2. Active Divisions */}
        <div className="rounded-lg bg-card border border-border/80 shadow-xs p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Active Divisions</span>
            <div className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-2xl font-bold tracking-tight text-foreground">{activeCount}</div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                Operating
              </span>
              <span>active in role mapping</span>
            </div>
          </div>
        </div>

        {/* 3. Archived */}
        <div className="rounded-lg bg-card border border-border/80 shadow-xs p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Archived</span>
            <div className="p-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-400">
              <Archive className="h-4 w-4" />
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-2xl font-bold tracking-tight text-foreground">{archivedCount}</div>
            <p className="text-xs text-muted-foreground">Decommissioned departments</p>
          </div>
        </div>

        {/* 4. Estimated Staff */}
        <div className="rounded-lg bg-card border border-border/80 shadow-xs p-4 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Estimated Headcount</span>
            <div className="p-1.5 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400">
              <Users className="h-4 w-4" />
            </div>
          </div>
          <div className="space-y-0.5">
            <div className="text-2xl font-bold tracking-tight text-foreground">{totalHeadcount}</div>
            <p className="text-xs text-muted-foreground">Staff across all departments</p>
          </div>
        </div>
      </div>

      {/* Search and Action Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 bg-card/60 backdrop-blur-md p-2.5 rounded-lg border border-border shadow-xs">
        <div className="flex flex-1 flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Search departments, head of department, or description..."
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

      {/* Departments Data Table */}
      <div className="rounded-lg border border-border bg-card/60 backdrop-blur-md shadow-xs overflow-hidden">
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead className="py-2.5 px-3 w-[240px] text-xs font-semibold">Department</TableHead>
              <TableHead className="py-2.5 px-3 w-[200px] text-xs font-semibold">Head of Department (HOD)</TableHead>
              <TableHead className="py-2.5 px-3 hidden md:table-cell text-xs font-semibold">Description</TableHead>
              <TableHead className="py-2.5 px-3 w-[100px] text-xs font-semibold text-center">Headcount</TableHead>
              <TableHead className="py-2.5 px-3 w-[110px] text-xs font-semibold text-center">Status</TableHead>
              <TableHead className="py-2.5 px-3 w-[80px] text-xs font-semibold text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-40 text-center text-xs text-muted-foreground">
                    Loading departments...
                  </TableCell>
                </TableRow>
              ) : paginatedRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="h-40 text-center text-xs text-muted-foreground">
                    No departments found matching your search.
                  </TableCell>
                </TableRow>
              ) : (
                paginatedRows.map(({ option, dept, children }) => {
                  const initials = dept.name
                    .split(' ')
                    .map((n) => n[0])
                    .join('')
                    .toUpperCase()
                    .slice(0, 2);

                  const isNested = option.depth > 1;
                  const isCollapsed = collapsedIds.has(dept.id);
                  const mayAddSubTeam = canEditTeamStructure && option.depth < MAX_TEAM_DEPTH;

                  return (
                    <TableRow key={dept.id} className="hover:bg-muted/40 transition-colors">
                      {/* Department, team or sub-team — indented by its depth */}
                      <TableCell className="font-medium text-xs">
                        <div
                          className="flex items-center gap-1.5"
                          style={{ paddingLeft: `${(option.depth - 1) * 20}px` }}
                        >
                          {children > 0 && !isSearching ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-5 shrink-0 text-muted-foreground"
                              onClick={() => toggleCollapsed(dept.id)}
                              aria-expanded={!isCollapsed}
                              aria-label={
                                isCollapsed
                                  ? `Show the teams inside ${dept.name}`
                                  : `Hide the teams inside ${dept.name}`
                              }
                            >
                              {isCollapsed ? (
                                <ChevronRight className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </Button>
                          ) : (
                            <span className="inline-block size-5 shrink-0" aria-hidden="true" />
                          )}

                          {isNested ? (
                            <CornerDownRight
                              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                          ) : (
                            <Avatar className="h-8 w-8 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-bold text-xs border border-indigo-200 dark:border-indigo-800">
                              <AvatarFallback className="rounded-lg bg-transparent">{initials}</AvatarFallback>
                            </Avatar>
                          )}

                          <span className="ml-1.5 font-semibold text-foreground text-xs" title={option.path}>
                            {dept.name}
                          </span>

                          {children > 0 ? (
                            <Badge variant="outline" className="ml-1 rounded-lg text-[10px] font-normal">
                              {children} {children === 1 ? 'team' : 'teams'}
                            </Badge>
                          ) : null}

                          {mayAddSubTeam ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 [tr:hover_&]:opacity-100"
                              onClick={() => openAddUnder(dept)}
                              title={`Add a team inside ${dept.name}`}
                              aria-label={`Add a team inside ${dept.name}`}
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>

                      {/* Head of Department */}
                      <TableCell className="text-xs">
                        {(() => {
                          const resolvedName =
                            (dept.head_of_department_id
                              ? employeeNameById.get(dept.head_of_department_id)
                              : null) ?? dept.head_of_department_name;
                          if (!resolvedName) {
                            return (
                              <span className="text-[11px] italic text-muted-foreground px-2 py-0.5 rounded-lg bg-muted/60 border border-dashed border-border inline-block">
                                Unassigned
                              </span>
                            );
                          }
                          const isLinked = Boolean(dept.head_of_department_id);
                          return (
                            <div className="flex items-center gap-1.5 text-foreground font-medium">
                              <UserCheck
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  isLinked
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-amber-600 dark:text-amber-400'
                                }`}
                              />
                              <span>{resolvedName}</span>
                              {!isLinked ? (
                                <Badge
                                  variant="outline"
                                  className="rounded-md text-[10px] font-normal text-amber-700 dark:text-amber-400 border-amber-500/30"
                                  title="Saved as free text before employee linking — use Assign / Edit HOD to link an employee record."
                                >
                                  Unlinked
                                </Badge>
                              ) : null}
                            </div>
                          );
                        })()}
                      </TableCell>

                      {/* Description */}
                      <TableCell className="hidden md:table-cell text-xs text-muted-foreground max-w-xs truncate">
                        {dept.description || '—'}
                      </TableCell>

                      {/* Headcount */}
                      <TableCell className="text-xs text-center font-medium">
                        <Badge variant="outline" className="rounded-lg text-[11px] font-semibold">
                          {dept.employee_count}
                        </Badge>
                      </TableCell>

                      {/* Status */}
                      <TableCell className="text-xs text-center">
                        {dept.is_archived ? (
                          <Badge variant="secondary" className="rounded-lg text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                            Archived
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="rounded-lg text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                            Active
                          </Badge>
                        )}
                      </TableCell>

                      {/* Actions */}
                      <TableCell className="text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg">
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="rounded-lg text-xs w-48">
                            <DropdownMenuLabel>Actions</DropdownMenuLabel>
                            {canEditTeamStructure ? (
                              <>
                                <DropdownMenuItem
                                  className="rounded-lg gap-2 cursor-pointer"
                                  onClick={() => {
                                    setSelectedDept(dept);
                                    setSelectedHodId(dept.head_of_department_id ?? null);
                                    setIsEditHodOpen(true);
                                  }}
                                >
                                  <UserCheck className="h-4 w-4 text-indigo-700 dark:text-indigo-300" />
                                  Assign / Edit HOD
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                              </>
                            ) : null}
                            <DropdownMenuItem
                              className={`rounded-lg gap-2 cursor-pointer ${
                                dept.is_archived ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                              onClick={() => handleToggleArchive(dept)}
                            >
                              {dept.is_archived ? (
                                <>
                                  <RotateCcw className="h-4 w-4" />
                                  Restore Department
                                </>
                              ) : (
                                <>
                                  <Archive className="h-4 w-4" />
                                  Archive Department
                                </>
                              )}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })
              )}
            </TableBody>
          </Table>

          {/* Universal Pagination */}
          <DataTablePagination
            pageIndex={pageIndex}
            pageSize={pageSize}
            totalItems={visibleRows.length}
            pageSizeOptions={[10, 25, 50, 100]}
            onPageChange={setPageIndex}
            onPageSizeChange={setPageSize}
            itemLabel="departments"
          />
        </div>

      {/* Edit HOD Dialog */}
      <Dialog open={isEditHodOpen} onOpenChange={setIsEditHodOpen}>
        <DialogContent className="rounded-lg sm:max-w-[440px]">
          <form onSubmit={handleSaveHod}>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-base font-bold">
                <UserCheck className="h-5 w-5 text-indigo-700 dark:text-indigo-300" />
                Assign Head of Department
              </DialogTitle>
              <DialogDescription className="text-xs">
                Set or update the designated leader for <strong>{selectedDept?.name}</strong>.
              </DialogDescription>
            </DialogHeader>
            <div className="py-4 space-y-2">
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
              {selectedDept &&
              !selectedDept.head_of_department_id &&
              selectedDept.head_of_department_name ? (
                <p className="text-[11px] text-amber-700 dark:text-amber-400">
                  Currently stored as unlinked text (&ldquo;{selectedDept.head_of_department_name}
                  &rdquo;). Pick an active employee above to link, or save empty to clear.
                </p>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Clear the selection and save to leave this department unassigned.
                </p>
              )}
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button
                type="button"
                variant="outline"
                className="rounded-lg"
                onClick={() => setIsEditHodOpen(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" className="rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white" disabled={submitting}>
                {submitting ? 'Saving...' : 'Save Assignment'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
