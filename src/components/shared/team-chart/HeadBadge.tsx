import { Badge } from '@/components/ui/badge'
import { tone } from '@/lib/ui/tone'
import { cn } from '@/lib/utils'

/**
 * Marks the head of a team. Reads "Head" on screen; a screen reader also
 * hears which team, which sighted viewers get from where the card sits.
 */
export const HeadBadge = ({ teamName }: { teamName: string }) => (
  <Badge
    variant="outline"
    className={cn('shrink-0 rounded-md px-1.5 py-0 text-[10px] font-semibold', tone('accent', 'soft'))}
  >
    Head<span className="sr-only"> of {teamName}</span>
  </Badge>
)
