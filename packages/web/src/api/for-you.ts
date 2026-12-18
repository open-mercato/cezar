import {
  forYouHandBackResponseSchema,
  forYouResponseSchema,
  goalPreviewRestartResponseSchema,
  type ForYouHandBackInput,
  type ForYouHandBackResponse,
  type ForYouResponse,
  type GoalPreviewRestartResponse,
} from '@open-mercato/cezar-api-client'
import { useQuery } from '@tanstack/react-query'

import { attentionKeys } from './attention'
import { ApiError, cez, unwrap } from './client'

/**
 * For you, Next up (spec 2026-12-18-for-you-next-up): the server's ranked list. Keyed under the
 * attention key, so every attention refresh (SSE `attention-change`, `goal-change`) refreshes it too.
 */
export const forYouKeys = {
  all: [...attentionKeys.all, 'for-you'] as const,
  list: (since: string | undefined) => [...attentionKeys.all, 'for-you', since ?? 'today'] as const,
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
export async function restartGoalTaskPreview(workspaceId: string, goalId: string, task: { projectId: string; runId: string }): Promise<GoalPreviewRestartResponse> {
  const path = `/workspace/managers/${encodeURIComponent(workspaceId)}/goals/${encodeURIComponent(goalId)}/tasks/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.runId)}/preview-restart`
  const res = await cez.api.v1.workspace.managers[':id'].goals[':goalId'].tasks[':projectId'][':runId']['preview-restart'].$post({
    param: { id: encodeURIComponent(workspaceId), goalId: encodeURIComponent(goalId), projectId: encodeURIComponent(task.projectId), runId: encodeURIComponent(task.runId) },
  })
  return checked(goalPreviewRestartResponseSchema, path, await unwrap(res, path))
}
