/**
 * What a goal's branches need from the user (the checklist's replacement, item-879fef): one row per
 * branch or PR (`groupGoalBranches`) whose next step is the user's, from `branchNeed` or a task
 * waiting on them.
 */
import type { GoalTaskEntry } from '@open-mercato/cezar-api-client'

import { branchNeed, type BranchNeed } from './goal/goal-branch-action'
import { groupGoalBranches, type GoalBranchRow } from './goal/goal-branch-list'
import type { WorkspaceIndex } from './workspace-index'

export interface BranchNeedingYou {
  row: GoalBranchRow
  /** The task the row opens: a review waiting on the user, else the branch's own task. */
  task: GoalTaskEntry
  need: BranchNeed | 'waiting'
}

/** One goal's tasks from the index (the goal list's `checklistTasks`); none on an older server. */
export function goalTasksOf(index: Pick<WorkspaceIndex, 'checklistTasks'>, workspaceId: string, goalId: string): readonly GoalTaskEntry[] {
  return index.checklistTasks?.get(workspaceId)?.[goalId] ?? []
}

/** The goal's branches whose next step is the user's, newest activity first. */
export function branchesNeedingYou(tasks: readonly GoalTaskEntry[]): BranchNeedingYou[] {
  return groupGoalBranches(tasks).flatMap((row): BranchNeedingYou[] => {
    if (row.task.taskState === 'waiting_on_you') return [{ row, task: row.task, need: 'waiting' }]
    const review = row.reviews.find((task) => task.taskState === 'waiting_on_you')
    if (review) return [{ row, task: review, need: 'waiting' }]
    const need = branchNeed(row.task, {})
    return need ? [{ row, task: row.task, need }] : []
  })
}

/** "2 need you", or nothing when no branch does. */
export const needYouLabel = (count: number): string | undefined => (count > 0 ? `${count} need${count === 1 ? 's' : ''} you` : undefined)
