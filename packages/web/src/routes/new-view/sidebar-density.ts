import type { ManagerSummary } from '@open-mercato/cezar-api-client'

/** Roomy rows by default; compact past these counts, judged per list (prototype `SIDE_DENSE`, 8fb7ba877). */
export const SIDEBAR_DENSE = { workspaces: 8, rows: 10 } as const

/**
 * Goal / Done / Routines rows under a workspace: comfortable click targets (36-40px) a few px apart,
 * a little tighter once the list runs long. Literal class strings so Tailwind sees them.
 */
export const SUB_ROW_SIZE = {
  roomy: { height: 38, gap: 4, row: 'min-h-[38px] py-[7px]', list: 'gap-1' },
  dense: { height: 36, gap: 2, row: 'min-h-[36px] py-[6px]', list: 'gap-0.5' },
} as const

export const subRowSize = (dense: boolean) => SUB_ROW_SIZE[dense ? 'dense' : 'roomy']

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
