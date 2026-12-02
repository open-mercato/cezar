import type { ManagerSummary } from '@open-mercato/cezar-api-client'

/** Roomy rows by default; compact past these counts, judged per list (prototype `SIDE_DENSE`, 8fb7ba877). */
export const SIDEBAR_DENSE = { workspaces: 8, rows: 10 } as const

export const denseWorkspaces = (count: number): boolean => count > SIDEBAR_DENSE.workspaces
export const denseRows = (count: number): boolean => count > SIDEBAR_DENSE.rows

/** The row's second line: only what the user wrote as the workspace's purpose, its first line. */
export function workspaceDescription(workspace: Pick<ManagerSummary, 'instructions'>): string | null {
  const line = (workspace.instructions ?? '').split('\n').map((part) => part.trim()).find(Boolean)
  return line ?? null
}

/** The small count beside the name: what still waits on the user (Now's triage when the server sent it). */
export function workspaceNeedsCount(workspace: Pick<ManagerSummary, 'closed' | 'needsYou' | 'pendingActions' | 'pendingQuestions'>): number {
  if (workspace.closed) return 0
  return workspace.needsYou
    ? workspace.needsYou.approvals + workspace.needsYou.questions
    : workspace.pendingActions + workspace.pendingQuestions
}
