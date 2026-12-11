import { CheckIcon } from 'lucide-react'
import { useMemo } from 'react'

import type { GoalChecklist } from '@/api/goals'
import { Button } from '@/components/ui/button'
import { taskStateText } from '@/lib/task-state'
import { cn } from '@/lib/utils'
import { goalChecklistFinalRole, goalChecklistTitle, goalPrChecklistTitle, isQuickTasksGoal, type GoalItemRemoval, type GoalChecklistFinalRole, type GoalItemWork, type GoalRoutineItem, type ReferenceStatus, type TaskState } from '@open-mercato/cezar-api-client'

import { goalDecisionPath, goalPath, goalTaskPath } from '../paths'
import type { GoalSummary, GoalTask } from './goal-data'
import { caughtUpLine } from './goal-needs-you'
import { groupCodeChanges, taskHref, type GoalScope } from './goal-panel'
import type { GoalTasksView } from './goal-tasks'

export interface WhatsLeftItem {
  id: string
  removal?: GoalItemRemoval
  title: string
  sub?: string
  done: boolean
  /** Kept in Done history by its forge close date without a completed checklist tick. */
  closedPrHistory?: boolean
  /** Evidence for when this row became done. Legacy ticks may have no date. */
  doneAt?: string
  finalRole?: GoalChecklistFinalRole | undefined
  href?: string
  gap?: boolean
  gapId?: string
  mine?: boolean
  /** A checklist item's linked task, a dispatched child included. */
  task?: { projectId: string; runId: string }
  /** Task or PR group state for rows derived from goal work. */
  linkedTaskState?: TaskState
  /** The PR group behind an automatically derived merge item. */
  pr?: ItemPr
  /** The goal-chat message that raised it. */
  fromMessageId?: string
  /** A checklist item's own work, as the server derived it (`itemWork`). */
  work?: GoalItemWork
  doneBy?: 'user' | 'manager' | 'landed' | 'goal-pr'
  routine?: GoalRoutineItem
  decisionHref?: string
  /** A brief's action item: the run or chat message that reported it (item-ebb93d). */
  sourceHref?: string
}

export type ItemWorker = NonNullable<GoalItemWork['worker']>
export type ItemPr = NonNullable<GoalItemWork['prs']>[number] & { routineStatus?: ReferenceStatus | null }

const routinePrChipStatus: Record<NonNullable<GoalRoutineItem['prOutcome']>, ReferenceStatus | null> = {
  checking: null,
  merged: 'merged',
  closed: 'closed',
  folded: 'closed',
  'review-pending': 'review-required',
  'changes-requested': 'changes-requested',
  approved: 'ready',
  'ci-failing': 'checks-failing',
  'ci-pending': 'checks-pending',
  draft: 'draft',
  open: 'open',
}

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
  const task = work.worker?.taskState
  if (!item.done && (task === 'cancelled' || task === 'closed_after_inactivity')) return taskStateText(task)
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
      return item.doneBy === 'landed' ? 'Done · its work landed' : item.doneBy === 'goal-pr' ? 'Done · in goal PR' : 'Done'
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
    const candidates = item.work?.prs ?? []
    const chosen = candidates.find((candidate) => {
      const status = prStatus(candidate)
      return status !== 'closed' && status !== 'merged'
    }) ?? candidates.find((candidate) => prStatus(candidate) === 'merged')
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
  goal: Pick<GoalSummary, 'title' | 'checklist' | 'itemWork' | 'routineItems' | 'checklistRemovals'>,
  tasks: readonly GoalTask[],
  mergeLinks?: ReadonlyMap<string, string>,
  scope?: GoalScope | null,
  prStatuses?: ReadonlyMap<string, ReferenceStatus>,
): WhatsLeftItem[] {
  const checklist = goal.checklist
  const dismissed = checklist?.dismissed ?? {}
  const ticked = checklist?.ticked ?? {}
  const tickedAt = checklist?.tickedAt ?? {}
  const items: WhatsLeftItem[] = []

  // 1. Pull requests (grouped by project#prNumber). A task reached only through an item is that item's line.
  const groups = groupCodeChanges(tasks.filter((task) => !task.viaItem && !task.viaRoutine), mergeLinks, prStatuses)
  for (const group of groups) {
    const id = `pr:${group.key}`
    if (dismissed[id]) continue
    const forgeStatus = group.prStatus
    const ended = forgeStatus === 'merged' || forgeStatus === 'closed'
    const endedAt = ended ? group.tasks.find((task) => task.prStatus === forgeStatus && task.prEndedAt)?.prEndedAt : undefined
    // Closed PRs are history when verified. They never add an open checklist item.
    if (forgeStatus === 'closed' && (ticked[id] === false || (!endedAt && ticked[id] !== true))) continue
    const done = ticked[id] ?? ended
    const doneAt = done ? ticked[id] === true ? tickedAt[id] : endedAt : undefined
    const sub = group.mergeLink && (!forgeStatus || forgeStatus === 'ready')
      ? 'Ready to merge · in the chat'
      : forgeStatus ? PR_STATUS_SUB[forgeStatus] ?? 'Open pull request' : 'Pull request status unavailable'
    items.push({
      id,
      title: goalPrChecklistTitle(goal.title, group.main, group.tasks),
      sub,
      done,
      ...(forgeStatus === 'closed' && ticked[id] !== true ? { closedPrHistory: true } : {}),
      ...(doneAt ? { doneAt } : {}),
      finalRole: 'merge',
      href: group.mergeLink ?? taskHref(group.main, scope),
      task: { projectId: group.main.projectId, runId: group.main.runId },
      linkedTaskState: group.state,
      pr: { projectId: group.projectId, number: group.prNumber, ...(group.prUrl ? { url: group.prUrl } : {}) },
    })
  }

  // 2. Non-PR live or failed tasks; one a checklist item waits on shows as that item's chip instead.
  const covered = new Set((checklist?.mine ?? []).flatMap((mine) => (mine.task ? [`${mine.task.projectId}/${mine.task.runId}`] : [])))
  for (const task of tasks) {
    if (task.prNumber !== undefined || task.viaRoutine) continue
    const id = `task:${task.projectId}/${task.runId}`
    if (dismissed[id] || covered.has(`${task.projectId}/${task.runId}`)) continue
    const done = ticked[id] === true
    const sub = task.taskState === 'failed' ? 'Retry it or drop it'
      : task.taskState === 'waiting_on_you' ? 'Waiting on you'
        : task.taskState === 'queued' ? 'Queued'
          : task.taskState === 'in_progress' ? 'Running' : undefined
    if (!sub && !done) continue
    const doneAt = done ? tickedAt[id] : undefined
    items.push({
      id,
      title: goalChecklistTitle([task.taskOutcome, task.title, goal.title]),
      ...(sub ? { sub } : {}),
      done,
      ...(doneAt ? { doneAt } : {}),
      finalRole: goalChecklistFinalRole(task),
      href: taskHref(task, scope),
      task: { projectId: task.projectId, runId: task.runId },
      linkedTaskState: task.taskState,
    })
  }

  // 3. Uncovered pieces (gaps)
  for (const gap of checklist?.gaps ?? []) {
    const id = `gap:${gap.id}`
    if (dismissed[id]) continue
    const linked = gap.taskRef
      ? tasks.find((t) => t.projectId === gap.taskRef!.projectId && t.runId === gap.taskRef!.runId)
      : undefined
    const derivedDone = linked?.landed === true
    const done = ticked[id] !== undefined ? ticked[id]! : derivedDone
    const doneAt = done ? ticked[id] === true ? tickedAt[id] : linked?.landedAt : undefined
    if (linked) {
      items.push({
        id,
        title: gap.title,
        sub: derivedDone ? 'Covered' : linked.taskState === 'done' ? 'Outcome unconfirmed' : taskStateText(linked.taskState, linked),
        done,
        ...(doneAt ? { doneAt } : {}),
        finalRole: goalChecklistFinalRole({ title: gap.title }),
        href: taskHref(linked, scope),
        task: { projectId: linked.projectId, runId: linked.runId },
        linkedTaskState: linked.taskState,
      })
    } else {
      items.push({
        id,
        title: gap.title,
        sub: 'No task covers this yet',
        done,
        ...(doneAt ? { doneAt } : {}),
        finalRole: goalChecklistFinalRole({ title: gap.title }),
        gap: true,
        gapId: gap.id,
      })
    }
  }

  // 4. User-added items
  for (const mine of checklist?.mine ?? []) {
    if (dismissed[mine.id]) continue
    const work = goal.itemWork?.[mine.id]
    const doneAt = mine.done ? mine.doneAt ?? mine.fixedIn?.at : undefined
    items.push({
      id: mine.id,
      title: mine.title,
      done: mine.done,
      ...(doneAt ? { doneAt } : {}),
      finalRole: goalChecklistFinalRole(mine),
      ...(mine.doneBy ? { doneBy: mine.doneBy } : {}),
      ...(work ? { work } : {}),
      mine: true,
      ...(mine.task ? { task: mine.task } : {}),
      ...(mine.fromMessageId ? { fromMessageId: mine.fromMessageId } : {}),
    })
  }

  for (const routine of goal.routineItems ?? []) {
    if (dismissed[routine.id]) continue
    const { task, decision, subject, prOutcome, messageId } = routine
    const taskPath = scope && task && goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId)
    const decisionHref = !scope || !decision ? undefined
      : decision.kind === 'goal-message' ? goalDecisionPath(scope.workspaceId, scope.goalId, decision.messageId)
        : taskPath ? `${taskPath}${decision.kind === 'task-question' ? `#ask-${encodeURIComponent(decision.requestId)}` : '#reply'}` : undefined
    const sourceHref = !scope || !(routine.due || routine.source) ? undefined
      : taskPath || (messageId ? `${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(messageId)}` : undefined)
    items.push({
      id: routine.id,
      title: routine.title,
      ...(task ? { task } : {}),
      done: routine.state === 'done' || ticked[routine.id] === true,
      ...(routine.state === 'done' && routine.doneAt ? { doneAt: routine.doneAt } : {}),
      routine,
      ...(messageId ? { fromMessageId: messageId } : {}),
      ...(decisionHref ? { decisionHref } : {}),
      ...(sourceHref ? { sourceHref } : {}),
      ...(task && subject?.kind === 'pr' ? { pr: {
        projectId: task.projectId, number: subject.number, ...(subject.url ? { url: subject.url } : {}),
        routineStatus: prOutcome ? routinePrChipStatus[prOutcome] : null,
      } } : {}),
    })
  }

  const removals = new Map(goal.checklistRemovals?.map((request) => [request.itemId, request]))
  const ids = new Set(items.map((item) => item.id))
  // A derived run can settle or its PR can close while the removal waits for the manager.
  for (const [id, request] of removals) {
    if (request.status === 'completed' || request.kind === 'saved' || ids.has(id) || dismissed[id]) continue
    const linked = tasks.find((task) => request.tasks.some((ref) => task.projectId === ref.projectId && task.runId === ref.runId))
    items.push({
      id, title: request.title, done: request.done,
      ...(linked ? {
        task: { projectId: linked.projectId, runId: linked.runId },
        href: taskHref(linked, scope), linkedTaskState: linked.taskState,
      } : {}),
    })
  }
  return withoutDuplicatePrRows(items, tasks).map((item) => {
    const removal = removals.get(item.id)
    return removal ? { ...item, removal } : item
  })
}

/**
 * A PR that another row already carries as its chip is listed once (spec 2026-12-11 §4): its own
 * `pr:` row goes, unless that row is still open while every row carrying it is done.
 */
function withoutDuplicatePrRows(items: WhatsLeftItem[], tasks: readonly GoalTask[]): WhatsLeftItem[] {
  const taskKey = (ref: { projectId: string; runId: string }) => `${ref.projectId}/${ref.runId}`
  const prOfTask = new Map(tasks.flatMap((task) => task.prNumber === undefined ? [] : [[taskKey(task), prKey({ projectId: task.projectId, number: task.prNumber })] as const]))
  const carriedOpen = new Set<string>()
  const carried = new Set<string>()
  const carry = (key: string | undefined, item: WhatsLeftItem) => {
    if (!key) return
    carried.add(key)
    if (!item.done) carriedOpen.add(key)
  }
  const byId = new Map(items.map((item) => [item.id, item]))
  for (const item of items) {
    if (item.id.startsWith('pr:')) continue
    if (item.pr) carry(prKey(item.pr), item)
    for (const pr of item.work?.prs ?? []) carry(prKey(pr), item)
    if (item.task) carry(prOfTask.get(taskKey(item.task)), item)
    if (item.work?.worker) carry(prOfTask.get(taskKey(item.work.worker)), item)
  }
  // A goal task that works on a listed item shows its PR on that item's row.
  for (const task of tasks) {
    if (task.prNumber === undefined) continue
    for (const entry of task.items ?? []) {
      const item = byId.get(entry.id)
      if (item) carry(prOfTask.get(taskKey(task)), item)
    }
  }
  return items.filter((item) => {
    if (!item.id.startsWith('pr:') || !item.pr) return true
    const key = prKey(item.pr)
    return !(carriedOpen.has(key) || (item.done && carried.has(key)))
  })
}

/** A goal-level checklist patch; `mine` stays out, so the server keeps its stored items (their own routes write them). */
export function emptyChecklist(current?: GoalChecklist): GoalChecklist {
  return {
    ...(current?.ticked ? { ticked: { ...current.ticked } } : {}),
    ...(current?.dismissed ? { dismissed: { ...current.dismissed } } : {}),
    ...(current?.gaps ? { gaps: [...current.gaps] } : {}),
  }
}

/** A recurring or routine goal: it keeps running, so its Mark done lives in the ⋯ menu (item-e188be). */
export function isRoutineGoal(goal: Pick<GoalSummary, 'kind' | 'routineCount' | 'routineItems'>): boolean {
  return goal.kind === 'ongoing' || goal.routineCount > 0 || !!goal.routineItems?.length
}

/**
 * Header control for open goals: `Mark goal as done` (primary when nothing is left) and
 * the open count, a shortcut to the checklist at the top of the goal sidebar (`GoalChecklistSection`).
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
  const routine = isRoutineGoal(goal)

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
      {/* Quick tasks is the workspace's pinned catch-all: never done (item-3ce5f2). */}
      {isQuickTasksGoal(goal) || routine ? null : (
        <Button
          variant={openCount === 0 ? 'primary' : 'ghost'}
          size="sm"
          data-slot="goal-mark-done"
          title="Mark goal as done"
          disabled={markingDone}
          onClick={() => onMarkDone(openCount > 0 ? openItems.map((item) => item.title) : undefined)}
        >
          <CheckIcon aria-hidden="true" />
          {/* A narrow window keeps the header one row: the label folds to the icon (item-937413). */}
          <span className="max-lg:sr-only">Mark goal as done</span>
        </Button>
      )}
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
        {/* A caught-up routine goal says when it runs next instead (item-e188be). */}
        <span className="tabular-nums">{openCount > 0 ? `${openCount} left` : routine ? caughtUpLine(goal.nextRoutineRunAt) : 'Nothing left'}</span>
      </Button>
    </div>
  )
}
