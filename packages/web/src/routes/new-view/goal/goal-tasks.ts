import { createContext, useMemo } from 'react'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import { useReferenceStatuses } from '@/api/queries'

import type { GoalSummary, GoalTask } from './goal-data'

/** `project#pr`, the key both the rail's groups and the header's checklist use. */
export const goalPrKey = (task: Pick<GoalTask, 'projectId' | 'prNumber'>) => `${task.projectId}#${task.prNumber}`
export const isEndedGoalPr = (status: ReferenceStatus | undefined) => status === 'merged' || status === 'closed'

/** The goal's tasks as the page shows them everywhere, and the forge statuses they were read against. */
export interface GoalTasksView {
  tasks: GoalTask[]
  prStatuses: ReadonlyMap<string, ReferenceStatus>
}

/**
 * A task whose pull request the forge already reports merged or closed reads done, as the server's
 * rule does once it stamps the end (`supersedingPrEnd`): a stale wait or failure on landed work asks
 * nothing. Queued and running tasks keep their state.
 */
export function withForgeStates(tasks: readonly GoalTask[], prStatuses: ReadonlyMap<string, ReferenceStatus>): GoalTask[] {
  return tasks.map((task) => {
    if (task.prNumber === undefined) return task
    const prStatus = task.prStatus === 'merged' ? 'merged' : prStatuses.get(goalPrKey(task)) ?? task.prStatus
    const taskState = isEndedGoalPr(prStatus) && (task.taskState === 'waiting_on_you' || task.taskState === 'failed') ? 'done' : task.taskState
    if (!prStatus || (prStatus === task.prStatus && taskState === task.taskState)) return task
    // The server's end date identifies its state. A newer state still needs its own date.
    const { prEndedAt, ...rest } = task
    return { ...rest, prStatus, taskState, ...(prStatus === task.prStatus && prEndedAt ? { prEndedAt } : {}) }
  })
}

/**
 * The one source the goal page reads its tasks from: the rail, the full list and the header's
 * "N left" all get these, so the header can never say "Nothing left" beside a rail of waits.
 */
export function useGoalTasks(tasks: readonly GoalTask[]): GoalTasksView {
  const requests = useMemo(
    () => tasks.flatMap((task) => (task.prNumber !== undefined && task.prStatus !== 'merged' ? [{ projectId: task.projectId, kind: 'PR' as const, number: task.prNumber }] : [])),
    [tasks],
  )
  const lookup = useReferenceStatuses(requests)
  const prStatuses = useMemo(() => {
    const map = new Map<string, ReferenceStatus>()
    for (const task of tasks) {
      if (task.prNumber === undefined) continue
      const entry = lookup({ projectId: task.projectId, kind: 'PR', number: task.prNumber })
      const key = goalPrKey(task)
      if (task.prStatus === 'merged') map.set(key, 'merged')
      else if (entry?.status && map.get(key) !== 'merged') map.set(key, entry.status)
      else if (task.prStatus && !map.has(key)) map.set(key, task.prStatus)
    }
    return map
  }, [tasks, lookup])
  return useMemo(() => ({ tasks: withForgeStates(tasks, prStatuses), prStatuses }), [tasks, prStatuses])
}

/** A checklist item's own task: a stored item's `task`, or a gap's started task. */
export type ItemTaskRef = { projectId: string; runId: string }

/** The refs of every item still on the checklist (dismissed ones are gone from it). */
export function checklistTaskRefs(goal: Pick<GoalSummary, 'checklist'>): ItemTaskRef[] {
  const dismissed = goal.checklist?.dismissed ?? {}
  return [
    ...(goal.checklist?.mine ?? []).flatMap((item) => (item.task && !dismissed[item.id] ? [item.task] : [])),
    ...(goal.checklist?.gaps ?? []).flatMap((gap) => (gap.taskRef && !dismissed[`gap:${gap.id}`] ? [gap.taskRef] : [])),
  ]
}

/**
 * Whether a task belongs under a checklist item instead of the sidebar's "Other tasks": it is an item's
 * task, works on an item, was reached only through one (`viaItem`), or an item's task dispatched it.
 */
export function isItemLinkedTask(task: GoalTask, refs: readonly ItemTaskRef[]): boolean {
  if (task.viaItem || task.items?.length) return true
  return refs.some((ref) => ref.projectId === task.projectId && (ref.runId === task.runId || ref.runId === task.leadRunId))
}

/** The forge statuses of the page's one task source, so every PR chip on the page says merged or closed. */
export const GoalPrStatusesContext = createContext<ReadonlyMap<string, ReferenceStatus>>(new Map())
