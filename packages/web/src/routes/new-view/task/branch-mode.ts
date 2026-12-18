import { createContext, type ReactNode } from 'react'

import type { TaskActivityFeed } from '../goal/goal-working-line'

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
  /** Shared live activity feeds from the goal's single `/workspace/activity` stream. */
  activityFeeds?: Readonly<Record<string, TaskActivityFeed>> | undefined
  /** Jump to the goal's chat with this session referenced in the composer. */
  onAskSession?: ((session: { projectId: string; runId: string; title: string }) => void) | undefined
}

export const BranchModeContext = createContext<BranchMode | null>(null)
