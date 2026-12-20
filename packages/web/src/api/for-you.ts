import {
  forYouHandBackResponseSchema,
  forYouHistoryActionResponseSchema,
  forYouHistoryResponseSchema,
  forYouResponseSchema,
  goalPreviewRestartResponseSchema,
  type ForYouHandBackInput,
  type ForYouActionContext,
  type ForYouChangeAnswerInput,
  type ForYouHandBackResponse,
  type ForYouHistoryActionResponse,
  type ForYouHistoryResponse,
  type ForYouResponse,
  type GoalPreviewRestartResponse,
} from '@open-mercato/cezar-api-client'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { attentionKeys } from './attention'
import { ApiError, cez, unwrap } from './client'

/**
 * For you, Next up (spec 2026-12-18-for-you-next-up): the server's ranked list. Keyed under the
 * attention key, so every attention refresh (SSE `attention-change`, `goal-change`) refreshes it too.
 */
export const forYouKeys = {
  all: [...attentionKeys.all, 'for-you'] as const,
  list: (since: string | undefined) => [...attentionKeys.all, 'for-you', since ?? 'today'] as const,
  history: (filters: ForYouHistoryFilters) => [...attentionKeys.all, 'for-you', 'history', filters.goal ?? '', filters.changeable ? 'changeable' : '', filters.workspace ?? ''] as const,
}

/** The Timeline's server-side filters (spec 2026-12-18-for-you-history); kinds filter on the page. */
export interface ForYouHistoryFilters {
  goal?: string
  changeable?: boolean
  /** One workspace's entries, from its For you on the phone's workspace stack. */
  workspace?: string
}

const checked = <T>(schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }, path: string, body: unknown): T => {
  const result = schema.safeParse(body)
  if (!result.success) throw new ApiError(200, `the cezar server answered ${path} with an unexpected body`)
  return result.data
}

export async function getForYou(since: string | undefined, signal?: AbortSignal): Promise<ForYouResponse> {
  const path = '/workspace/for-you'
  const res = await cez.api.v1.workspace['for-you'].$get({ query: since ? { since } : {} }, signal ? { init: { signal } } : undefined)
  return checked(forYouResponseSchema, path, await unwrap(res, path))
}

export function useForYouList(since: string | undefined, enabled = true) {
  return useQuery({ queryKey: forYouKeys.list(since), queryFn: ({ signal }) => getForYou(since, signal), enabled })
}

/** "Let the manager handle it": the goal's manager takes the branch's need or the failure. */
export async function handBackForYou(input: ForYouHandBackInput): Promise<ForYouHandBackResponse> {
  const path = '/workspace/for-you/hand-back'
  return checked(forYouHandBackResponseSchema, path, await unwrap(await cez.api.v1.workspace['for-you']['hand-back'].$post({ json: input }), path))
}

/** Restart preview: the goal's manager restarts it and marks it ready to try. */
export async function restartGoalTaskPreview(workspaceId: string, goalId: string, task: { projectId: string; runId: string }, forYou?: ForYouActionContext): Promise<GoalPreviewRestartResponse> {
  const path = `/workspace/managers/${encodeURIComponent(workspaceId)}/goals/${encodeURIComponent(goalId)}/tasks/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.runId)}/preview-restart`
  const res = await cez.api.v1.workspace.managers[':id'].goals[':goalId'].tasks[':projectId'][':runId']['preview-restart'].$post({
    param: { id: encodeURIComponent(workspaceId), goalId: encodeURIComponent(goalId), projectId: encodeURIComponent(task.projectId), runId: encodeURIComponent(task.runId) },
    json: forYou ? { forYou } : {},
  })
  return checked(goalPreviewRestartResponseSchema, path, await unwrap(res, path))
}

export async function getForYouHistory(filters: ForYouHistoryFilters, cursor: string | undefined, signal?: AbortSignal): Promise<ForYouHistoryResponse> {
  const path = '/workspace/for-you/history'
  const query = {
    ...(filters.goal ? { goal: filters.goal } : {}),
    ...(filters.changeable ? { changeable: 'true' as const } : {}),
    ...(filters.workspace ? { workspace: filters.workspace } : {}),
    ...(cursor ? { cursor } : {}),
  }
  const res = await cez.api.v1.workspace['for-you'].history.$get({ query }, signal ? { init: { signal } } : undefined)
  return checked(forYouHistoryResponseSchema, path, await unwrap(res, path))
}

/** The Timeline, newest first, a page at a time. */
export function useForYouHistory(filters: ForYouHistoryFilters) {
  return useInfiniteQuery({
    queryKey: forYouKeys.history(filters),
    queryFn: ({ signal, pageParam }) => getForYouHistory(filters, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
  })
}

const historyAction = async (actionId: string, verb: 'reopen' | 'keep'): Promise<ForYouHistoryActionResponse> => {
  const path = `/workspace/for-you/history/${encodeURIComponent(actionId)}/${verb}`
  const res = await cez.api.v1.workspace['for-you'].history[':actionId'][verb].$post({ param: { actionId: encodeURIComponent(actionId) } })
  return checked(forYouHistoryActionResponseSchema, path, await unwrap(res, path))
}

/** Reopen: the decision goes back to For you. */
export const reopenForYouAction = (actionId: string) => historyAction(actionId, 'reopen')
/** Keep what I decided: after a Reopen, the earlier decision stands again. */
export const keepForYouAction = (actionId: string) => historyAction(actionId, 'keep')

/** A reopened answer, answered again. */
export async function changeForYouAnswer(actionId: string, input: ForYouChangeAnswerInput): Promise<ForYouHistoryActionResponse> {
  const path = `/workspace/for-you/history/${encodeURIComponent(actionId)}/change`
  const res = await cez.api.v1.workspace['for-you'].history[':actionId'].change.$post({ param: { actionId: encodeURIComponent(actionId) }, json: input })
  return checked(forYouHistoryActionResponseSchema, path, await unwrap(res, path))
}
