'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Plus } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { MAX_TEAM_DEPTH, type TeamNode } from '@/lib/org/teamTree'
import { cn } from '@/lib/utils'

// ============================================================================
// "+ Sub-team" on a team header
// ----------------------------------------------------------------------------
// Drawn only when the chart says the viewer may shape the organisation
// (`canEditTeams`, which is `teamStructure`: Super Admin and PnC Admin). That
// decides what is drawn and nothing more — `POST /api/departments` checks the
// same feature before it writes, and `departments_check_tree` in the database
// refuses a cycle or a fifth level whoever is asking.
//
// The depth check here is a courtesy, so the control is not offered where it
// cannot work; the server returns the same sentence if it is tried anyway.
// ============================================================================

interface AddSubTeamButtonProps {
  parent: TeamNode
  className?: string
}

export const AddSubTeamButton = ({ parent, className }: AddSubTeamButtonProps) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [isSaving, setSaving] = useState(false)

  const atMaxDepth = parent.depth >= MAX_TEAM_DEPTH

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      toast.error('Give the sub-team a name.')
      return
    }

    setSaving(true)
    try {
      const res = await fetch('/api/departments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed, parent_id: parent.id }),
      })
      const body = await res.json().catch(() => ({ success: false }))
      if (!res.ok || !body.success) {
        toast.error(body.error || 'The sub-team could not be created.')
        return
      }
      toast.success(`${trimmed} added under ${parent.name}.`)
      setName('')
      setOpen(false)
      router.refresh()
    } catch {
      toast.error('The sub-team could not be created. Try again in a moment.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={atMaxDepth}
        onClick={() => setOpen(true)}
        className={cn('size-8 shrink-0 hover:bg-background/60', className)}
        title={
          atMaxDepth
            ? `Teams can be nested at most ${MAX_TEAM_DEPTH} levels deep.`
            : `Add a sub-team under ${parent.name}`
        }
        aria-label={`Add a sub-team under ${parent.name}`}
      >
        <Plus aria-hidden="true" />
      </Button>

      <Dialog open={open} onOpenChange={(next) => (isSaving ? null : setOpen(next))}>
        <DialogContent className="sm:max-w-[420px]">
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>New sub-team</DialogTitle>
              <DialogDescription>
                It sits inside {parent.name}. Move people into it from Users &amp; Roles.
              </DialogDescription>
            </DialogHeader>

            <div className="my-4 space-y-2">
              <Label htmlFor="sub-team-name">Name</Label>
              <Input
                id="sub-team-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Platform Dev"
                maxLength={120}
                autoFocus
                required
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={isSaving}>
                Cancel
              </Button>
              <Button type="submit" disabled={isSaving || !name.trim()}>
                {isSaving ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
                Create sub-team
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
