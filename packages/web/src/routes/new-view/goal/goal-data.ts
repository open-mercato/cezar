/**
 * The goal page's reads and writes, over the data layer's client (`@/api/goals`, STACK.md row 1).
 * The page imports nothing else about goals; the polls below stand in until goals have an SSE topic.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import type { DecideGoalCompletionInput, GoalResponse, ManagerMessagesResponse, ManagerSplitChoice, ReorderGoalChecklistInput, SendGoalMessageInput } from '@open-mercato/cezar-api-client'

import { decideManagerAction, managerKeys } from '@/api/managers'
import type { DecideAction } from '@/routes/manager/manager-approval'

import {
  addGoalChecklistItem,
  decideGoalCompletion,
  goalQueryKeys,
  linkTaskToGoal,
  markGoalDone,
  mergeGoal,
  moveGoalToWorkspace,
  reorderGoalChecklist,
  sendGoalMessage,
  removeGoalChecklistItem,
  undoMoveGoal,
  updateGoal,
  updateGoalChecklistItem,
  useGoalDetail as useGoalDetailQuery,
  useGoalMessages as useGoalMessagesQuery,
  useGoals,
  type AddGoalChecklistItemInput,
  type UpdateGoalChecklistItemInput,
  type UpdateGoalInput,
} from '@/api/goals'

export { TASK_STATE_META, TASK_STATES, type GoalSummary, type GoalTaskEntry as GoalTask, type MergeProposalsMode, type TaskState } from '@/api/goals'

/** Every goal of a workspace. A failed read is `error`, not "goals are unavailable here". */
export function useGoalList(managerId: string) {
  const query = useGoals(managerId)
  return { goals: query.data?.goals ?? [], available: query.data !== undefined, loading: query.isPending, error: query.data === undefined ? query.error : null }
}

/** The goal, its tasks (with the shared task state) and its routines. */
export function useGoalDetail(managerId: string, goalId: string) {
  return useGoalDetailQuery(managerId, goalId)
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
    // `askId` answers one of the goal's own question cards (#2179).
    mutationFn: (input: string | SendGoalMessageInput) => sendGoalMessage(managerId, goalId, typeof input === 'string' ? { text: input } : input),
    onSuccess: ({ message }) => {
      client.setQueryData<ManagerMessagesResponse>(goalQueryKeys.messages(managerId, goalId), (response) =>
        response ? { ...response, messages: [...response.messages.filter((m) => m.id !== message.id), message] } : response)
      void client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true })
    },
  })
}

/** Decide an approval from the goal page, then re-read what it changed (as the approvals page does). */
export function useGoalDecide(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useCallback(async (actionId: string, decision: Parameters<DecideAction>[1], opts?: Parameters<typeof decideManagerAction>[3]) => {
    try {
      return await decideManagerAction(managerId, actionId, decision, opts)
    } finally {
      await Promise.allSettled([
        client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true }),
        // A merge changes its task's state: refresh the panel now, not on the next poll.
        client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
        client.invalidateQueries({ queryKey: managerKeys.approvals(managerId) }),
        client.invalidateQueries({ queryKey: managerKeys.list }),
        // A split may make a new goal or move a task to another one.
        client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
      ])
    }
  }, [client, managerId, goalId])
}

/** A split card's answer (AI-SORTING.md §3): its own goal or move (approve with a choice), or keep it here (reject). */
export type SplitAnswer = ManagerSplitChoice | 'keep'
export function useGoalSplitAnswer(managerId: string, goalId: string) {
  const decide = useGoalDecide(managerId, goalId)
  return useCallback((actionId: string, answer: SplitAnswer) =>
    answer === 'keep' ? decide(actionId, 'reject') : decide(actionId, 'approve', { choice: answer }), [decide])
}

function useGoalWrite<I, O = unknown>(managerId: string, goalId: string, fn: (input: I) => Promise<O>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
    ]),
  })
}

/** A goal's own checklist items: add, tick/relink and remove one at a time, so a manager's edit in between survives. */
export function useGoalChecklistItems(managerId: string, goalId: string) {
  const add = useGoalWrite<AddGoalChecklistItemInput>(managerId, goalId, (input) => addGoalChecklistItem(managerId, goalId, input))
  const update = useGoalWrite<{ itemId: string } & UpdateGoalChecklistItemInput>(managerId, goalId, ({ itemId, ...input }) =>
    updateGoalChecklistItem(managerId, goalId, itemId, input))
  const remove = useGoalWrite<string>(managerId, goalId, (itemId) => removeGoalChecklistItem(managerId, goalId, itemId))
  return { add, update, remove }
}

export function useReorderGoalChecklist(managerId: string, goalId: string) {
  return useGoalWrite<Extract<ReorderGoalChecklistInput, { order: string[] }>, GoalResponse>(managerId, goalId, (input) => reorderGoalChecklist(managerId, goalId, input))
}

export function useMarkGoalDone(managerId: string, goalId: string) {
  return useGoalWrite<readonly string[] | undefined>(managerId, goalId, (openChecklistItems) =>
    markGoalDone(managerId, goalId, openChecklistItems))
}

export function useGoalCompletionDecision(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ actionId, input }: { actionId: string; input: DecideGoalCompletionInput }) =>
      decideGoalCompletion(managerId, goalId, actionId, input),
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
    ]),
  })
}

export function useUpdateGoal(managerId: string, goalId: string) {
  return useGoalWrite<UpdateGoalInput>(managerId, goalId, (patch) => updateGoal(managerId, goalId, patch))
}

export function useMergeGoal(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (targetGoalId: string) => mergeGoal(managerId, goalId, targetGoalId),
    onSettled: (_res, _err, targetGoalId) => Promise.all([
      client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, targetGoalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, goalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.messages(managerId, targetGoalId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
    ]),
  })
}

export function useMoveGoalTask(managerId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { targetGoalId: string; projectId: string; runId: string }) =>
      linkTaskToGoal(managerId, input.targetGoalId, { projectId: input.projectId, runId: input.runId }),
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: ['workspace', 'managers', managerId, 'goals'] }),
    ]),
  })
}

export function useMoveGoalToWorkspace(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (targetManagerId: string) => moveGoalToWorkspace(managerId, goalId, targetManagerId),
    onSettled: (_res, _err, targetManagerId) => Promise.all([
      client.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true }),
      client.invalidateQueries({ queryKey: goalQueryKeys.list(targetManagerId), exact: true }),
      client.invalidateQueries({ queryKey: managerKeys.list }),
      client.invalidateQueries({ queryKey: managerKeys.messages(managerId) }),
    ]),
  })
}

export { undoMoveGoal }
