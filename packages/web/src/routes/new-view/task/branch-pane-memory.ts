import type { TaskPane } from './chat-first-task'

/** Which tool a desktop branch was left on, per task, across visits (item-79b9d1). Notes are a
 *  detour from the ⋯ menu, so leaving on them reopens Changes. Its own module so the goal page's
 *  prefetch can read it without loading the branch pane's chunk. */
const branchPaneKey = (runId: string) => `cez-branch-pane:${runId}`
const REMEMBERED_PANES: readonly TaskPane[] = ['changes', 'commits', 'files', 'app', 'assets', 'sessions']

export function readBranchPane(runId: string): TaskPane | null {
  try {
    const value = localStorage.getItem(branchPaneKey(runId))
    return REMEMBERED_PANES.find((pane) => pane === value) ?? null
  } catch {
    return null
  }
}

export function writeBranchPane(runId: string, pane: TaskPane | null) {
  try {
    if (pane && REMEMBERED_PANES.includes(pane)) localStorage.setItem(branchPaneKey(runId), pane)
    else localStorage.removeItem(branchPaneKey(runId))
  } catch {
    // Private mode or a full quota: the branch opens on Changes next time.
  }
}
