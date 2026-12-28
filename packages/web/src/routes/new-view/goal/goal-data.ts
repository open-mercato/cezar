/**
 * The goal page's reads and writes, over the data layer's client (`@/api/goals`, STACK.md row 1).
 * The page imports nothing else about goals; the polls below stand in until goals have an SSE topic.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import type { DecideGoalCompletionInput, ManagerMessagesResponse, ManagerSplitChoice, SendGoalMessageInput } from '@open-mercato/cezar-api-client'

import { decideManagerAction, managerKeys, refreshManagerChat } from '@/api/managers'
import { goalThreadKey, reconcileOutboxMessage } from '@/api/manager-outbox'
import type { DecideAction } from '@/routes/manager/manager-approval'

import {
  applyGoalMessage,
  decideGoalCompletion,
  getGoalDetail,
  goalQueryKeys,
  linkTaskToGoal,
  markGoalDone,
  mergeGoal,
  moveGoalToWorkspace,
  pauseGoal,
  resumeGoal,
  sendGoalMessage,
  undoMoveGoal,
  updateGoal,
  useGoalDetail as useGoalDetailQuery,
  useGoalMessages as useGoalMessagesQuery,
  useGoals,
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
  return { ...query, data: query.data?.messages, hasMore: query.data?.hasMore ?? false }
}

export function useSendGoalMessage(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    // `askId` answers one of the goal's own question cards (#2179).
    mutationFn: (input: string | SendGoalMessageInput) => sendGoalMessage(managerId, goalId, typeof input === 'string' ? { text: input } : input),
    onSuccess: ({ message }, variables) => {
      const clientId = typeof variables === 'string'
        ? undefined
        : variables.idempotencyKey ?? (message.kind === 'user' ? message.clientId : undefined)
      client.setQueryData<ManagerMessagesResponse>(goalQueryKeys.messages(managerId, goalId), (response) =>
        applyGoalMessage(response, message))
      if (clientId) reconcileOutboxMessage(goalThreadKey(managerId, goalId), clientId)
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
        // Merge cards come from the workspace chat, which only the stream keeps current otherwise.
        refreshManagerChat(client, managerId),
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

/** Mark done, naming the branches still open (`openBranchNames`) so the manager hears about them. */
export function useMarkGoalDone(managerId: string, goalId: string) {
  return useGoalWrite<readonly string[] | undefined, Awaited<ReturnType<typeof markGoalDone>>>(managerId, goalId, (openBranches) =>
    markGoalDone(managerId, goalId, openBranches))
}

export interface UndoGoalDone {
  status: 'active' | 'paused'
  /** Turn back on the routines the archive paused; false when it paused none. */
  resumeRoutines: boolean
}

/** Undo a mark done, but only while the goal is still done: a later reopen elsewhere wins. */
export async function undoGoalDone(managerId: string, goalId: string, { status, resumeRoutines }: UndoGoalDone) {
  const { goal } = await getGoalDetail(managerId, goalId)
  if (goal.status !== 'done') throw new Error('This goal changed since it was archived, so Undo left it as it is.')
  return status === 'paused' ? pauseGoal(managerId, goalId) : resumeGoal(managerId, goalId, resumeRoutines ? { resumeRoutines: true } : {})
}

export function useUndoGoalDone(managerId: string, goalId: string) {
  return useGoalWrite<UndoGoalDone>(managerId, goalId, (input) => undoGoalDone(managerId, goalId, input))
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
