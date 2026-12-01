/**
 * What the shell needs to know about a workspace's goals: the sidebar's list and the goal header.
 * A seam on purpose: the data-layer PR (branch `cez/9cf88e49`, STACK.md) owns goals; until it
 * lands this answers "no goals yet", and swapping in its query is a change to this file only.
 */
export interface ShellGoal {
  id: string
  title: string
  /** One-off goals finish; recurring ones keep going (prototype: target vs repeat icon). */
  kind: 'one-off' | 'recurring'
  done: boolean
  /** Something in this goal waits on the user: the row reads bold. */
  needsYou: boolean
}

export interface WorkspaceGoals {
  goals: readonly ShellGoal[]
  /** False until the server knows about goals at all: pages say so instead of "no goals". */
  available: boolean
}

const NONE: WorkspaceGoals = { goals: [], available: false }

export function useWorkspaceGoals(_workspaceId: string | null): WorkspaceGoals {
  return NONE
}
