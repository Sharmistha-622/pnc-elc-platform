'use client'

import { useMemo } from 'react'

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { Department } from '@/lib/departments/types'
import { teamSelectOptions, type TeamRecord } from '@/lib/org/teamTree'
import { cn } from '@/lib/utils'

// ============================================================================
// Picking a team, sub-teams included
// ----------------------------------------------------------------------------
// The value is a department id, not a name, because that is what
// `employees.department_id` holds and what the database trigger reads to fill
// `employees.team`. Sub-teams are indented under the team they sit in, and
// each line's title spells out the full path, so "Platform Dev" inside
// "CEO Office" is never mistaken for a top-level team of the same name.
//
// Display only. Who may move a person is decided on the server
// (`teamStructure`, in `updateUserAllocations`).
// ============================================================================

/** The value used for "no team", because a Radix select item cannot be "". */
export const NO_TEAM_VALUE = '__none__'

interface TeamTreeSelectProps {
  departments: Department[]
  /** A department id, or `NO_TEAM_VALUE`. */
  value: string
  onValueChange: (value: string) => void
  id?: string
  disabled?: boolean
  className?: string
}

export const TeamTreeSelect = ({
  departments,
  value,
  onValueChange,
  id,
  disabled,
  className,
}: TeamTreeSelectProps) => {
  const options = useMemo(() => {
    const records: TeamRecord[] = departments.map((d) => ({
      id: d.id,
      name: d.name,
      parentId: d.parent_id ?? null,
    }))
    return teamSelectOptions(records)
  }, [departments])

  return (
    <Select value={value} onValueChange={onValueChange} disabled={disabled}>
      <SelectTrigger id={id} className={cn('w-full', className)}>
        <SelectValue placeholder="Select a team" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_TEAM_VALUE}>None</SelectItem>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id} title={option.path}>
            <span style={{ paddingLeft: `${(option.depth - 1) * 14}px` }}>
              {option.depth > 1 ? <span aria-hidden="true">↳ </span> : null}
              {option.name}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
