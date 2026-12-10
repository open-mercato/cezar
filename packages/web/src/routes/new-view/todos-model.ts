/**
 * The phone's To-dos tab (spec 2026-12-04-phone-bottom-nav, Variant B): every goal's checklist
 * across workspaces, grouped by workspace then goal, with Done as the last 7 days by day.
 */
import { sortGoalChecklistItems, type GoalSummary, type GoalTaskEntry, type ManagerSummary, type ReferenceStatus } from '@open-mercato/cezar-api-client'

import { dueFirst } from './goal/goal-checklist-order'
import { deriveWhatsLeftItems, type WhatsLeftItem } from './goal/goal-whats-left'
import { goalPath } from './paths'
import type { WorkspaceIndex } from './workspace-index'

/** The old Needs you URL; it redirects to For you (item-a18b49). */
export const NEW_VIEW_TODOS = '/w/todos'
/** `?show=done` keeps the Done switch across a reload and a back. */
export const TODOS_SHOW_PARAM = 'show'
export const DONE_WINDOW_DAYS = 7

export interface TodoRow {
  key: string
  item: WhatsLeftItem
  workspace: ManagerSummary
  goal: GoalSummary
  needsYou: boolean
  href: string
}

export interface TodoGoalGroup {
  goal: GoalSummary
  open: number
  done: number
  rows: TodoRow[]
}

export interface TodoWorkspaceGroup {
  workspace: ManagerSummary
  open: number
  done: number
  /** Only goals with open items; empty when every item is done (the "all done" header). */
  goals: TodoGoalGroup[]
}

export interface TodoDay {
  key: string
  at: Date
  rows: TodoRow[]
}

interface TodoIndex extends Pick<WorkspaceIndex, 'checklistTasks'> {
  workspaces: readonly ManagerSummary[]
  goals: ReadonlyMap<string, readonly GoalSummary[]>
}

/**
 * A goal's checklist rows, as its page derives them: its own items, gaps, routine rows, and the PR
 * and live-task rows of `tasks` (the goal list's `checklistTasks`, read with their own PR states).
 */
export function goalTodoItems(workspace: Pick<ManagerSummary, 'id'>, goal: GoalSummary, tasks: readonly GoalTaskEntry[] = []): WhatsLeftItem[] {
  const prStatuses = new Map<string, ReferenceStatus>()
  for (const task of tasks) if (task.prNumber !== undefined && task.prStatus) prStatuses.set(`${task.projectId}#${task.prNumber}`, task.prStatus) // `goalPrKey`
  return deriveWhatsLeftItems(goal, tasks, undefined, { workspaceId: workspace.id, goalId: goal.id }, prStatuses)
}

/** One goal's checklist tasks from the index (the goal list's `checklistTasks`); none on an older server. */
export function checklistTasksOf(index: Pick<WorkspaceIndex, 'checklistTasks'>, workspaceId: string, goalId: string): readonly GoalTaskEntry[] {
  return index.checklistTasks?.get(workspaceId)?.[goalId] ?? []
}

/** Bold rule: an open item waiting on the user's answer, approval or reply. */
export function todoNeedsYou(item: WhatsLeftItem, goal: Pick<GoalSummary, 'attention'>): boolean {
  if (item.done) return false
  if (item.work?.state === 'waiting') return true
  if (item.routine && (item.routine.state === 'awaiting-you' || item.routine.decision)) return true
  // A routine's declared action with no one else named is the user's to do (item-226b11).
  if (item.routine?.evidence !== undefined && item.routine.state === 'open' && !item.routine.task && !item.routine.owner) return true
  if (item.linkedTaskState === 'waiting_on_you') return true
  const attention = goal.attention
  if (item.fromMessageId && attention) {
    const open = attention.openCards?.messageIds ?? attention.decisions.map((card) => card.messageId)
    if (open.includes(item.fromMessageId)) return true
  }
  return false
}

/** Where a row opens: the goal with that item selected (its Done list for a done item). */
export function todoHref(workspaceId: string, goalId: string, item: WhatsLeftItem): string {
  if (!item.mine) return item.decisionHref ?? item.href ?? item.sourceHref ?? goalPath(workspaceId, goalId)
  const focus = `item=${encodeURIComponent(item.id)}`
  return `${goalPath(workspaceId, goalId)}?${item.done ? `checklist=done&${focus}` : focus}`
}

function rowsOf(index: TodoIndex) {
  return index.workspaces.map((workspace) => ({
    workspace,
    goals: (index.goals.get(workspace.id) ?? []).map((goal) => {
      const rows = goalTodoItems(workspace, goal, checklistTasksOf(index, workspace.id, goal.id)).map((item): TodoRow => ({
        key: `${workspace.id}/${goal.id}/${item.id}`,
        item,
        workspace,
        goal,
        needsYou: todoNeedsYou(item, goal),
        href: todoHref(workspace.id, goal.id, item),
      }))
      return { goal, rows }
    }),
  }))
}

/** Open: workspace, then goal, in the goal's own checklist order. A done goal's leftovers stay out. */
export function openTodoGroups(index: TodoIndex): TodoWorkspaceGroup[] {
  return rowsOf(index).flatMap(({ workspace, goals }) => {
    let open = 0
    let done = 0
    const groups: TodoGoalGroup[] = []
    for (const { goal, rows } of goals) {
      const doneCount = rows.filter((row) => row.item.done).length
      done += doneCount
      if (goal.status === 'done') continue
      const openRows = rows.filter((row) => !row.item.done)
      open += openRows.length
      if (!openRows.length) continue
      const order = goal.checklistOrder
      const sorted = dueFirst(sortGoalChecklistItems(openRows.map((row) => ({ ...row.item, row })), order), order).map((entry) => entry.row)
      groups.push({ goal, open: openRows.length, done: doneCount, rows: sorted })
    }
    return open || done ? [{ workspace, open, done, goals: groups }] : []
  })
}

const startOfDay = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate())

/** Done: items ticked today or in the six days before it, newest day first. Undated ticks stay out. */
export function doneTodoDays(index: TodoIndex, now: Date = new Date()): TodoDay[] {
  const today = startOfDay(now)
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DONE_WINDOW_DAYS - 1)).getTime()
  const dated = rowsOf(index)
    .flatMap(({ goals }) => goals.flatMap(({ rows }) => rows))
    .flatMap((row) => {
      if (!row.item.done || row.item.closedPrHistory) return []
      const time = Date.parse(row.item.doneAt ?? '')
      return Number.isFinite(time) && time >= since && time <= now.getTime() ? [{ row, time }] : []
    })
    .sort((a, b) => b.time - a.time)
  const days = new Map<string, TodoDay>()
  for (const { row, time } of dated) {
    const at = startOfDay(new Date(time))
    const key = at.toDateString()
    const day = days.get(key) ?? { key, at, rows: [] }
    day.rows.push(row)
    days.set(key, day)
  }
  return [...days.values()]
}

/** The bar's To-dos count: every open item the tab lists. */
export function openTodoCount(groups: readonly TodoWorkspaceGroup[]): number {
  return groups.reduce((sum, group) => sum + group.open, 0)
}
