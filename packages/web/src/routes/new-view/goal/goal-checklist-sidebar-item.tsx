import { useContext, useId, type ReactNode } from 'react'
import { Link } from 'react-router'

import { TaskStateDot } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { PRESSABLE_CLASS, useLongPress } from '@/lib/use-long-press'
import { cn } from '@/lib/utils'
import type { GoalRoutineItem, TaskState } from '@open-mercato/cezar-api-client'

import { GoalChecklistRemovalControl } from './goal-checklist-removal'
import { ChecklistGripIcon } from './goal-checklist-order'
import { GoalTaskListOriginContext } from './goal-panel'
import type { WhatsLeftItem } from './goal-whats-left'

const routineStateText: Record<GoalRoutineItem['state'], string> = {
  open: 'Open',
  queued: 'Queued',
  working: 'Working',
  'awaiting-you': 'Awaiting you',
  unconfirmed: 'Outcome unconfirmed',
  done: 'Done',
  failed: 'Failed',
}

const routinePrStateText: Record<NonNullable<GoalRoutineItem['prOutcome']>, string> = {
  checking: 'Checking PR status',
  merged: 'Merged',
  closed: 'Closed, not merged',
  folded: 'Closed, not merged',
  'review-pending': 'Review pending',
  'changes-requested': 'Changes requested',
  approved: 'Approved',
  'ci-failing': 'CI failing',
  'ci-pending': 'CI pending',
  draft: 'Draft pull request',
  open: 'Open pull request',
}

export function routineChecklistStatusText(item: GoalRoutineItem): string {
  if (item.prOutcome === 'folded' && item.supersededBy) return `Folded into #${item.supersededBy.number}`
  return item.prOutcome ? routinePrStateText[item.prOutcome] : routineStateText[item.state]
}

function checklistStatus(item: WhatsLeftItem): { state: TaskState; label: string } {
  if (item.done) return { state: 'done', label: 'Done' }
  const task = item.work?.worker?.taskState ?? item.linkedTaskState
  if (task === 'failed' || task === 'cancelled' || task === 'closed_after_inactivity') {
    return { state: 'queued', label: 'Open' }
  }
  const phase = item.routine?.state ?? item.work?.state ?? item.linkedTaskState
  if (phase === 'working' || phase === 'in_progress') return { state: 'in_progress', label: 'Working' }
  if (phase === 'awaiting-you' || phase === 'waiting' || phase === 'waiting_on_you') return { state: 'waiting_on_you', label: 'Awaiting you' }
  return { state: 'queued', label: 'Open' }
}

export function ChecklistSidebarItem({ item, expanded, onExpand, onRequestRemoval, detail, onStartGap, startingGap, chips, orderControl, running, reordering, onToggleReordering, highlighted }: {
  item: WhatsLeftItem
  expanded: boolean
  onExpand: () => void
  onRequestRemoval: (item: WhatsLeftItem) => Promise<unknown>
  detail: ReactNode
  onStartGap?: (() => void) | undefined
  startingGap: boolean
  chips?: (detailId: string) => ReactNode
  orderControl?: ReactNode
  running?: boolean
  reordering?: boolean
  onToggleReordering?: (() => void) | undefined
  highlighted?: boolean
}) {
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const detailId = useId()
  const statusId = useId()
  const status = checklistStatus(item)
  const working = Boolean(running && !item.done)
  const awaitingDuringWork = working && status.state === 'waiting_on_you'
  const statusLabel = awaitingDuringWork ? 'Awaiting you · work is running' : working ? 'Working' : status.label
  const routineLabel = item.routine && routineChecklistStatusText(item.routine)
  const press = useLongPress({ onLongPress: () => onToggleReordering?.(), onClick: onExpand, touchOnly: true, holdOnly: true, haptic: true })
  const gripVisibility = working || reordering
    ? '[--checklist-grip-opacity:1] [--checklist-grip-events:auto]'
    : [
      '[--checklist-grip-opacity:0] [--checklist-grip-events:none]',
      'md:pointer-fine:hover:[--checklist-grip-opacity:1] md:pointer-fine:hover:[--checklist-grip-events:auto]',
      'md:pointer-fine:focus-within:[--checklist-grip-opacity:1] md:pointer-fine:focus-within:[--checklist-grip-events:auto]',
      'has-[[data-slot=goal-checklist-order-handle]:focus-visible]:[--checklist-grip-opacity:1]',
      'has-[[data-slot=goal-checklist-order-handle]:focus-visible]:[--checklist-grip-events:auto]',
    ]
  return (
    <div data-slot={`whats-left-item-${item.id}`} data-expanded={expanded || undefined} data-highlighted={highlighted || undefined} data-checklist-working={working || undefined} className={cn(
      'group/checklist-row rounded-lg transition-colors duration-500 motion-reduce:transition-none [--checklist-title-indent:calc(var(--checklist-status-size)+--spacing(1.5))]',
      orderControl || onToggleReordering
        ? '[--checklist-status-size:30px] max-md:[--checklist-status-size:--spacing(9)] pointer-coarse:[--checklist-status-size:--spacing(9)]'
        : '[--checklist-status-size:--spacing(6)]',
      orderControl && gripVisibility,
      highlighted ? 'bg-primary/10 ring-1 ring-primary/25' : expanded && 'bg-muted/50',
    )}>
      <div className="relative flex min-w-0 flex-col gap-0.5 rounded-lg py-1.5 pr-2 hover:bg-muted/50">
        <div className="flex min-w-0 items-center gap-1.5" data-slot="checklist-item-title-line">
          <span data-slot="checklist-item-status" className="relative z-10 flex size-(--checklist-status-size) shrink-0 items-center justify-center">
            {orderControl}
            {working && !orderControl ? (
              <span aria-hidden="true" title="Work is running" data-slot="goal-checklist-working-indicator" className="text-violet">
                <ChecklistGripIcon />
              </span>
            ) : null}
            {!working ? (
              <span className={orderControl ? 'pointer-events-none absolute grid place-items-center opacity-[calc(1_-_var(--checklist-grip-opacity))]' : 'flex'}>
                <TaskStateDot state={status.state} label={status.label} className="size-3 animate-none" />
              </span>
            ) : null}
            <span id={statusId} hidden>{statusLabel}</span>
          </span>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={expanded ? detailId : undefined}
            aria-describedby={statusId}
            data-slot="checklist-item-expand"
            {...(onToggleReordering ? press : { onClick: onExpand })}
            title={item.title}
            className={cn(
              // `after:content-['']` is required: every `after:` utility sets content to
              // var(--tw-content). Leaving it unspecified lets a leftover title string paint
              // on top of the span, which is the overlapping pair in the screenshot.
              'relative min-w-0 flex-1 text-left text-ui leading-5 text-foreground outline-none after:absolute after:inset-0 after:rounded-lg after:content-[\'\'] focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50',
              onToggleReordering && PRESSABLE_CLASS,
              item.done && 'text-muted-foreground line-through',
            )}
          >
            <span data-slot="checklist-item-title" className={expanded ? 'block wrap-anywhere' : 'block truncate'}>{item.title}</span>
          </button>
          <div className="relative z-10 flex shrink-0 items-center gap-0.5">
            <GoalChecklistRemovalControl item={item} onRequest={onRequestRemoval} {...(reordering ? { reordering } : {})} onToggleReordering={onToggleReordering} />
          </div>
        </div>
        {routineLabel || awaitingDuringWork ? (
          <div className="relative z-10 ml-(--checklist-title-indent) flex flex-wrap items-center gap-x-2 text-label text-muted-foreground" data-slot={routineLabel ? 'goal-routine-item-state' : 'checklist-item-attention'}>
            {awaitingDuringWork ? <span className="font-medium text-pending-strong">Awaiting you</span> : null}
            {routineLabel && (!awaitingDuringWork || routineLabel !== status.label) ? <span>{routineLabel}</span> : null}
            {item.decisionHref ? <Link to={item.decisionHref} className="underline underline-offset-2 hover:text-foreground">Open decision</Link> : null}
          </div>
        ) : null}
        {chips?.(detailId)}
      </div>
      {expanded ? (
        <div id={detailId} data-slot="checklist-item-detail" className="mr-2 mb-1.5 ml-(--checklist-title-indent) flex min-w-0 flex-col gap-1.5 border-l border-border pt-0.5 pb-2 pl-2">
          {detail}
          {item.routine?.resultUrl ? (
            <a href={item.routine.resultUrl} target="_blank" rel="noreferrer" className="self-start text-label text-muted-foreground underline underline-offset-2 hover:text-foreground">View result</a>
          ) : null}
          {item.routine?.subject?.kind === 'issue' && item.routine.subject.url ? (
            <a href={item.routine.subject.url} target="_blank" rel="noreferrer" className="self-start text-label text-muted-foreground underline underline-offset-2 hover:text-foreground">{item.routine.subject.label}</a>
          ) : null}
          {item.href ? (
            <Link to={item.href} state={taskOrigin && item.href.startsWith(`${taskOrigin.fromGoalList.goal}/tasks/`) ? taskOrigin : undefined} className="self-start text-label text-muted-foreground underline underline-offset-2 hover:text-foreground">
              Open
            </Link>
          ) : null}
          {onStartGap && !item.done ? (
            <Button type="button" variant="outline" size="sm" disabled={startingGap} data-slot={`whats-left-start-${item.gapId}`} onClick={onStartGap} className="h-6 self-start px-2 text-label">
              {startingGap ? 'Starting…' : 'Start task'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
