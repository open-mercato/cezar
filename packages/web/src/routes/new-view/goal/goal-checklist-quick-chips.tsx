import type { ReferenceStatus } from '@open-mercato/cezar-api-client'
import { CircleMinusIcon, TriangleAlertIcon } from 'lucide-react'

import { ReferenceChip } from '@/components/reference-chip'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'

import { ChecklistDiffSignal } from './goal-checklist-sidebar-item'
import type { GoalTask } from './goal-data'
import { goalPrKey } from './goal-tasks'
import type { ItemPr, WhatsLeftItem } from './goal-whats-left'

export const itemPrKey = (pr: ItemPr) => goalPrKey({ projectId: pr.projectId, prNumber: pr.number })

const checklistPrIcons = { closed: CircleMinusIcon, 'checks-failing': TriangleAlertIcon }

/** The item's resolved PRs take precedence over a related task's own reference. Older goal data
 * falls back to the linked tasks, newest activity first. A matching task can supply a missing URL. */
export function itemPullRequests(item: WhatsLeftItem, tasks: readonly GoalTask[], latest = false): ItemPr[] {
  if (item.routine && item.pr) return [item.pr]
  const taskPrs = new Map<string, ItemPr>()
  for (const task of [...tasks].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))) {
    if (task.prNumber === undefined) continue
    const key = goalPrKey(task)
    const previous = taskPrs.get(key)
    if (!previous || (!previous.url && task.prUrl)) {
      taskPrs.set(key, { projectId: task.projectId, number: task.prNumber, url: task.prUrl })
    }
  }
  const resolved = [...(item.pr ? [item.pr] : []), ...(item.work?.prs ?? [])]
  const refs = latest
    ? [...(item.pr ? [item.pr] : []), ...taskPrs.values(), ...resolved]
    : resolved.length ? resolved : taskPrs.values()
  const byKey = new Map<string, ItemPr>()
  for (const pr of refs) {
    const key = itemPrKey(pr)
    const previous = byKey.get(key)
    if (!previous || (!previous.url && pr.url)) {
      byKey.set(key, { ...pr, url: pr.url ?? taskPrs.get(key)?.url })
    }
  }
  return [...byKey.values()]
}

export function ChecklistPrChip({ pr, status, title, compact = false }: {
  pr: ItemPr
  status: ReferenceStatus | undefined
  title: string
  compact?: boolean
}) {
  return (
    <ReferenceChip
      reference={{ kind: 'PR', number: pr.number, ...(pr.url ? { url: pr.url } : {}) }}
      projectId={pr.projectId}
      lookupStatus={pr.routineStatus === undefined}
      taskTitle={inlineReferenceText(title)}
      {...(status ? { status } : {})}
      compact={compact}
      statusIcons={checklistPrIcons}
      className={cn('shrink-0 bg-background text-label pointer-coarse:h-7', compact && 'px-1.5')}
    />
  )
}

export function ChecklistQuickChips({ title, pr, prStatus, remaining, expanded, detailId, onShowAll, diff }: {
  title: string
  /** The item's task's changed lines, when known. */
  diff?: { adds: number; dels: number } | undefined
  pr: ItemPr | undefined
  prStatus: ReferenceStatus | undefined
  remaining: number
  expanded: boolean
  detailId: string
  onShowAll: () => void
}) {
  if (!pr && remaining === 0 && !diff) return null
  return (
    <div data-slot="goal-checklist-quick-chips" className="relative z-10 ml-(--checklist-title-indent) flex min-w-0 flex-nowrap items-center gap-1">
      {diff ? <ChecklistDiffSignal adds={diff.adds} dels={diff.dels} /> : null}
      {pr ? <ChecklistPrChip pr={pr} status={prStatus} title={title} compact /> : null}
      {remaining > 0 ? (
        <button
          type="button"
          data-slot="goal-checklist-more"
          aria-label={`Show all work for ${title}, ${remaining} more`}
          aria-expanded={expanded}
          aria-controls={expanded ? detailId : undefined}
          onClick={onShowAll}
          className="shrink-0 rounded-full px-1 text-meta font-medium tabular-nums text-soft-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none pointer-coarse:min-h-7 pointer-coarse:min-w-7"
        >
          +{remaining}
        </button>
      ) : null}
    </div>
  )
}
