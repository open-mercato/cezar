import { CheckIcon } from 'lucide-react'
import { useMemo } from 'react'

import type { GoalChecklist } from '@/api/goals'
import { Button } from '@/components/ui/button'
import { taskStateText } from '@/lib/task-state'
import { cn } from '@/lib/utils'
import { goalChecklistFinalRole, goalChecklistTitle, goalPrChecklistTitle, isQuickTasksGoal, routineItemNeedsYou, type GoalItemRemoval, type GoalChecklistFinalRole, type GoalItemWork, type GoalRoutineItem, type ReferenceStatus, type TaskState } from '@open-mercato/cezar-api-client'

import { goalDecisionPath, goalPath, goalTaskPath } from '../paths'
import type { GoalSummary, GoalTask } from './goal-data'
import type { GoalRoutineState } from './goal-routine-model'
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
  const taskKey = (ref: { projectId: string; runId: string }) => `${ref.projectId}/${ref.runId}`
  const tasksByKey = new Map(tasks.map((task) => [taskKey(task), task]))

  // Track which tasks and PRs are already represented by checklist items so derived PR/task rows
  // never duplicate an existing item. Only an item whose linked run can implement the PR (not a
  // review/verify run or a goal-pr child) takes over a `pr:<project>#<n>` row.
  const reviewTitleRe = /^(re-?)?review\b/i
  const isReviewTask = (task: Pick<GoalTask, 'workflow' | 'title'>) =>
    /review|assess-impact/i.test(task.workflow) || reviewTitleRe.test(task.title.trim())
  const openMineByTask = new Map<string, string[]>()
  const openMineByPr = new Map<string, string[]>()
  const allMineTasks = new Set<string>()
  const allEligibleMineTasks = new Set<string>()
  const allEligibleMinePrs = new Set<string>()
  const landedMinePrs = new Set<string>()
  const addId = (map: Map<string, string[]>, key: string, id: string) => {
    const list = map.get(key)
    if (list) list.push(id)
    else map.set(key, [id])
  }
  for (const mine of checklist?.mine ?? []) {
    if (dismissed[mine.id]) continue
    const work = goal.itemWork?.[mine.id]
    const linked = mine.task ? tasksByKey.get(taskKey(mine.task)) : undefined
    if (mine.task) allMineTasks.add(taskKey(mine.task))
    const gate = goalChecklistFinalRole(mine)
    const canImplement = mine.task !== undefined && (
      linked ? !isReviewTask(linked) : !work?.worker || !reviewTitleRe.test(work.worker.title.trim())
    )
    const eligible = gate !== 'review' && gate !== 'verify' && mine.doneBy !== 'goal-pr' && !mine.fixedIn && canImplement
    if (!eligible) continue
    const isDispatchedChild = Boolean(linked?.viaItem && linked.leadRunId)
    const minePrKeys = new Set<string>()
    if (!isDispatchedChild) {
      for (const pr of work?.prs ?? []) minePrKeys.add(prKey(pr))
      if (linked?.prNumber !== undefined && !linked.viaItem) minePrKeys.add(`${linked.projectId}#${linked.prNumber}`)
    }
    const key = taskKey(mine.task!)
    allEligibleMineTasks.add(key)
    if (!mine.done) addId(openMineByTask, key, mine.id)
    for (const pr of minePrKeys) {
      allEligibleMinePrs.add(pr)
      if (!mine.done) addId(openMineByPr, pr, mine.id)
      if (mine.done && mine.doneBy === 'landed') landedMinePrs.add(pr)
    }
  }
  const openRoutineTasks = new Set<string>()
  const openRoutinePrs = new Set<string>()
  const allRoutineTasks = new Set<string>()
  const allRoutinePrs = new Set<string>()
  for (const routine of goal.routineItems ?? []) {
    if (dismissed[routine.id]) continue
    const done = routine.state === 'done' || ticked[routine.id] === true
    if (routine.task) {
      const key = taskKey(routine.task)
      allRoutineTasks.add(key)
      if (!done) openRoutineTasks.add(key)
      if (routine.subject?.kind === 'pr') {
        const pr = `${routine.task.projectId}#${routine.subject.number}`
        allRoutinePrs.add(pr)
        if (!done) openRoutinePrs.add(pr)
      }
    }
  }
  const gapTasks = new Set(
    (checklist?.gaps ?? []).flatMap((gap) => (!dismissed[`gap:${gap.id}`] && gap.taskRef ? [taskKey(gap.taskRef)] : [])),
  )

  // 1. Pull requests (grouped by project#prNumber). A task reached only through an item is that item's line.
  // When an open item already links the task or carries the PR chip, attach the PR & merge-gate info
  // to that item instead of adding a duplicate `pr:<project>#<n>` row.
  const mergedPrs = new Set<string>(landedMinePrs)
  for (const task of tasks) {
    if (task.prNumber !== undefined && task.prStatus === 'merged') mergedPrs.add(`${task.projectId}#${task.prNumber}`)
  }
  const attachedPr = new Map<string, { pr: ItemPr; mergeLink?: string; sub?: string; linkedTaskState?: TaskState }>()
  const groups = groupCodeChanges(tasks.filter((task) => !task.viaItem && !task.viaRoutine), mergeLinks, prStatuses)
  for (const group of groups) {
    const id = `pr:${group.key}`
    if (dismissed[id]) continue
    const forgeStatus = group.prStatus ?? (mergedPrs.has(group.key) ? 'merged' : undefined)
    const ended = forgeStatus === 'merged' || forgeStatus === 'closed'
    const endedAt = ended
      ? (group.tasks.find((task) => task.prStatus === forgeStatus && task.prEndedAt)?.prEndedAt
        ?? tasks.find((task) => task.projectId === group.projectId && task.prNumber === group.prNumber && task.prStatus === forgeStatus && task.prEndedAt)?.prEndedAt)
      : undefined
    // Closed PRs are history when verified. They never add an open checklist item.
    if (forgeStatus === 'closed' && (ticked[id] === false || (!endedAt && ticked[id] !== true))) continue
    const done = ticked[id] ?? ended
    const doneAt = done ? ticked[id] === true ? tickedAt[id] : endedAt : undefined
    const sub = group.mergeLink && (!forgeStatus || forgeStatus === 'ready')
      ? 'Ready to merge · in the chat'
      : forgeStatus ? PR_STATUS_SUB[forgeStatus] ?? 'Open pull request' : 'Pull request status unavailable'
    const prRef: ItemPr = { projectId: group.projectId, number: group.prNumber, ...(group.prUrl ? { url: group.prUrl } : {}) }
    const matchedOpenMine = new Set<string>([
      ...(openMineByPr.get(group.key) ?? []),
      ...group.tasks.flatMap((task) => openMineByTask.get(taskKey(task)) ?? []),
    ])
    if (matchedOpenMine.size > 0) {
      for (const mineId of matchedOpenMine) {
        if (!attachedPr.has(mineId)) {
          attachedPr.set(mineId, {
            pr: prRef,
            ...(group.mergeLink ? { mergeLink: group.mergeLink } : {}),
            ...(group.mergeLink && (!forgeStatus || forgeStatus === 'ready') ? { sub } : {}),
            linkedTaskState: group.state,
          })
        }
      }
      continue
    }
    if (openRoutinePrs.has(group.key) || group.tasks.some((task) => openRoutineTasks.has(taskKey(task)))) continue
    if (done && (allEligibleMinePrs.has(group.key) || group.tasks.some((task) => allEligibleMineTasks.has(taskKey(task))) || allRoutinePrs.has(group.key))) continue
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
      pr: prRef,
    })
  }

  // 2. Non-PR live or failed tasks; one a checklist item, gap or routine waits on shows there instead.
  const covered = new Set([...allMineTasks, ...gapTasks, ...allRoutineTasks])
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
    const attached = attachedPr.get(mine.id)
    const doneAt = mine.done ? mine.doneAt ?? mine.fixedIn?.at : undefined
    items.push({
      id: mine.id,
      title: mine.title,
      done: mine.done,
      ...(doneAt ? { doneAt } : {}),
      finalRole: attached ? 'merge' : goalChecklistFinalRole(mine),
      ...(mine.doneBy ? { doneBy: mine.doneBy } : {}),
      ...(work ? { work } : {}),
      ...(attached ? {
        pr: attached.pr,
        ...(attached.mergeLink ? { href: attached.mergeLink } : {}),
        ...(attached.sub ? { sub: attached.sub, decisionHref: attached.mergeLink } : {}),
        ...(!work && attached.linkedTaskState ? { linkedTaskState: attached.linkedTaskState } : {}),
      } : {}),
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

  // A PR row that only mirrors a PR another open item already carries adds nothing (item-4a914d).
  // Only a routine's PR row: a goal task's PR row is the merge step (#2774), and a row waiting
  // on the user's decision is its own work.
  const isPrMirror = (item: WhatsLeftItem) => item.routine !== undefined && !item.done && item.id.startsWith('pr:') && item.pr !== undefined
    && !item.decisionHref && !routineItemNeedsYou(item.routine) && item.routine.state !== 'failed'
  const carriedPrs = new Set(items.flatMap((item) => item.done || isPrMirror(item)
    ? []
    : [...(item.pr ? [item.pr] : []), ...(item.work?.prs ?? [])].map(prKey)))
  const uniqueItems: WhatsLeftItem[] = []
  const seenIds = new Set<string>()
  for (const item of items) {
    if (seenIds.has(item.id) || (isPrMirror(item) && carriedPrs.has(prKey(item.pr!)))) continue
    seenIds.add(item.id)
    uniqueItems.push(item)
  }

  const removals = new Map(goal.checklistRemovals?.map((request) => [request.itemId, request]))
  // A derived run can settle or its PR can close while the removal waits for the manager.
  for (const [id, request] of removals) {
    if (request.status === 'completed' || request.kind === 'saved' || seenIds.has(id) || dismissed[id]) continue
    const linked = tasks.find((task) => request.tasks.some((ref) => task.projectId === ref.projectId && task.runId === ref.runId))
    seenIds.add(id)
    uniqueItems.push({
      id, title: request.title, done: request.done,
      ...(linked ? {
        task: { projectId: linked.projectId, runId: linked.runId },
        href: taskHref(linked, scope), linkedTaskState: linked.taskState,
      } : {}),
    })
  }
  return uniqueItems.map((item) => {
    const removal = removals.get(item.id)
    return removal ? { ...item, removal } : item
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

const ROUTINE_TONE = { good: 'text-success-strong', ask: 'text-pending-strong', bad: 'text-danger-strong', idle: 'text-muted-foreground' } as const

/** "at 14:00", "tomorrow at 14:00", "Fri at 14:00". */
function nextRunWhen(nextRunAt: string | undefined, now: Date): string | undefined {
  const at = nextRunAt ? new Date(nextRunAt) : undefined
  if (!at || !Number.isFinite(at.getTime())) return undefined
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const sameDay = at.toDateString() === now.toDateString()
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toDateString() === at.toDateString()
  const day = sameDay || at.getTime() < now.getTime() ? '' : tomorrow ? 'tomorrow ' : `${at.toLocaleDateString([], { weekday: 'short' })} `
  return `${day}at ${time}`
}

/** "All caught up · next run at 09:00" (item-e188be): plain words for a routine goal with nothing left for the user. */
export function caughtUpLine(nextRunAt: string | undefined, now: Date = new Date()): string {
  const when = nextRunWhen(nextRunAt, now)
  return when ? `All caught up · next run ${when}` : 'All caught up'
}

/** "Next run at 14:00" for a routine goal whose checklist is still empty: nothing to be caught up on yet. */
export function nextRunLine(nextRunAt: string | undefined, now: Date = new Date()): string | undefined {
  const when = nextRunWhen(nextRunAt, now)
  return when ? `Next run ${when}` : undefined
}

/**
 * A routine goal's header when nothing is left: what its routine is doing, never "All caught up"
 * while it waits for approval or before its first follow-up (design variant C).
 */
export function routineHeaderLine(status: GoalRoutineState | null, nextRunAt: string | undefined, emptyChecklist: boolean, now: Date = new Date()): { text: string; tone: keyof typeof ROUTINE_TONE } {
  if (status === 'pending') return { text: 'Routine waiting for approval', tone: 'ask' }
  if (status === 'failed') return { text: 'Last run failed', tone: 'bad' }
  if (status === 'inactive') return { text: 'Workspace inactive', tone: 'idle' }
  if (status === 'paused') return { text: 'Routine paused', tone: 'idle' }
  if (emptyChecklist) return { text: nextRunLine(nextRunAt, now) ?? ROUTINE_EMPTY_CHECKLIST, tone: 'idle' }
  return { text: caughtUpLine(nextRunAt, now), tone: 'good' }
}

/** A routine goal's empty checklist: its runs fill it, so "All caught up" would claim too much. */
export const ROUTINE_EMPTY_CHECKLIST = 'Runs add their follow-ups here'

/** A goal one or more routines serve; a recurring goal without one has no runs to fill its checklist. */
export function hasRoutines(goal: Pick<GoalSummary, 'routineCount' | 'routineItems'>): boolean {
  return goal.routineCount > 0 || !!goal.routineItems?.length
}

/** A recurring or routine goal: it keeps running, so its Mark done lives in the ⋯ menu (item-e188be). */
export function isRoutineGoal(goal: Pick<GoalSummary, 'kind' | 'routineCount' | 'routineItems'>): boolean {
  return goal.kind === 'ongoing' || hasRoutines(goal)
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
  routineStatus = null,
}: {
  goal: GoalSummary
  /** All of the goal's routines in one word (`goalRoutineStatus`); null before they load. */
  routineStatus?: GoalRoutineState | null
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
  const allItems = useMemo(
    () => deriveWhatsLeftItems(goal, tasks, mergeLinks, undefined, prStatuses),
    [goal, tasks, mergeLinks, prStatuses],
  )
  const openItems = useMemo(() => allItems.filter((item) => !item.done), [allItems])
  const openCount = openItems.length
  const routine = isRoutineGoal(goal)
  const routineLine = routine ? routineHeaderLine(routineStatus, goal.nextRoutineRunAt, allItems.length === 0 && hasRoutines(goal)) : undefined

  if (phone) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={openCount === 0 ? `${routineLine?.text ?? 'Nothing left'} · open the checklist` : `${openCount} left before goal is done · open the checklist`}
        aria-controls="goal-checklist"
        data-slot="goal-whats-left-trigger"
        className="relative"
        onClick={onShowChecklist}
      >
        <CheckIcon className={cn('size-4', openCount === 0 && (routineLine?.tone === 'ask' || routineLine?.tone === 'bad' ? ROUTINE_TONE[routineLine.tone] : 'text-success-strong'))} aria-hidden="true" />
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
        className={cn('px-2 text-meta', openCount > 0 ? 'text-muted-foreground' : routineLine ? ROUTINE_TONE[routineLine.tone] : 'text-success-strong')}
        onClick={onShowChecklist}
      >
        {/* A caught-up routine goal says when it runs next instead (item-e188be). */}
        <span className="tabular-nums">{openCount > 0 ? `${openCount} left` : routineLine?.text ?? 'Nothing left'}</span>
      </Button>
    </div>
  )
}
