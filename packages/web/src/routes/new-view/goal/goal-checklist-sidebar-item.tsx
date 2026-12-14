import { useId, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { Button } from '@/components/ui/button'
import { hasReferenceMarker, inlineReferenceText } from '@/lib/managers'
import { PRESSABLE_CLASS, useLongPress } from '@/lib/use-long-press'
import { cn } from '@/lib/utils'
import { ManagerReferenceText } from '@/routes/manager/manager-reference'
import { goalChecklistDueState, type GoalChecklistDueState, type GoalRoutineItem, type TaskState } from '@open-mercato/cezar-api-client'

import type { ChecklistItemActions } from './goal-checklist-item-actions'
import { GoalChecklistRemovalControl, type ChecklistMenuLink } from './goal-checklist-removal'
import { localDay } from './goal-checklist-order'
import { REVIEW_NOT_POSTED_TEXT } from './goal-item-next-step'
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
  const ended = item.prOutcome === 'merged' || item.prOutcome === 'closed' || item.prOutcome === 'folded'
  if (item.reviewNotPosted && !ended && (item.state === 'done' || item.state === 'open')) return REVIEW_NOT_POSTED_TEXT[item.reviewNotPosted]
  return item.prOutcome ? routinePrStateText[item.prOutcome] : routineStateText[item.state]
}

const dueTone: Record<GoalChecklistDueState, string> = {
  overdue: 'bg-danger-strong/12 text-danger-strong',
  today: 'bg-pending/12 text-pending-strong',
  upcoming: 'bg-muted text-muted-foreground',
}

function dueText(state: GoalChecklistDueState, due: string): string {
  const day = new Date(`${due}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  return state === 'overdue' ? `Overdue · ${day}` : state === 'today' ? 'Due today' : `Due ${day}`
}

/** A brief's action item: due or overdue, from the viewer's own day (item-ebb93d). */
export function ChecklistDueChip({ due, today = localDay() }: { due: string; today?: string }) {
  const state = goalChecklistDueState(due, today)!
  return (
    <span data-slot="goal-checklist-due" data-due={state} className={cn('shrink-0 rounded-full px-1.5 font-medium tabular-nums', dueTone[state])}>
      {dueText(state, due)}
    </span>
  )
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

/** Lines a task changed, when the run's index carries them (spec 2026-12-11 §4). */
export function ChecklistDiffSignal({ adds, dels }: { adds: number; dels: number }) {
  return (
    <span data-slot="goal-checklist-diff" title={`${adds} added, ${dels} removed`} className="shrink-0 text-meta font-medium tabular-nums">
      <span className="text-success-strong">+{adds}</span> <span className="text-danger-strong">−{dels}</span>
    </span>
  )
}

export function ChecklistSidebarItem({ item, onRequestRemoval, actions, menuLinks, onStartGap, startingGap, chips, orderControl, running, reordering, onToggleReordering, highlighted, taskHref, taskLinkState, raisedHref }: {
  item: WhatsLeftItem
  /** The item's task: the title opens it; everything else sits in the ⋯ menu (spec 2026-12-11 §4). */
  taskHref?: string | undefined
  taskLinkState?: unknown
  /** An item with no task and no way to start one points at the chat message that raised it. */
  raisedHref?: string | undefined
  onRequestRemoval: (item: WhatsLeftItem) => Promise<unknown>
  actions?: ChecklistItemActions | undefined
  menuLinks?: readonly ChecklistMenuLink[] | undefined
  onStartGap?: (() => void) | undefined
  startingGap: boolean
  chips?: ReactNode
  orderControl?: ReactNode
  running?: boolean
  reordering?: boolean
  onToggleReordering?: (() => void) | undefined
  highlighted?: boolean
}) {
  const statusId = useId()
  const status = checklistStatus(item)
  const working = Boolean(running && !item.done)
  // With no status circle, the visible "Awaiting you" line is the only mark of a row that needs the user.
  const awaiting = !item.done && status.state === 'waiting_on_you'
  const awaitingDuringWork = working && awaiting
  // Focus (Tab, a buttons list) reads only the description; browse mode reads only the visible
  // "Awaiting you" line. Each path hears the status once.
  const statusLabel = awaitingDuringWork ? 'Awaiting you · work is running' : working ? 'Working' : status.label
  const due = !item.done ? item.routine?.due : undefined
  const sourceHref = !item.done ? item.sourceHref : undefined
  // A brief's item says when it is due instead of a bare "Open".
  const routineLabel = item.routine && !((due || sourceHref) && item.routine.state === 'open') ? routineChecklistStatusText(item.routine) : undefined
  const marked = hasReferenceMarker(item.title)
  const plainTitle = inlineReferenceText(item.title)
  const linkPress = useLongPress({ onLongPress: () => onToggleReordering?.(), touchOnly: true, holdOnly: true, haptic: true })
  const notStarted = !item.done && !taskHref && !item.task && !item.routine && !item.pr && (item.work?.state ?? 'none') === 'none'
  const startGap = notStarted ? onStartGap : undefined
  // Phone reorder mode (after a long press) keeps the handle in its own slot; elsewhere it
  // overlays the left gutter on hover, focus or drag and takes no space. The row's hover zone
  // reaches over that gutter, so a pointer arriving from the left reveals the grip it is over.
  const inlineControl = Boolean(orderControl && reordering)
  const gripVisibility = [
    '[--checklist-grip-opacity:0] [--checklist-grip-events:none]',
    'md:pointer-fine:hover:[--checklist-grip-opacity:1] md:pointer-fine:hover:[--checklist-grip-events:auto]',
    'md:pointer-fine:focus-within:[--checklist-grip-opacity:1] md:pointer-fine:focus-within:[--checklist-grip-events:auto]',
    'has-[[data-slot=goal-checklist-order-handle]:focus-visible]:[--checklist-grip-opacity:1]',
    'has-[[data-slot=goal-checklist-order-handle]:focus-visible]:[--checklist-grip-events:auto]',
    'in-[[data-checklist-dragging]]:[--checklist-grip-opacity:1] in-[[data-checklist-dragging]]:[--checklist-grip-events:auto]',
  ]
  const titleClass = cn('block truncate', working && 'shimmer checklist-shimmer')
  // The row of the task open beside the chat reads as selected.
  const { pathname } = useLocation()
  const selected = Boolean(taskHref && pathname === taskHref.split(/[?#]/)[0])
  return (
    <div data-slot={`whats-left-item-${item.id}`} data-highlighted={highlighted || undefined} data-selected={selected || undefined} data-checklist-working={working || undefined} className={cn(
      'group/checklist-row relative rounded-lg transition-colors duration-500 motion-reduce:transition-none',
      inlineControl ? '[--checklist-title-indent:--spacing(10.5)]' : '[--checklist-title-indent:0px]',
      orderControl && !inlineControl && [...gripVisibility, "before:absolute before:inset-y-0 before:-left-4 before:w-4 before:content-['']"],
      highlighted && 'bg-primary/10 ring-1 ring-primary/25',
    )}>
      <div className={cn('relative flex min-w-0 flex-col gap-0.5 rounded-lg py-1.5 pr-2 pl-2 hover:bg-muted/50', selected && 'bg-muted ring-1 ring-border hover:bg-muted')}>
        <div className="flex min-w-0 items-center gap-1.5" data-slot="checklist-item-title-line">
          {orderControl ? (
            <span data-slot="checklist-item-reorder" className={inlineControl ? 'relative z-10 flex size-9 shrink-0 items-center justify-center' : 'absolute top-1 -left-4 z-10 flex size-6 items-center justify-center [&_[data-slot=goal-checklist-order-handle]]:rounded-sm [&_[data-slot=goal-checklist-order-handle]]:bg-transparent [&_[data-slot=goal-checklist-order-handle]]:text-soft-foreground [&_[data-slot=goal-checklist-order-handle]:hover]:text-foreground [&_svg]:size-3.5'}>
              {orderControl}
            </span>
          ) : null}
          <span id={statusId} hidden>{statusLabel}</span>
          {taskHref ? (
            <Link
              to={taskHref}
              state={taskLinkState}
              aria-describedby={statusId}
              data-slot="checklist-item-open"
              aria-current={selected ? 'page' : undefined}
              {...(onToggleReordering ? linkPress : {})}
              title={plainTitle}
              className={cn(
                'relative min-w-0 flex-1 rounded-lg text-left text-ui leading-5 text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                onToggleReordering && PRESSABLE_CLASS,
                item.done && 'text-muted-foreground line-through',
              )}
            >
              <span data-slot="checklist-item-title" className={titleClass}>
                {/* Plain text: a reference chip's own link cannot nest in this one. */}
                {plainTitle}
              </span>
            </Link>
          ) : (
            // No task yet: the title is plain text, and a reference chip keeps its own link.
            <span
              aria-describedby={statusId}
              data-slot="checklist-item-plain"
              {...(onToggleReordering ? linkPress : {})}
              title={plainTitle}
              className={cn('relative min-w-0 flex-1 text-ui leading-5 text-foreground', onToggleReordering && PRESSABLE_CLASS, item.done && 'text-muted-foreground line-through')}
            >
              <span data-slot="checklist-item-title" className={titleClass}>
                {marked ? <ManagerReferenceText text={item.title} /> : plainTitle}
              </span>
            </span>
          )}
          <div className="relative z-10 flex shrink-0 items-center gap-0.5">
            <GoalChecklistRemovalControl item={item} onRequest={onRequestRemoval} actions={actions} links={menuLinks} onStart={onStartGap && !startGap ? onStartGap : undefined} starting={startingGap} {...(reordering ? { reordering } : {})} onToggleReordering={onToggleReordering} />
          </div>
        </div>
        {routineLabel || awaiting || due || sourceHref ? (
          <div className="relative z-10 ml-(--checklist-title-indent) flex flex-wrap items-center gap-x-2 text-label text-muted-foreground" data-slot={routineLabel || due || sourceHref ? 'goal-routine-item-state' : 'checklist-item-attention'}>
            {awaiting ? <span className="font-medium text-pending-strong">Awaiting you</span> : null}
            {due ? <ChecklistDueChip due={due} /> : null}
            {routineLabel && (!awaiting || routineLabel !== status.label) ? <span>{routineLabel}</span> : null}
            {item.decisionHref ? <Link to={item.decisionHref} className="underline underline-offset-2 hover:text-foreground">Open decision</Link> : null}
            {sourceHref ? (
              <Link to={sourceHref} data-slot="goal-checklist-source" title={item.routine?.source ?? 'The report that listed it'} className="underline underline-offset-2 hover:text-foreground">Source</Link>
            ) : null}
          </div>
        ) : null}
        {notStarted ? (
          <div data-slot="checklist-item-not-started" className="relative z-10 ml-(--checklist-title-indent) flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground">
            <span>Not started</span>
            {startGap ? (
              <Button type="button" variant="outline" size="sm" disabled={startingGap} data-slot={`whats-left-start-${item.gapId}`} onClick={startGap} className="h-6 px-2 text-label">
                {startingGap ? 'Starting…' : 'Start task'}
              </Button>
            ) : raisedHref ? (
              <Link to={raisedHref} data-slot="checklist-item-raised" className="underline underline-offset-2 hover:text-foreground">Raised in the chat</Link>
            ) : null}
          </div>
        ) : null}
        {chips}
      </div>
    </div>
  )
}
