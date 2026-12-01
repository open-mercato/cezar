/**
 * The goal page's reads and writes, over the data layer's client (`@/api/goals`, STACK.md row 1).
 * The page imports nothing else about goals; the polls below stand in until goals have an SSE topic.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ManagerMemoryResponse, ManagerMessage, PutManagerMemoryInput } from '@open-mercato/cezar-api-client'

import {
  deleteGoalMemory,
  getGoalDetail,
  getGoalMemory,
  getGoalMessages,
  goalQueryKeys,
  markGoalDone,
  resumeGoal,
  sendGoalMessage,
  setGoalMemory,
  updateGoal,
  useGoals,
  type UpdateGoalInput,
} from '@/api/goals'

export { TASK_STATE_META, TASK_STATES, type GoalSummary, type GoalTaskEntry as GoalTask, type MergeProposalsMode, type TaskState } from '@/api/goals'

/** Every goal of a workspace. */
export function useGoalList(managerId: string) {
  const query = useGoals(managerId)
  return { goals: query.data?.goals ?? [], available: query.data !== undefined, loading: query.isPending }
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

/** The goal's own conversation, in the manager message shape, so the manager's rows render it. */
export function useGoalMessages(managerId: string, goalId: string, enabled: boolean) {
  return useQuery({
    queryKey: goalQueryKeys.messages(managerId, goalId),
    queryFn: async ({ signal }) => (await getGoalMessages(managerId, goalId, { limit: 200, signal })).messages,
    enabled,
    refetchInterval: 5_000,
  })
}

export function useSendGoalMessage(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (text: string) => sendGoalMessage(managerId, goalId, { text }),
    onSuccess: ({ message }) => {
      client.setQueryData<ManagerMessage[]>(goalQueryKeys.messages(managerId, goalId), (list) => (list ? [...list.filter((m) => m.id !== message.id), message] : [message]))
    },
  })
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

/** Reopen a done goal; `resumeRoutines` turns back on what marking it done paused. */
export function useReopenGoal(managerId: string, goalId: string) {
  return useGoalWrite<{ resumeRoutines: boolean }>(managerId, goalId, (input) => resumeGoal(managerId, goalId, input))
}

export function useUpdateGoal(managerId: string, goalId: string) {
  return useGoalWrite<UpdateGoalInput>(managerId, goalId, (patch) => updateGoal(managerId, goalId, patch))
}

/** The goal's own memory, apart from the workspace's (scenario `goalmemory`). */
export function useGoalMemory(managerId: string, goalId: string, enabled: boolean) {
  return useQuery({
    queryKey: goalQueryKeys.memory(managerId, goalId),
    queryFn: ({ signal }) => getGoalMemory(managerId, goalId, { signal }),
    enabled,
  })
}

export function useGoalMemoryWrite(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: { key: string; input?: PutManagerMemoryInput }): Promise<ManagerMemoryResponse> =>
      change.input ? setGoalMemory(managerId, goalId, change.key, change.input) : deleteGoalMemory(managerId, goalId, change.key),
    onSuccess: (response) => client.setQueryData(goalQueryKeys.memory(managerId, goalId), response),
  })
}
