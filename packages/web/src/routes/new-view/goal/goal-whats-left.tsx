import { ArrowUpRightIcon, CheckIcon, XIcon } from 'lucide-react'
import { useMemo } from 'react'
import { Link } from 'react-router'

import type { GoalChecklist } from '@/api/goals'
import { TaskStateDot } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { GoalItemWork, ReferenceStatus, TaskState } from '@open-mercato/cezar-api-client'

import { goalPath, goalTaskPath, newViewTaskPath } from '../paths'
import type { GoalSummary, GoalTask } from './goal-data'
import { GoalItemTasks } from './goal-item-tasks'
import { groupCodeChanges, taskHref, type GoalScope } from './goal-panel'
import type { GoalTasksView } from './goal-tasks'

export interface WhatsLeftItem {
  id: string
  title: string
  sub?: string
  done: boolean
  href?: string
  gap?: boolean
  gapId?: string
  mine?: boolean
  /** A checklist item's linked task, a dispatched child included. */
  task?: { projectId: string; runId: string }
  /** The goal-chat message that raised it. */
  fromMessageId?: string
  /** A checklist item's own work, as the server derived it (`itemWork`). */
  work?: GoalItemWork
  doneBy?: 'user' | 'manager' | 'landed'
}

export type ItemWorker = NonNullable<GoalItemWork['worker']>
export type ItemPr = NonNullable<GoalItemWork['prs']>[number]

const LIVE_WORK = new Set<GoalItemWork['state']>(['queued', 'working', 'waiting', 'failed', 'finished'])

/** Where an item stands from its linked task alone, for a server that sent no `itemWork`. */
export function fallbackWork(item: WhatsLeftItem, worker: ItemWorker | undefined): GoalItemWork {
  if (item.done) return { state: 'done', ...(worker ? { worker } : {}) }
  if (!worker) return { state: 'none' }
  const byState: Partial<Record<TaskState, GoalItemWork['state']>> = {
    queued: 'queued',
    in_progress: 'working',
    waiting_on_you: 'waiting',
    failed: 'failed',
    done: 'finished',
  }
  return { state: byState[worker.taskState] ?? 'none', worker }
}

/** The one status line of an item: about its own work, never its parent task's. */
export function itemStatusText(work: GoalItemWork, item: Pick<WhatsLeftItem, 'done' | 'doneBy'>): string {
  switch (work.state) {
    case 'queued':
      return 'Queued'
    case 'working':
      return 'Being worked on'
    case 'waiting':
      return 'Waiting on you'
    case 'failed':
      return 'Failed'
    case 'finished':
      return 'Finished · not merged yet'
    case 'fixed':
      return work.sha ? `Fixed in ${work.sha.slice(0, 7)}` : 'Fixed'
    case 'done':
      return item.doneBy === 'landed' ? 'Done · its work landed' : 'Done'
    default:
      return item.done ? 'Done' : 'Not started'
  }
}

const prKey = (pr: Pick<ItemPr, 'projectId' | 'number'>) => `${pr.projectId}#${pr.number}`

export interface ItemLinks {
  /** PRs and workers more than one item shares: shown once, in the popover header. */
  headerPrs: ItemPr[]
  headerWorkers: ItemWorker[]
  /** What each item still shows on its own row. */
  rowPr: Map<string, ItemPr>
  rowWorker: Map<string, ItemWorker>
}

/**
 * Which PR and worker chips each row carries. A PR closed unmerged is never shown; a PR or task more
 * than one item shares moves to the header once instead of repeating on every row.
 */
export function deriveItemLinks(
  items: ReadonlyArray<Pick<WhatsLeftItem, 'id' | 'work'>>,
  prStatus: (pr: ItemPr) => ReferenceStatus | undefined,
): ItemLinks {
  const pr = new Map<string, ItemPr>()
  const worker = new Map<string, ItemWorker>()
  for (const item of items) {
    const chosen = item.work?.prs?.find((candidate) => prStatus(candidate) !== 'closed')
    if (chosen) pr.set(item.id, chosen)
    // A settled item's line names its fix; only live work points at the task doing it.
    if (item.work?.worker && LIVE_WORK.has(item.work.state)) worker.set(item.id, item.work.worker)
  }
  const split = <T,>(byItem: Map<string, T>, key: (value: T) => string) => {
    const counts = new Map<string, number>()
    for (const value of byItem.values()) counts.set(key(value), (counts.get(key(value)) ?? 0) + 1)
    const header = new Map<string, T>()
    const row = new Map<string, T>()
    for (const [id, value] of byItem) {
      if ((counts.get(key(value)) ?? 0) > 1) header.set(key(value), value)
      else row.set(id, value)
    }
    return { header: [...header.values()], row }
  }
  const prs = split(pr, prKey)
  const workers = split(worker, (value) => `${value.projectId}/${value.runId}`)
  return { headerPrs: prs.header, headerWorkers: workers.header, rowPr: prs.row, rowWorker: workers.row }
}

const TERMINAL_OK = new Set(['done', 'cancelled', 'closed_after_inactivity'])

function cleanPrTitle(prNumber: number, title: string): string {
  return title.replace(new RegExp(`^#?${prNumber}\\s*[:\\-–—]?\\s*`, 'i'), '').trim() || title
}
const PR_STATUS_SUB: Partial<Record<ReferenceStatus, string>> = {
  ready: 'Ready to merge',
  'changes-requested': 'Changes requested',
  'checks-failing': 'Checks failing',
  'checks-pending': 'Checks running',
  'review-required': 'Waiting for review',
  draft: 'Draft pull request',
  merged: 'Merged',
  closed: 'Closed',
}

/**
 * Pure derivation of a goal's "What's left" checklist (prototype `leftItems`, #uc=left-prs / left-none / left-gap).
 * Combines pull-request status, running/failed non-PR tasks, uncovered gaps, and user-added items,
 * applying persisted `dismissed` and `ticked` overrides from `goal.checklist`.
 */
export function deriveWhatsLeftItems(
  goal: Pick<GoalSummary, 'checklist' | 'itemWork'>,
  tasks: readonly GoalTask[],
  mergeLinks?: ReadonlyMap<string, string>,
  scope?: GoalScope | null,
  prStatuses?: ReadonlyMap<string, ReferenceStatus>,
): WhatsLeftItem[] {
  const checklist = goal.checklist
  const dismissed = checklist?.dismissed ?? {}
  const ticked = checklist?.ticked ?? {}
  const items: WhatsLeftItem[] = []

  // 1. Pull requests (grouped by project#prNumber). A task reached only through an item is that item's line.
  const groups = groupCodeChanges(tasks.filter((task) => !task.viaItem), mergeLinks)
  for (const group of groups) {
    const id = `pr:${group.key}`
    if (dismissed[id]) continue
    const forgeStatus = prStatuses?.get(group.key)
    // A PR closed unmerged is nothing left to do and nothing this goal landed in.
    if (forgeStatus === 'closed') continue
    const forgeDone = forgeStatus === 'merged'
    const forgeOpen = forgeStatus !== undefined && !forgeDone
    const derivedDone = forgeDone || (!forgeOpen && !group.mergeLink && TERMINAL_OK.has(group.state))
    const done = ticked[id] !== undefined ? ticked[id]! : derivedDone
    const sub = forgeDone
      ? PR_STATUS_SUB[forgeStatus] ?? 'Merged'
      : group.mergeLink
        ? 'Ready to merge · in the chat'
        : forgeOpen
          ? PR_STATUS_SUB[forgeStatus] ?? 'Open pull request'
          : group.state === 'waiting_on_you'
            ? 'Waiting on you'
            : group.state === 'in_progress'
              ? 'Running'
              : group.state === 'failed'
                ? 'Failed'
                : group.state === 'queued'
                  ? 'Queued'
                  : 'Done'
    const cleanTitle = cleanPrTitle(group.prNumber, group.title)
    items.push({
      id,
      title: derivedDone ? `#${group.prNumber}: ${cleanTitle}` : `Merge #${group.prNumber}: ${cleanTitle}`,
      sub,
      done,
      href: group.mergeLink ?? taskHref(group.main, scope),
      task: { projectId: group.main.projectId, runId: group.main.runId },
    })
  }

  // 2. Non-PR live or failed tasks; one a checklist item waits on shows as that item's chip instead.
  const covered = new Set((checklist?.mine ?? []).flatMap((mine) => (mine.task ? [`${mine.task.projectId}/${mine.task.runId}`] : [])))
  for (const task of tasks) {
    if (task.prNumber !== undefined) continue
    const id = `task:${task.projectId}/${task.runId}`
    if (dismissed[id] || covered.has(`${task.projectId}/${task.runId}`)) continue
    if (task.taskState === 'failed') {
      const done = ticked[id] !== undefined ? ticked[id]! : false
      items.push({
        id,
        title: `Failed: ${task.title}`,
        sub: 'Retry it or drop it',
        done,
        href: taskHref(task, scope),
      })
    } else if (task.taskState === 'in_progress' || task.taskState === 'queued' || task.taskState === 'waiting_on_you') {
      const done = ticked[id] !== undefined ? ticked[id]! : false
      items.push({
        id,
        title: task.title,
        sub: task.taskState === 'waiting_on_you' ? 'Waiting on you' : task.taskState === 'queued' ? 'Queued' : 'Running',
        done,
        href: taskHref(task, scope),
      })
    }
  }

  // 3. Uncovered pieces (gaps)
  for (const gap of checklist?.gaps ?? []) {
    const id = `gap:${gap.id}`
    if (dismissed[id]) continue
    const linked = gap.taskRef
      ? tasks.find((t) => t.projectId === gap.taskRef!.projectId && t.runId === gap.taskRef!.runId)
      : undefined
    const derivedDone = linked ? linked.taskState === 'done' : false
    const done = ticked[id] !== undefined ? ticked[id]! : derivedDone
    if (linked) {
      items.push({
        id,
        title: gap.title,
        sub: linked.taskState === 'done' ? 'Covered' : linked.taskState === 'failed' ? 'Task failed' : 'Task running',
        done,
        href: taskHref(linked, scope),
        task: { projectId: linked.projectId, runId: linked.runId },
      })
    } else {
      items.push({
        id,
        title: gap.title,
        sub: 'No task covers this yet',
        done,
        gap: true,
        gapId: gap.id,
      })
    }
  }

  // 4. User-added items
  for (const mine of checklist?.mine ?? []) {
    if (dismissed[mine.id]) continue
    const work = goal.itemWork?.[mine.id]
    items.push({
      id: mine.id,
      title: mine.title,
      done: mine.done,
      ...(mine.doneBy ? { doneBy: mine.doneBy } : {}),
      ...(work ? { work } : {}),
      mine: true,
      ...(mine.task ? { task: mine.task } : {}),
      ...(mine.fromMessageId ? { fromMessageId: mine.fromMessageId } : {}),
    })
  }

  return items
}

/** A goal-level checklist patch; `mine` stays out, so the server keeps its stored items (their own routes write them). */
export function emptyChecklist(current?: GoalChecklist): GoalChecklist {
  return {
    ...(current?.ticked ? { ticked: { ...current.ticked } } : {}),
    ...(current?.dismissed ? { dismissed: { ...current.dismissed } } : {}),
    ...(current?.gaps ? { gaps: [...current.gaps] } : {}),
  }
}

/**
 * Header control for non-recurring open goals: `Mark goal as done` (primary when nothing is left) and
 * the open count, a shortcut to the checklist at the top of the goal sidebar (`GoalChecklistSection`).
 * - Recurring goals (`kind === 'ongoing'`) render only the plain `Mark goal as done` button (no checklist).
 * - Phone: one `✓` icon button with the count badge, opening the goal sheet at the checklist.
 */
export function GoalWhatsLeftControl({
  goal,
  view,
  mergeLinks,
  phone,
  markingDone,
  onMarkDone,
  onShowChecklist,
}: {
  goal: GoalSummary
  /** The page's one task source (`useGoalTasks`), shared with the rail. */
  view: GoalTasksView
  mergeLinks?: ReadonlyMap<string, string>
  phone: boolean
  markingDone: boolean
  onMarkDone: (openChecklistItems?: readonly string[]) => void
  /** Opens the goal sidebar (the sheet on a phone) and focuses its checklist. */
  onShowChecklist: () => void
}) {
  const { tasks, prStatuses } = view
  const openItems = useMemo(
    () => deriveWhatsLeftItems(goal, tasks, mergeLinks, undefined, prStatuses).filter((item) => !item.done),
    [goal, tasks, mergeLinks, prStatuses],
  )
  const openCount = openItems.length

  // Recurring goals have no completion checklist — keep the simple Mark goal as done button.
  if (goal.kind === 'ongoing') {
    return (
      <Button variant="ghost" size="sm" data-slot="goal-mark-done" disabled={markingDone} onClick={() => onMarkDone()}>
        <CheckIcon aria-hidden="true" />
        <span className={cn(phone && 'sr-only')}>Mark goal as done</span>
      </Button>
    )
  }

  if (phone) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={openCount === 0 ? 'Nothing left · open the checklist' : `${openCount} left before goal is done · open the checklist`}
        aria-controls="goal-checklist"
        data-slot="goal-whats-left-trigger"
        className="relative"
        onClick={onShowChecklist}
      >
        <CheckIcon className={cn('size-4', openCount === 0 && 'text-success-strong')} aria-hidden="true" />
        {openCount > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-pending px-1 text-micro font-semibold text-background tabular-nums"
          >
            {openCount}
          </span>
        ) : null}
      </Button>
    )
  }

  return (
    <div data-slot="goal-whats-left-group" className="inline-flex items-center gap-1">
      <Button
        variant={openCount === 0 ? 'primary' : 'ghost'}
        size="sm"
        data-slot="goal-mark-done"
        disabled={markingDone}
        onClick={() => onMarkDone(openCount > 0 ? openItems.map((item) => item.title) : undefined)}
      >
        <CheckIcon aria-hidden="true" />
        Mark goal as done
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-controls="goal-checklist"
        title="Show the checklist"
        data-slot="goal-whats-left-trigger"
        className={cn('px-2 text-meta', openCount === 0 ? 'text-success-strong' : 'text-muted-foreground')}
        onClick={onShowChecklist}
      >
        <span className="tabular-nums">{openCount === 0 ? 'Nothing left' : `${openCount} left`}</span>
      </Button>
    </div>
  )
}

export function ChecklistRow({
  item,
  onToggle,
  onDismiss,
  onStartGap,
  startingGap = false,
  onNavigate,
  pr,
  worker,
  scope,
  tasks,
}: {
  item: WhatsLeftItem
  onToggle: () => void
  onDismiss: () => void
  onStartGap?: () => void
  startingGap?: boolean
  onNavigate: () => void
  /** The PR this item's fix lands in, when no other row shows it. */
  pr?: ItemPr
  /** The task doing this item's work, when no other row shares it. */
  worker?: ItemWorker
  scope?: GoalScope | null
  /** The goal's tasks: when given, the row lists the item's own tasks under it (`GoalItemTasks`) instead of one worker chip. */
  tasks?: readonly GoalTask[]
}) {
  const status = item.mine && item.work ? itemStatusText(item.work, item) : item.sub
  const rowWorker = tasks ? undefined : worker
  const raised = !tasks && Boolean(item.fromMessageId && scope)
  return (
    <div
      data-slot={`whats-left-item-${item.id}`}
      className={cn('group flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-muted/70', item.done && 'opacity-65')}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={item.done}
        aria-label={item.done ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
        onClick={onToggle}
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
          item.done ? 'border-success-strong bg-success-strong text-background' : 'border-border bg-background hover:border-foreground/50',
        )}
      >
        {item.done ? <CheckIcon className="size-3" aria-hidden="true" /> : null}
      </button>
      <div className="min-w-0 flex-1">
        {item.href ? (
          <Link
            to={item.href}
            onClick={onNavigate}
            className={cn('block truncate text-ui text-foreground hover:underline', item.done && 'line-through')}
          >
            {item.title}
          </Link>
        ) : (
          <span className={cn('block text-ui text-foreground', item.done && 'line-through')}>{item.title}</span>
        )}
        {status || rowWorker || pr || raised ? (
          <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-muted-foreground" data-slot="whats-left-item-status">
            {status ? <span data-slot="whats-left-item-status-text">{status}</span> : null}
            {rowWorker ? <WorkerChip worker={rowWorker} scope={scope} onNavigate={onNavigate} /> : null}
            {pr ? <PrChip pr={pr} /> : null}
            {raised && item.fromMessageId && scope ? (
              <Link
                to={`${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}`}
                onClick={onNavigate}
                data-slot="whats-left-item-message"
                className="text-soft-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Raised in the chat
              </Link>
            ) : null}
          </span>
        ) : null}
        {/* The row itself dims a done item, so its tasks are not dimmed twice. */}
        {tasks ? <GoalItemTasks item={item} tasks={tasks} scope={scope} onNavigate={onNavigate} /> : null}
        {onStartGap && !item.done ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={startingGap}
            data-slot={`whats-left-start-${item.gapId}`}
            onClick={onStartGap}
            className="mt-1 h-6 px-2 text-label"
          >
            {startingGap ? 'Starting…' : 'Start task'}
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={`Dismiss ${item.title}`}
        onClick={onDismiss}
        className="flex size-5 shrink-0 items-center justify-center rounded text-soft-foreground opacity-60 hover:bg-muted hover:text-foreground hover:opacity-100"
      >
        <XIcon className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

/** The task doing an item's work: its state dot and title, opening it in the goal. */
export function WorkerChip({ worker, scope, onNavigate }: { worker: ItemWorker; scope?: GoalScope | null; onNavigate: () => void }) {
  const href = scope ? goalTaskPath(scope.workspaceId, scope.goalId, worker.projectId, worker.runId) : newViewTaskPath(worker.projectId, worker.runId)
  return (
    <Link
      to={href}
      onClick={onNavigate}
      data-slot="whats-left-item-task"
      className="inline-flex h-5 max-w-[14rem] min-w-0 items-center gap-1 rounded px-1 text-label text-foreground hover:bg-muted pointer-coarse:h-7"
    >
      <TaskStateDot state={worker.taskState} decorative />
      <span className="truncate">{worker.title}</span>
    </Link>
  )
}

/** The PR an item's fix lands in. */
export function PrChip({ pr, state, className }: { pr: ItemPr; state?: 'Open' | 'Merged' | 'Closed' | undefined; className?: string }) {
  const label = `#${pr.number}`
  return pr.url ? (
    <a
      href={pr.url}
      target="_blank"
      rel="noopener noreferrer"
      data-slot="whats-left-item-pr"
      aria-label={`Pull request ${label}${state ? ` · ${state}` : ''}`}
      className={cn('inline-flex h-5 items-center gap-0.5 rounded px-1 text-label tabular-nums text-foreground hover:bg-muted pointer-coarse:h-7', className)}
    >
      {label}
      {state ? ` · ${state}` : null}
      <ArrowUpRightIcon className="size-3" aria-hidden="true" />
    </a>
  ) : (
    <span data-slot="whats-left-item-pr" className="tabular-nums text-foreground">{label}</span>
  )
}
