/**
 * What a goal's branches need from the user (item-879fef): the shared rule lives in the contract
 * (`branchesNeedingYou`), so the server's For you list and the phone read the same one.
 */
import { branchesNeedingYou, groupGoalBranches, type BranchNeedingYou, type GoalTaskEntry } from '@open-mercato/cezar-api-client'

import { splitClosedBranches } from './goal/goal-branch-list'
import type { WorkspaceIndex } from './workspace-index'

export { branchesNeedingYou, type BranchNeedingYou }

/** One goal's tasks from the index (the goal list's tasks); none on an older server. */
export function goalTasksOf(index: Pick<WorkspaceIndex, 'goalTasks'>, workspaceId: string, goalId: string): readonly GoalTaskEntry[] {
  return index.goalTasks?.get(workspaceId)?.[goalId] ?? []
}

/** "2 need you", or nothing when no branch does. */
export const needYouLabel = (count: number): string | undefined => (count > 0 ? `${count} need${count === 1 ? 's' : ''} you` : undefined)

/** The phone's "Branches N": the panel's open rows, never its folded Closed group, children or empty tasks. */
export function openBranchCount(tasks: readonly GoalTaskEntry[]): number {
  return splitClosedBranches(groupGoalBranches(tasks), new Map(), undefined).live.length
}
