import { messageSkipCard, skipFor, type AttentionSkip, type ManagerMessage } from '@open-mercato/cezar-api-client'
import { ChevronDownIcon } from 'lucide-react'
import { useMemo } from 'react'

import { useAttentionSkips } from '@/api/attention-skips'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'

/**
 * Skip on a goal's decision cards (item-cfec0d): skipped cards leave the stack and wait one step away,
 * under a quiet "Skipped (N)", until reopened or their head moves (the rule is the contract's).
 */

export interface SkippedRow {
  /** What Reopen clears. */
  skipKey: string
  title: string
  /** The card to open after Reopen: a goal-chat message id, or an attention item's link. */
  id: string
}

export function splitSkipped<T extends ManagerMessage>(managerId: string, decisions: readonly T[], skips: readonly AttentionSkip[]): { open: T[]; skipped: T[] } {
  const open: T[] = []
  const skipped: T[] = []
  for (const decision of decisions) (skipFor(skips, messageSkipCard(managerId, decision)) ? skipped : open).push(decision)
  return { open, skipped }
}

/** The goal's open cards minus the skipped ones; the skipped listed apart. */
export function useSkippedDecisions<T extends ManagerMessage>(managerId: string, decisions: readonly T[]) {
  const skips = useAttentionSkips()
  return useMemo(() => splitSkipped(managerId, decisions, skips), [managerId, decisions, skips])
}

export function decisionTitle(decision: ManagerMessage): string {
  if (decision.kind === 'assistant') return decision.ask?.questions[0]?.question ?? 'A question'
  if (decision.kind === 'action' && decision.action.type === 'merge-pr') return `Merge ${decision.action.title ? `“${decision.action.title}”` : `#${decision.action.number}`}?`
  return 'An approval'
}

export function skippedRows(managerId: string, decisions: readonly ManagerMessage[]): SkippedRow[] {
  return decisions.flatMap((decision) => {
    const card = messageSkipCard(managerId, decision)
    return card ? [{ skipKey: card.key, title: decisionTitle(decision), id: decision.id }] : []
  })
}

/** "Skipped (N)": quiet, one step away; each row reopens its card. */
export function SkippedCardsLink({ rows, onReopen, className }: { rows: readonly SkippedRow[]; onReopen: (row: SkippedRow) => void; className?: string }) {
  if (rows.length === 0) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="ghost" data-slot="skipped-cards" className={cn('h-7 gap-1 px-1.5 text-label font-normal text-soft-foreground hover:text-foreground pointer-coarse:min-h-11', className)}>
          Skipped ({rows.length})<ChevronDownIcon aria-hidden="true" className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-[min(24rem,calc(100vw-1rem))]">
        <DropdownMenuLabel className="text-label font-normal text-muted-foreground">Skipped for now. Reopen one to answer it.</DropdownMenuLabel>
        {rows.map((row) => (
          <DropdownMenuItem key={row.skipKey} data-slot="skipped-card-reopen" onSelect={() => onReopen(row)} className="flex items-start gap-2">
            <span className="min-w-0 flex-1 truncate">{inlineReferenceText(row.title)}</span>
            <span className="shrink-0 text-label text-muted-foreground">Reopen</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
