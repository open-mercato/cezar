import {
  deriveTaskState,
  routineIdOf,
  TASK_STATES,
  TASK_STATE_META,
  type CreateGoalInput,
  type Goal,
  type GoalDetailResponse,
  type GoalLifecycleResponse,
  type GoalListResponse,
  type GoalMessageResponse,
  type GoalResponse,
  type GoalSummary,
  type GoalTaskEntry,
  type LinkGoalRoutineInput,
  type LinkGoalTaskInput,
  type ManagerMemoryResponse,
  type ManagerMessage,
  type ManagerMessagesResponse,
  type MergeProposalsMode,
  type PutManagerMemoryInput,
  type ResumeGoalInput,
  type Routine,
  type RoutineOutcome,
  type RoutineRun,
  type RoutineRunDestination,
  type RoutinesResponse,
  type SendGoalMessageInput,
  type TaskState,
  type TaskStateInput,
  type TaskStateOptions,
  type UpdateGoalInput,
} from '@open-mercato/cezar-api-client'
import { useQuery } from '@tanstack/react-query'

import { cez, unwrap } from './client'

export {
  deriveTaskState,
  routineIdOf,
  TASK_STATES,
  TASK_STATE_META,
  type CreateGoalInput,
  type Goal,
  type GoalDetailResponse,
  type GoalLifecycleResponse,
  type GoalListResponse,
  type GoalMessageResponse,
  type GoalResponse,
  type GoalSummary,
  type GoalTaskEntry,
  type LinkGoalRoutineInput,
  type LinkGoalTaskInput,
  type MergeProposalsMode,
  type ResumeGoalInput,
  type Routine,
  type RoutineOutcome,
  type RoutineRun,
  type RoutineRunDestination,
  type RoutinesResponse,
  type SendGoalMessageInput,
  type TaskState,
  type TaskStateInput,
  type TaskStateOptions,
  type UpdateGoalInput,
}

const managerParam = (id: string) => ({ id: encodeURIComponent(id) })
const goalParam = (id: string, goalId: string) => ({
  id: encodeURIComponent(id),
  goalId: encodeURIComponent(goalId),
})
const managers = () => cez.api.v1.workspace.managers
const goalPath = (id: string, rest = '') => `/workspace/managers/${encodeURIComponent(id)}${rest}`

// ---- goals CRUD & lifecycle -----------------------------------------------------------------

export async function getGoals(managerId: string, opts?: { signal?: AbortSignal }): Promise<GoalListResponse> {
  return unwrap(
    await managers()[':id'].goals.$get({ param: managerParam(managerId) }, { init: { signal: opts?.signal } }),
    goalPath(managerId, '/goals'),
  )
}

export async function createGoal(managerId: string, input: CreateGoalInput): Promise<GoalResponse> {
  return unwrap(
    await managers()[':id'].goals.$post({ param: managerParam(managerId), json: input }),
    goalPath(managerId, '/goals'),
  )
}

export async function getGoalDetail(
  managerId: string,
  goalId: string,
  opts?: { signal?: AbortSignal },
): Promise<GoalDetailResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].$get(
      { param: goalParam(managerId, goalId) },
      { init: { signal: opts?.signal } },
    ),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}`),
  )
}

export async function updateGoal(
  managerId: string,
  goalId: string,
  patch: UpdateGoalInput,
): Promise<GoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].$patch({ param: goalParam(managerId, goalId), json: patch }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}`),
  )
}

export async function deleteGoal(managerId: string, goalId: string): Promise<{ ok: true }> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].$delete({ param: goalParam(managerId, goalId) }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}`),
  )
}

export async function markGoalDone(managerId: string, goalId: string): Promise<GoalLifecycleResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].done.$post({ param: goalParam(managerId, goalId) }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/done`),
  )
}

export async function pauseGoal(managerId: string, goalId: string): Promise<GoalLifecycleResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].pause.$post({ param: goalParam(managerId, goalId) }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/pause`),
  )
}

export async function resumeGoal(
  managerId: string,
  goalId: string,
  input: ResumeGoalInput = {},
): Promise<GoalLifecycleResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].resume.$post({ param: goalParam(managerId, goalId), json: input }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/resume`),
  )
}

// ---- task & routine links -------------------------------------------------------------------

export async function linkTaskToGoal(
  managerId: string,
  goalId: string,
  input: LinkGoalTaskInput,
): Promise<GoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].tasks.$post({ param: goalParam(managerId, goalId), json: input }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/tasks`),
  )
}

export async function unlinkTaskFromGoal(
  managerId: string,
  goalId: string,
  projectId: string,
  runId: string,
): Promise<GoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].tasks[':projectId'][':runId'].$delete({
      param: {
        ...goalParam(managerId, goalId),
        projectId: encodeURIComponent(projectId),
        runId: encodeURIComponent(runId),
      },
    }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/tasks/${encodeURIComponent(projectId)}/${encodeURIComponent(runId)}`),
  )
}

export async function linkRoutineToGoal(
  managerId: string,
  goalId: string,
  input: LinkGoalRoutineInput,
): Promise<GoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].routines.$post({ param: goalParam(managerId, goalId), json: input }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/routines`),
  )
}

export async function unlinkRoutineFromGoal(
  managerId: string,
  goalId: string,
  routineId: string,
): Promise<GoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].routines[':routineId'].$delete({
      param: {
        ...goalParam(managerId, goalId),
        routineId: encodeURIComponent(routineId),
      },
    }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/routines/${encodeURIComponent(routineId)}`),
  )
}

// ---- goal memory ----------------------------------------------------------------------------

export async function getGoalMemory(
  managerId: string,
  goalId: string,
  opts?: { signal?: AbortSignal },
): Promise<ManagerMemoryResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].memory.$get(
      { param: goalParam(managerId, goalId) },
      { init: { signal: opts?.signal } },
    ),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/memory`),
  )
}

export async function setGoalMemory(
  managerId: string,
  goalId: string,
  key: string,
  input: PutManagerMemoryInput,
): Promise<ManagerMemoryResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].memory[':key'].$put({
      param: { ...goalParam(managerId, goalId), key: encodeURIComponent(key) },
      json: input,
    }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/memory/${encodeURIComponent(key)}`),
  )
}

export async function deleteGoalMemory(
  managerId: string,
  goalId: string,
  key: string,
): Promise<ManagerMemoryResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].memory[':key'].$delete({
      param: { ...goalParam(managerId, goalId), key: encodeURIComponent(key) },
    }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/memory/${encodeURIComponent(key)}`),
  )
}

// ---- goal chat ------------------------------------------------------------------------------

export async function getGoalMessages(
  managerId: string,
  goalId: string,
  opts?: { before?: number; limit?: number; signal?: AbortSignal },
): Promise<ManagerMessagesResponse> {
  const query = {
    ...(opts?.limit !== undefined ? { limit: String(opts.limit) } : {}),
    ...(opts?.before !== undefined ? { before: String(opts.before) } : {}),
  }
  return unwrap(
    await managers()[':id'].goals[':goalId'].messages.$get(
      { param: goalParam(managerId, goalId), query },
      { init: { signal: opts?.signal } },
    ),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/messages`),
  )
}

export async function sendGoalMessage(
  managerId: string,
  goalId: string,
  input: SendGoalMessageInput,
): Promise<GoalMessageResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].messages.$post({ param: goalParam(managerId, goalId), json: input }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/messages`),
  )
}

// ---- unified routines read model ------------------------------------------------------------

export async function getWorkspaceRoutines(
  managerId: string,
  opts?: { goalId?: string; signal?: AbortSignal },
): Promise<RoutinesResponse> {
  const query = opts?.goalId !== undefined ? { goalId: opts.goalId } : {}
  return unwrap(
    await managers()[':id'].routines.$get(
      { param: managerParam(managerId), query },
      { init: { signal: opts?.signal } },
    ),
    goalPath(managerId, '/routines'),
  )
}

// ---- query keys & hooks ---------------------------------------------------------------------

export const goalQueryKeys = {
  list: (managerId: string) => ['workspace', 'managers', managerId, 'goals'] as const,
  detail: (managerId: string, goalId: string) => ['workspace', 'managers', managerId, 'goals', goalId] as const,
  memory: (managerId: string, goalId: string) => ['workspace', 'managers', managerId, 'goals', goalId, 'memory'] as const,
  messages: (managerId: string, goalId: string) => ['workspace', 'managers', managerId, 'goals', goalId, 'messages'] as const,
  routines: (managerId: string, goalId?: string) =>
    ['workspace', 'managers', managerId, 'routines', goalId ?? 'all'] as const,
}

export function useGoals(managerId: string | undefined) {
  return useQuery({
    queryKey: managerId ? goalQueryKeys.list(managerId) : ['workspace', 'managers', 'none', 'goals'],
    queryFn: ({ signal }) => getGoals(managerId!, { signal }),
    enabled: Boolean(managerId),
  })
}

export function useGoalDetail(managerId: string | undefined, goalId: string | undefined) {
  return useQuery({
    queryKey:
      managerId && goalId
        ? goalQueryKeys.detail(managerId, goalId)
        : ['workspace', 'managers', 'none', 'goals', 'none'],
    queryFn: ({ signal }) => getGoalDetail(managerId!, goalId!, { signal }),
    enabled: Boolean(managerId && goalId),
  })
}

export function useGoalMemory(managerId: string | undefined, goalId: string | undefined) {
  return useQuery({
    queryKey:
      managerId && goalId
        ? goalQueryKeys.memory(managerId, goalId)
        : ['workspace', 'managers', 'none', 'goals', 'none', 'memory'],
    queryFn: ({ signal }) => getGoalMemory(managerId!, goalId!, { signal }),
    enabled: Boolean(managerId && goalId),
  })
}

/** Fold one live `manager-message` (with `goalId`) into a goal's cached message list. */
export function applyGoalMessage(
  data: ManagerMessagesResponse | undefined,
  message: ManagerMessage,
): ManagerMessagesResponse | undefined {
  if (!data) return data
  const at = data.messages.findIndex((row) => row.id === message.id)
  if (at !== -1) {
    const messages = [...data.messages]
    messages[at] = message
    return { ...data, messages }
  }
  return { ...data, messages: [...data.messages, message].sort((a, b) => a.seq - b.seq) }
}

export function useGoalMessages(managerId: string | undefined, goalId: string | undefined) {
  return useQuery({
    queryKey:
      managerId && goalId
        ? goalQueryKeys.messages(managerId, goalId)
        : ['workspace', 'managers', 'none', 'goals', 'none', 'messages'],
    queryFn: ({ signal }) => getGoalMessages(managerId!, goalId!, { signal }),
    enabled: Boolean(managerId && goalId),
  })
}

export function useWorkspaceRoutines(managerId: string | undefined, goalId?: string) {
  return useQuery({
    queryKey: managerId
      ? goalQueryKeys.routines(managerId, goalId)
      : ['workspace', 'managers', 'none', 'routines', 'all'],
    queryFn: ({ signal }) => getWorkspaceRoutines(managerId!, { ...(goalId !== undefined ? { goalId } : {}), signal }),
    enabled: Boolean(managerId),
  })
}
