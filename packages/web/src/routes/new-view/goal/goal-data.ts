/**
 * The goal page's data seam (STACK.md: the data layer is branch `cez/9cf88e49`).
 *
 * Until that branch lands, these types mirror its contract (`contract/goals.ts`, `task-state.ts`)
 * and the calls reach its routes by path. A server without them answers 404, which reads as
 * "goals are not available yet", never as an error. Swapping in `@/api/goals` is a change to this
 * file only: the page imports nothing else about goals.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { API_PREFIX, getApiBaseUrl, type ManagerMemoryResponse, type ManagerMessage, type ManagerMessagesResponse, type PutManagerMemoryInput } from '@open-mercato/cezar-api-client'

import { ApiError } from '@/api/client'

export type MergeProposalsMode = 'card' | 'chip' | 'off'
export type GoalMergeSetting = 'inherit' | MergeProposalsMode
export type GoalKind = 'once' | 'ongoing'

/** `contract/task-state.ts`: one rule for every task dot. */
export const TASK_STATES = ['queued', 'in_progress', 'waiting_on_you', 'done', 'failed', 'cancelled', 'closed_after_inactivity'] as const
export type TaskState = (typeof TASK_STATES)[number]

export const TASK_STATE_META: Record<TaskState, { label: string; description: string }> = {
  queued: { label: 'Queued', description: 'Not started yet.' },
  in_progress: { label: 'In progress', description: 'An agent is working on it, or it waits on CI or another task.' },
  waiting_on_you: { label: 'Waiting on you', description: 'It needs your answer, review or merge.' },
  done: { label: 'Done', description: 'Finished; nothing is left for you.' },
  failed: { label: 'Failed', description: 'It stopped on an error. The task says why.' },
  cancelled: { label: 'Cancelled', description: 'Stopped by you, or replaced by a newer run.' },
  closed_after_inactivity: { label: 'Closed after inactivity', description: 'Nothing happened for a while, so it was closed. Not a failure: reopen it to carry on.' },
}

export interface GoalSummary {
  id: string
  managerId: string
  title: string
  purpose?: string
  kind: GoalKind
  status: 'active' | 'paused' | 'done'
  doneAt?: string
  settings?: { mergeProposals?: GoalMergeSetting; autonomy?: string; notifyMode?: string }
  taskCount: number
  activeTaskCount: number
  waitingTaskCount: number
  routineCount: number
  memoryCount: number
  effectiveMergeProposals: MergeProposalsMode
  routineRefs: readonly { kind: string; pausedWithGoal?: boolean }[]
  createdAt: string
  updatedAt: string
}

export interface GoalTask {
  projectId: string
  runId: string
  title: string
  status: string
  taskState: TaskState
  workflow: string
  branch?: string
  prNumber?: number
  prUrl?: string
  lastActivityAt: string
  createdAt: string
  finishedAt?: string
}

export interface GoalDetail {
  goal: GoalSummary
  tasks: readonly GoalTask[]
}

/** `undefined` data with `available: false`: the server does not know goals yet (404 on the route). */
export interface Availability {
  available: boolean
}

const base = (managerId: string, rest = '') => `/workspace/managers/${encodeURIComponent(managerId)}/goals${rest}`
const goalBase = (managerId: string, goalId: string, rest = '') => base(managerId, `/${encodeURIComponent(goalId)}${rest}`)

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getApiBaseUrl()}${API_PREFIX}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers },
  })
  const text = await res.text()
  const body = text ? (JSON.parse(text) as unknown) : undefined
  if (!res.ok) {
    const message = body && typeof body === 'object' && 'error' in body ? String((body as { error: unknown }).error) : res.statusText
    throw new ApiError(res.status, message)
  }
  return body as T
}

const NOT_FOUND = (error: unknown) => error instanceof ApiError && error.status === 404

export const goalKeys = {
  list: (managerId: string) => ['workspace', 'managers', managerId, 'goals'] as const,
  detail: (managerId: string, goalId: string) => ['workspace', 'managers', managerId, 'goals', goalId] as const,
  memory: (managerId: string, goalId: string) => ['workspace', 'managers', managerId, 'goals', goalId, 'memory'] as const,
  messages: (managerId: string, goalId: string) => ['workspace', 'managers', managerId, 'goals', goalId, 'messages'] as const,
}

/** Every goal of a workspace; `null` when the server has no goals route. */
export function useGoalList(managerId: string) {
  const query = useQuery({
    queryKey: goalKeys.list(managerId),
    queryFn: async () => {
      try {
        return (await call<{ goals: GoalSummary[] }>(base(managerId))).goals
      } catch (error) {
        if (NOT_FOUND(error)) return null
        throw error
      }
    },
  })
  return { goals: query.data ?? [], available: query.data !== null && query.data !== undefined, loading: query.isPending }
}

export function useGoalDetail(managerId: string, goalId: string) {
  const query = useQuery({
    queryKey: goalKeys.detail(managerId, goalId),
    queryFn: async () => {
      try {
        return await call<GoalDetail>(goalBase(managerId, goalId))
      } catch (error) {
        if (NOT_FOUND(error)) return null
        throw error
      }
    },
    // No SSE topic for goals yet: a slow refresh keeps task dots honest while the page is open.
    refetchInterval: 15_000,
  })
  return query
}

/**
 * The goal's own conversation. The data layer keeps it beside the manager's chat, in the manager
 * message shape, so the manager's rows and cards render it as they are.
 */
export function useGoalMessages(managerId: string, goalId: string, enabled: boolean) {
  return useQuery({
    queryKey: goalKeys.messages(managerId, goalId),
    queryFn: async () => (await call<ManagerMessagesResponse>(goalBase(managerId, goalId, '/messages?limit=200'))).messages,
    enabled,
    refetchInterval: 5_000,
  })
}

export function useSendGoalMessage(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (text: string) => call<{ message: ManagerMessage }>(goalBase(managerId, goalId, '/messages'), { method: 'POST', body: JSON.stringify({ text }) }),
    onSuccess: ({ message }) => {
      client.setQueryData<ManagerMessage[]>(goalKeys.messages(managerId, goalId), (list) => (list ? [...list.filter((m) => m.id !== message.id), message] : [message]))
    },
  })
}

function useGoalWrite<I>(managerId: string, goalId: string, fn: (input: I) => Promise<unknown>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSettled: () => Promise.all([
      client.invalidateQueries({ queryKey: goalKeys.detail(managerId, goalId) }),
      client.invalidateQueries({ queryKey: goalKeys.list(managerId), exact: true }),
    ]),
  })
}

export function useMarkGoalDone(managerId: string, goalId: string) {
  return useGoalWrite<void>(managerId, goalId, () => call(goalBase(managerId, goalId, '/done'), { method: 'POST' }))
}

/** Reopen a done goal; `resumeRoutines` turns back on what marking it done paused. */
export function useReopenGoal(managerId: string, goalId: string) {
  return useGoalWrite<{ resumeRoutines: boolean }>(managerId, goalId, (input) => call(goalBase(managerId, goalId, '/resume'), { method: 'POST', body: JSON.stringify(input) }))
}

export function useUpdateGoal(managerId: string, goalId: string) {
  return useGoalWrite<{ kind?: GoalKind; settings?: GoalSummary['settings'] }>(managerId, goalId, (patch) => call(goalBase(managerId, goalId), { method: 'PATCH', body: JSON.stringify(patch) }))
}

/** The goal's own memory, apart from the workspace's (scenario `goalmemory`). */
export function useGoalMemory(managerId: string, goalId: string, enabled: boolean) {
  return useQuery({
    queryKey: goalKeys.memory(managerId, goalId),
    queryFn: ({ signal }) => call<ManagerMemoryResponse>(goalBase(managerId, goalId, '/memory'), { signal }),
    enabled,
  })
}

export function useGoalMemoryWrite(managerId: string, goalId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (change: { key: string; input?: PutManagerMemoryInput }) => {
      const path = goalBase(managerId, goalId, `/memory/${encodeURIComponent(change.key)}`)
      return change.input
        ? call<ManagerMemoryResponse>(path, { method: 'PUT', body: JSON.stringify(change.input) })
        : call<ManagerMemoryResponse>(path, { method: 'DELETE' })
    },
    onSuccess: (response) => client.setQueryData(goalKeys.memory(managerId, goalId), response),
  })
}
