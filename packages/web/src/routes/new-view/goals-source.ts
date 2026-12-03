import { useMemo } from 'react'

import { useGoals } from '@/api/goals'
import type { GoalColor } from '@open-mercato/cezar-api-client'

/**
 * What the shell needs to know about a workspace's goals: the sidebar's list and the goal header.
 * Read from the data layer's goal list (`GET /workspace/managers/:id/goals`).
 */
export interface ShellGoal {
  id: string
  title: string
  /** One-off goals finish; recurring ones keep going (prototype: target vs repeat icon). */
  kind: 'one-off' | 'recurring'
  /** The goal icon's tint; absent is the default. */
  color?: GoalColor | undefined
  done: boolean
  /** Something in this goal waits on the user: the row reads bold. */
  needsYou: boolean
}

export interface WorkspaceGoals {
  goals: readonly ShellGoal[]
  /** False until the goal list answered: pages say "loading" or nothing rather than "no goals". */
  available: boolean
}

export function useWorkspaceGoals(workspaceId: string | null): WorkspaceGoals {
  const query = useGoals(workspaceId ?? undefined)
  const data = query.data
  return useMemo(
    () => ({
      available: data !== undefined,
      goals: (data?.goals ?? []).map((goal) => ({
        id: goal.id,
        title: goal.title,
        kind: goal.kind === 'ongoing' ? 'recurring' : 'one-off',
        ...(goal.color ? { color: goal.color } : {}),
        done: goal.status === 'done',
        needsYou: goal.waitingTaskCount > 0,
      })),
    }),
    [data],
  )
}
