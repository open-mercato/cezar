import { createContext, type ReactNode } from 'react'

import type { GoalTask } from '../goal/goal-data'
import type { TaskActivityStore } from '../goal/goal-working-line'

/**
 * Branch mode (item-879fef): the goal page shows a task as its branch beside the goal chat. There
 * is no task chat; its strip carries the tools, and closing it closes the branch.
 */
export interface BranchMode {
  onClose: () => void
  /** The branch's own ⋯ — the same menu as its row in the branch list (item-5a5a86). */
  menu?: ReactNode
  /** Goal coordinates for the branch-level Sessions tab projection. */
  workspaceId?: string | undefined
  goalId?: string | undefined
  /** The goal's single `/workspace/activity` stream; only its readers re-render on a live step. */
  activityFeeds?: TaskActivityStore | undefined
  /** The goal's own summary of the task: the pane draws it at once while the record loads. */
  summary?: GoalTask | undefined
  /** Jump to the goal's chat with this session referenced in the composer. */
  onAskSession?: ((session: { projectId: string; runId: string; title: string }) => void) | undefined
}

export const BranchModeContext = createContext<BranchMode | null>(null)
