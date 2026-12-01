/**
 * The goal page's reads and writes, over the data layer's client (`@/api/goals`, STACK.md row 1).
 * The page imports nothing else about goals; the polls below stand in until goals have an SSE topic.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import type { ManagerMessagesResponse } from '@open-mercato/cezar-api-client'

import { decideManagerAction, managerKeys } from '@/api/managers'
import type { DecideAction } from '@/routes/manager/manager-approval'

import {
  getGoalDetail,
  goalQueryKeys,
  markGoalDone,
  sendGoalMessage,
  useGoalMessages as useGoalMessagesQuery,
  useGoals,
} from '@/api/goals'

export { TASK_STATE_META, TASK_STATES, type GoalSummary, type GoalTaskEntry as GoalTask, type MergeProposalsMode, type TaskState } from '@/api/goals'

/** Every goal of a workspace. A failed read is `error`, not "goals are unavailable here". */
export function useGoalList(managerId: string) {
  const query = useGoals(managerId)
  return { goals: query.data?.goals ?? [], available: query.data !== undefined, loading: query.isPending, error: query.data === undefined ? query.error : null }
}

/** The goal, its tasks (with the shared task state) and its routines. */
export function useGoalDetail(managerId: string, goalId: string) {
  return useQuery({
    queryKey: goalQueryKeys.detail(managerId, goalId),
    queryFn: ({ signal }) => getGoalDetail(managerId, goalId, { signal }),
    // No SSE topic for goals yet: a slow refresh keeps the task dots honest while the page is open.
    refetchInterval: 15_000,
  })
}

/** The goal's own chat: the user's messages and the manager's goal-scoped replies, kept live by
 *  the `manager-message`/`manager-delta` events that carry this goal's id (`applyManagerEvent`). */
export function useGoalMessages(managerId: string, goalId: string, enabled: boolean) {
  const query = useGoalMessagesQuery(enabled ? managerId : undefined, enabled ? goalId : undefined)
  return { ...query, data: query.data?.messages }
}

export function useSendGoalMessage(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (text: string) => sendGoalMessage(managerId, goalId, { text }),
    onSuccess: ({ message }) => {
      client.setQueryData<ManagerMessagesResponse>(goalQueryKeys.messages(managerId, goalId), (response) =>
        response ? { ...response, messages: [...response.messages.filter((m) => m.id !== message.id), message] } : response)
      void client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true })
    },
  })
}

/** Decide an approval from the goal page, then re-read what it changed (as the approvals page does). */
export function useGoalDecide(managerId: string, goalId: string): DecideAction {
  const client = useQueryClient()
  return useCallback<DecideAction>(async (actionId, decision, opts) => {
    try {
      return await decideManagerAction(managerId, actionId, decision, opts)
    } finally {
      await Promise.allSettled([
        client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true }),
        // A merge changes its task's state: refresh the panel now, not on the next poll.
        client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
        client.invalidateQueries({ queryKey: managerKeys.approvals(managerId) }),
        client.invalidateQueries({ queryKey: managerKeys.list }),
      ])
    }
  }, [client, managerId, goalId])
}

function useGoalWrite<I>(managerId: string, goalId: string, fn: (input: I) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
    ]),
  })
}

export function useMarkGoalDone(managerId: string, goalId: string) {
  return useGoalWrite<void>(managerId, goalId, () => markGoalDone(managerId, goalId))
}
