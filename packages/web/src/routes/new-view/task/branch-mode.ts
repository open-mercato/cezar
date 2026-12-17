import { createContext, type ReactNode } from 'react'

/**
 * Branch mode (item-879fef): the goal page shows a task as its branch beside the goal chat. There
 * is no task chat; its strip carries the tools, and closing it closes the branch.
 */
export interface BranchMode {
  onClose: () => void
  /** The branch's own ⋯ — the same menu as its row in the branch list (item-5a5a86). */
  menu?: ReactNode
}

export const BranchModeContext = createContext<BranchMode | null>(null)
