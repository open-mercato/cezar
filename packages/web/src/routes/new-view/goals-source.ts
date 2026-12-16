import { useMemo } from 'react'

import { useGoals } from '@/api/goals'
import type { GoalColor, GoalSummary } from '@open-mercato/cezar-api-client'

import { goalSidebarAttention, useWorkspaceGoalActions } from './goal-attention'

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
  hasOpenCard: boolean
  attentionReason: string | null
  unread: boolean
  /** A task runs (or is queued) or the workspace chat is on a turn for it: the title shimmers. */
  working?: boolean
}

/** Work is in progress on an open goal: a task queued or running, or a manager turn for it.
 *  Waiting-on-you tasks do not count; a done goal never works. */
export function goalIsWorking(goal: Pick<GoalSummary, 'id' | 'status' | 'activeTaskCount'>, workingGoalIds: readonly string[] | undefined): boolean {
  if (goal.status === 'done') return false
  return (goal.activeTaskCount ?? 0) > 0 || Boolean(workingGoalIds?.includes(goal.id))
}

export interface WorkspaceGoals {
  goals: readonly ShellGoal[]
  /** False until the goal list answered: pages say "loading" or nothing rather than "no goals". */
  available: boolean
}

export function useWorkspaceGoals(workspaceId: string | null, showAttention = false, workingGoalIds?: readonly string[]): WorkspaceGoals {
  const query = useGoals(workspaceId ?? undefined)
  const data = query.data
  const actions = useWorkspaceGoalActions(workspaceId, showAttention ? data?.goals : undefined)
  return useMemo(
    () => ({
      available: data !== undefined,
      goals: (data?.goals ?? []).map((goal) => ({
        id: goal.id,
        title: goal.title,
        kind: goal.kind === 'ongoing' ? 'recurring' : 'one-off',
        ...(goal.color ? { color: goal.color } : {}),
        done: goal.status === 'done',
        ...goalSidebarAttention(showAttention ? goal.attention : undefined, actions.get(goal.id) ?? []),
        unread: goal.attention?.unread ?? false,
        ...(goalIsWorking(goal, workingGoalIds) ? { working: true } : {}),
      })),
    }),
    [actions, data, showAttention, workingGoalIds],
  )
}
