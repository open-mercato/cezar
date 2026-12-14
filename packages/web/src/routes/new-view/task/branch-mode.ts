import { createContext } from 'react'

/**
 * Branch mode (item-879fef): the goal page shows a task as its branch beside the goal chat. There
 * is no task chat; a pane is always open, its bar carries the tools, and closing it closes the branch.
 */
export interface BranchMode {
  onClose: () => void
}

export const BranchModeContext = createContext<BranchMode | null>(null)
