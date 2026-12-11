/**
 * The phone bar's middle tab (spec 2026-12-04-phone-bottom-nav, Variant B): Tasks, a Running /
 * Queued switch across workspaces, or inside a goal "Checklist N", that goal's checklist.
 */
import { sortGoalChecklistItems, type GoalSummary, type GoalTaskEntry, type ManagerSummary, type RunIndexEntry, type RunsIndexResponse } from '@open-mercato/cezar-api-client'

import { taskState, type TaskState } from '@/lib/task-state'

import { dueFirst } from './goal/goal-checklist-order'
import { goalPath, NEW_VIEW_TASKS } from './paths'
import { checklistTasksOf, goalTodoItems, todoHref, todoNeedsYou, type TodoRow } from './todos-model'
import { placeOf, placeTasks, type TaskPlace, type WorkspaceIndex } from './workspace-index'

/** The Tasks tab's URL. `/w/tasks` stays the full list the page links to ("All tasks"). */
export const NEW_VIEW_PHONE_TASKS = '/w/running'
/** `?show=queued` keeps the Queued switch across a reload and a back. */
export const PHONE_TASKS_SHOW_PARAM = 'show'
export type PhoneTasksShow = 'running' | 'queued'

/** A goal's Checklist page, the middle tab while that goal is the bar's context. */
export const goalTodoPath = (workspaceId: string, goalId: string) => `${goalPath(workspaceId, goalId)}/todo`
export const phoneTasksPath = (show: PhoneTasksShow = 'running') =>
  show === 'queued' ? `${NEW_VIEW_PHONE_TASKS}?${PHONE_TASKS_SHOW_PARAM}=queued` : NEW_VIEW_PHONE_TASKS

export interface LiveTaskRow {
  run: RunIndexEntry
  state: Extract<TaskState, 'in_progress' | 'queued'>
  place: TaskPlace
}

type Index = Pick<WorkspaceIndex, 'workspaces' | 'goals' | 'checklistTasks'>

/** Running is the one rule's `in_progress`; queued waits for a slot. Newest move first, archived out. */
export function liveTasks(runs: readonly RunIndexEntry[], index: Index): { running: LiveTaskRow[]; queued: LiveTaskRow[] } {
  const live = runs.filter((run) => !run.archived)
  const places = placeTasks(live, index)
  const running: LiveTaskRow[] = []
  const queued: LiveTaskRow[] = []
  for (const run of [...live].sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))) {
    const state = taskState(run)
    if (state !== 'in_progress' && state !== 'queued') continue
    const row = { run, state, place: placeOf(places, run.projectId, run.id) }
    ;(state === 'in_progress' ? running : queued).push(row)
  }
  // A queue starts oldest first, so the next to start leads.
  queued.reverse()
  return { running, queued }
}

/**
 * What a live row does now (prototype B `note`): its step for a running task, "Running checks" on a
 * check step; a queued task waits for a slot, with the count while every slot is taken.
 */
export function liveTaskNote(row: Pick<LiveTaskRow, 'run' | 'state'>, slots?: RunsIndexResponse['slots']): string {
  if (row.state === 'queued') {
    return slots && slots.total > 0 && slots.busy >= slots.total ? `Waits for a free slot (${slots.busy} of ${slots.total} busy)` : 'Waits for a free slot'
  }
  if (row.run.activity === 'monitoring') return 'Watching checks'
  const step = row.run.currentStep
  if (step?.kind === 'check') return 'Running checks'
  const name = step && step.total > 1 ? step.name.trim() : ''
  if (name) return `${name[0]!.toUpperCase()}${name.slice(1)}`
  return 'Working'
}

/** The goal card's line: its tasks running, queued and finished (anything else). */
export function goalTaskCounts(runs: readonly RunIndexEntry[], index: Index, workspaceId: string, goalId: string) {
  const live = runs.filter((run) => !run.archived)
  const places = placeTasks(live, index)
  const counts = { running: 0, queued: 0, finished: 0 }
  for (const run of live) {
    const place = placeOf(places, run.projectId, run.id)
    if (place.workspace?.id !== workspaceId || place.goal?.id !== goalId) continue
    const state = taskState(run)
    if (state === 'in_progress') counts.running += 1
    else if (state === 'queued') counts.queued += 1
    else counts.finished += 1
  }
  return counts
}

/** A goal's checklist for its Checklist page: open in the goal's own order, done newest first. */
export function goalTodoRows(workspace: ManagerSummary, goal: GoalSummary, tasks: readonly GoalTaskEntry[] = []): { open: TodoRow[]; done: TodoRow[] } {
  const rows = goalTodoItems(workspace, goal, tasks).filter((item) => !item.closedPrHistory).map((item): TodoRow => ({
    key: `${workspace.id}/${goal.id}/${item.id}`,
    item,
    workspace,
    goal,
    needsYou: todoNeedsYou(item, goal),
    href: todoHref(workspace.id, goal.id, item),
  }))
  const order = goal.checklistOrder
  const open = dueFirst(sortGoalChecklistItems(rows.filter((row) => !row.item.done).map((row) => ({ ...row.item, row })), order), order).map((entry) => entry.row)
  const done = rows.filter((row) => row.item.done).sort((a, b) => (b.item.doneAt ?? '').localeCompare(a.item.doneAt ?? ''))
  return { open, done }
}

/** The "N" in "Checklist N": the goal's open items, the same rows its Checklist page lists. */
export function goalOpenCount(workspace: ManagerSummary, goal: GoalSummary, tasks: readonly GoalTaskEntry[] = []): number {
  return goalTodoRows(workspace, goal, tasks).open.length
}

export interface PhoneTasksTab {
  label: 'Tasks' | 'Checklist'
  /** Running tasks, or the goal's open items; the bar hides a 0. */
  count: number
  to: string
}

/**
 * What the bar's middle tab says and opens. `goal` is the bar's goal context (the goal the
 * Workspaces tab stands in); without one it is Tasks with the running count.
 */
export function phoneTasksTab(
  index: Index,
  runs: readonly RunIndexEntry[],
  goal?: { workspaceId: string; goalId: string } | null,
): PhoneTasksTab {
  const workspace = goal ? index.workspaces.find((candidate) => candidate.id === goal.workspaceId) : undefined
  const summary = workspace && goal ? index.goals.get(workspace.id)?.find((candidate) => candidate.id === goal.goalId) : undefined
  if (workspace && summary) return { label: 'Checklist', count: goalOpenCount(workspace, summary, checklistTasksOf(index, workspace.id, summary.id)), to: goalTodoPath(workspace.id, summary.id) }
  return { label: 'Tasks', count: liveTasks(runs, index).running.length, to: NEW_VIEW_TASKS }
}
