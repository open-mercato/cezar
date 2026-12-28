import {
  deriveTaskState,
  routineIdOf,
  routineOutcomeOfTask,
  TASK_STATES,
  TASK_STATE_META,
  type BranchSessionEntry,
  type ChatMessageLocation,
  type CreateGoalInput,
  type Goal,
  type GoalBranchSessionsResponse,
  type GoalDetailResponse,
  type DecideGoalCompletionInput,
  type GoalLifecycleResponse,
  type GoalListResponse,
  type GoalMessageResponse,
  type GoalReviewReceiptInput,
  type GoalReviewReceiptResponse,
  type GoalResponse,
  type GoalSummary,
  type GoalTaskEntry,
  type GoalTryVerdictInput,
  type CombineGoalRoutinesInput,
  type CombineGoalRoutinesResponse,
  type RoutineReposInput,
  type RoutineReposResponse,
  type LinkGoalRoutineInput,
  type LinkGoalTaskInput,
  type ManagerMemoryResponse,
  type ManagerMessage,
  type ManagerMessagesResponse,
  type MergeGoalResponse,
  type MergeProposalsMode,
  type MoveGoalResponse,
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
  type UndoMoveGoalResponse,
  type UpdateGoalInput,
} from '@open-mercato/cezar-api-client'
import { desktopReviewReceiptOptions } from './review-receipts'
import { isStreaming, reconcileLive, streamTick } from './manager-streams'
import { isOpenReviewProposal, REVIEW_PROPOSAL_REFRESH_MS } from './review-proposal-refresh'
import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'

import { forgetGoalDrafts } from '@/lib/chat-drafts'

import { cez, unwrap } from './client'

export {
  deriveTaskState,
  routineIdOf,
  TASK_STATES,
  TASK_STATE_META,
  type BranchSessionEntry,
  type CreateGoalInput,
  type Goal,
  type GoalBranchSessionsResponse,
  type GoalDetailResponse,
  type GoalLifecycleResponse,
  type GoalListResponse,
  type GoalMessageResponse,
  type GoalResponse,
  type GoalSummary,
  type GoalTaskEntry,
  type GoalTryVerdictInput,
  type LinkGoalRoutineInput,
  type LinkGoalTaskInput,
  type MergeGoalResponse,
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

export async function getGoalBranchSessions(
  managerId: string,
  goalId: string,
  projectId: string,
  runId: string,
  opts?: { signal?: AbortSignal },
): Promise<GoalBranchSessionsResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId']['branch-sessions'].$get(
      { param: goalParam(managerId, goalId), query: { projectId, runId } },
      { init: { signal: opts?.signal } },
    ),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/branch-sessions`),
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
  const deleted = unwrap(
    await managers()[':id'].goals[':goalId'].$delete({ param: goalParam(managerId, goalId) }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}`),
  )
  // Its unsent reply goes with it.
  forgetGoalDrafts(managerId, goalId)
  return deleted
}

export async function markGoalDone(
  managerId: string,
  goalId: string,
  openBranches?: readonly string[],
): Promise<GoalLifecycleResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].done.$post({
      param: goalParam(managerId, goalId),
      json: openBranches && openBranches.length > 0 ? { openBranches: [...openBranches] } : {},
    }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/done`),
  )
}

export async function decideGoalCompletion(managerId: string, goalId: string, actionId: string, input: DecideGoalCompletionInput) {
  return unwrap(
    await managers()[':id'].goals[':goalId']['completion-proposals'][':actionId'].decision.$post({
      param: { ...goalParam(managerId, goalId), actionId: encodeURIComponent(actionId) },
      json: input,
    }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/completion-proposals/${encodeURIComponent(actionId)}/decision`),
  )
}

export async function mergeGoal(
  managerId: string,
  goalId: string,
  targetGoalId: string,
): Promise<MergeGoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].merge.$post({ param: goalParam(managerId, goalId), json: { targetGoalId } }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/merge`),
  )
}

export async function moveGoalToWorkspace(
  managerId: string,
  goalId: string,
  targetManagerId: string,
): Promise<MoveGoalResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].move.$post({ param: goalParam(managerId, goalId), json: { targetManagerId } }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/move`),
  )
}

export async function undoMoveGoal(
  managerId: string,
  undoToken: string,
): Promise<UndoMoveGoalResponse> {
  return unwrap(
    await managers()[':id'].goals['undo-move'].$post({ param: managerParam(managerId), json: { undoToken } }),
    goalPath(managerId, '/goals/undo-move'),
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

// ---- branch "Try it" -------------------------------------------------------------------------

/** For you › Try it on a goal's branch (spec 2026-12-17-goal-checklist-removal, R3): Looks good / Not yet. */
export async function sendGoalTaskTryVerdict(
  managerId: string,
  goalId: string,
  task: { projectId: string; runId: string },
  input: GoalTryVerdictInput,
) {
  const rest = `/goals/${encodeURIComponent(goalId)}/tasks/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.runId)}/try-verdict`
  return unwrap(
    await managers()[':id'].goals[':goalId'].tasks[':projectId'][':runId']['try-verdict'].$post({
      param: { ...goalParam(managerId, goalId), projectId: encodeURIComponent(task.projectId), runId: encodeURIComponent(task.runId) },
      json: input,
    }),
    goalPath(managerId, rest),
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

/** Combine per-project script routines of this goal into one routine across projects (spec 2026-12-16 § 6). */
export async function combineGoalRoutines(
  managerId: string,
  goalId: string,
  input: CombineGoalRoutinesInput,
): Promise<CombineGoalRoutinesResponse> {
  return unwrap(
    await managers()[':id'].goals[':goalId'].routines.combine.$post({ param: goalParam(managerId, goalId), json: input }),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/routines/combine`),
  )
}

/** Add or remove one repo on a script routine's list. */
export async function changeRoutineRepos(managerId: string, input: RoutineReposInput): Promise<RoutineReposResponse> {
  return unwrap(
    await managers()[':id'].routines.repos.$put({ param: managerParam(managerId), json: input }),
    goalPath(managerId, '/routines/repos'),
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

export function chatMessageLocationKey(managerId: string, messageId: string) {
  return ['workspace', 'managers', managerId, 'chat-message', messageId] as const
}

/** Which thread holds this id: this goal, another goal, or the workspace chat. `404` when it is gone. */
export async function locateChatMessage(
  managerId: string,
  messageId: string,
  opts?: { signal?: AbortSignal },
): Promise<ChatMessageLocation> {
  return unwrap(
    await managers()[':id']['chat-messages'][':messageId'].$get(
      { param: { id: encodeURIComponent(managerId), messageId: encodeURIComponent(messageId) } },
      { init: { signal: opts?.signal } },
    ),
    goalPath(managerId, `/chat-messages/${encodeURIComponent(messageId)}`),
  )
}

export function useChatMessageLocation(managerId: string | undefined, messageId: string | undefined) {
  return useQuery({
    queryKey: managerId && messageId ? chatMessageLocationKey(managerId, messageId) : ['workspace', 'managers', 'none', 'chat-message'],
    queryFn: ({ signal }) => locateChatMessage(managerId!, messageId!, { signal }),
    enabled: Boolean(managerId && messageId),
    retry: false,
    staleTime: 30_000,
  })
}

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

export async function updateGoalReviewReceipt(
  client: QueryClient, managerId: string, goalId: string, messageId: string, input: GoalReviewReceiptInput,
): Promise<GoalReviewReceiptResponse> {
  const result = await unwrap(
    await managers()[':id'].goals[':goalId']['review-receipts'][':messageId'].$post({
      param: { ...goalParam(managerId, goalId), messageId: encodeURIComponent(messageId) }, json: input,
    }, desktopReviewReceiptOptions(input)),
    goalPath(managerId, `/goals/${encodeURIComponent(goalId)}/review-receipts/${encodeURIComponent(messageId)}`),
  )
  const key = goalQueryKeys.messages(managerId, goalId)
  // SSE can deliver a later receipt before this request finishes. Re-read the persisted row.
  await client.invalidateQueries({ queryKey: key, exact: true })
  return result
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
  branchSessions: (managerId: string, goalId: string, projectId: string, runId: string) =>
    ['workspace', 'managers', managerId, 'goals', goalId, 'branch-sessions', projectId, runId] as const,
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

export function goalDetailQuery(managerId: string | undefined, goalId: string | undefined) {
  return {
    queryKey:
      managerId && goalId
        ? goalQueryKeys.detail(managerId, goalId)
        : ['workspace', 'managers', 'none', 'goals', 'none'],
    queryFn: ({ signal }: { signal: AbortSignal }) => getGoalDetail(managerId!, goalId!, { signal }),
    enabled: Boolean(managerId && goalId),
  }
}

export function useGoalDetail(managerId: string | undefined, goalId: string | undefined) {
  return useQuery(goalDetailQuery(managerId, goalId))
}

export function useGoalMemory(
  managerId: string | undefined,
  goalId: string | undefined,
  options?: { staleTime: number },
) {
  return useQuery({
    queryKey:
      managerId && goalId
        ? goalQueryKeys.memory(managerId, goalId)
        : ['workspace', 'managers', 'none', 'goals', 'none', 'memory'],
    queryFn: ({ signal }) => getGoalMemory(managerId!, goalId!, { signal }),
    enabled: Boolean(managerId && goalId),
    ...options,
  })
}

export function useGoalMemoryWrite(managerId: string, goalId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ key, input }: { key: string; input?: PutManagerMemoryInput }) =>
      input ? setGoalMemory(managerId, goalId, key, input) : deleteGoalMemory(managerId, goalId, key),
    onSuccess: (response) => {
      queryClient.setQueryData(goalQueryKeys.memory(managerId, goalId), response)
      void queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(managerId, goalId), exact: true })
      void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(managerId), exact: true })
    },
  })
}

/** Fold one live `manager-message` (with `goalId`) into a goal's cached message list. */
export function applyGoalMessage(
  data: ManagerMessagesResponse | undefined,
  message: ManagerMessage,
): ManagerMessagesResponse | undefined {
  if (!data) return data
  const at = data.messages.findIndex((row) =>
    row.id === message.id
    || (row.kind === 'user' && message.kind === 'user' && message.clientId !== undefined && row.clientId === message.clientId))
  if (at !== -1) {
    const messages = [...data.messages]
    messages[at] = message
    return { ...data, messages }
  }
  return { ...data, messages: [...data.messages, message].sort((a, b) => a.seq - b.seq) }
}

const isPendingCompletion = (row: ManagerMessage): boolean =>
  row.kind === 'action' && row.action.type === 'complete-goal' && row.status === 'pending'

/**
 * A fetched newest page against the thread as it is now. Rows the stream added or changed while the
 * read was under way are newer than it, and older pages a message link loaded stay.
 */
export function mergeGoalPage(
  managerId: string,
  before: ManagerMessagesResponse | undefined,
  now: ManagerMessagesResponse | undefined,
  fresh: ManagerMessagesResponse,
  since: number,
): ManagerMessagesResponse {
  const atStart = new Map(before?.messages.map((row) => [row.id, row]))
  const current = new Map(now?.messages.map((row) => [row.id, row]))
  const read = new Set(fresh.messages.map((row) => row.id))
  const changed = (row: ManagerMessage) => atStart.get(row.id) !== row
  const messages = fresh.messages.map((row) => {
    const cached = current.get(row.id)
    return cached && changed(cached) && !isStreaming(cached) ? cached : reconcileLive(managerId, row, since)
  })
  // The route pins an aged-out completion card ahead of the page: it says nothing about where the page starts.
  const [first, ...rest] = fresh.messages
  const run = fresh.hasMore && first && isPendingCompletion(first) ? rest : fresh.messages
  const oldest = run[0]?.seq
  const joins = fresh.hasMore && oldest !== undefined && run.some((row) => current.has(row.id))
  const unread = [...current.values()].filter((row) => !read.has(row.id))
  // A pending card the route no longer pins was decided while the stream was down.
  const older = joins ? unread.filter((row) => row.seq < oldest && !isPendingCompletion(row)) : []
  const arrived = unread.filter((row) => changed(row) && !older.includes(row))
  return {
    messages: [...older, ...messages, ...arrived].sort((a, b) => a.seq - b.seq),
    hasMore: older.length > 0 ? now!.hasMore : fresh.hasMore,
  }
}

export function goalMessagesQuery(managerId: string | undefined, goalId: string | undefined) {
  return {
    queryKey:
      managerId && goalId
        ? goalQueryKeys.messages(managerId, goalId)
        : ['workspace', 'managers', 'none', 'goals', 'none', 'messages'],
    queryFn: async ({ client, signal }: { client: QueryClient; signal: AbortSignal }) => {
      const key = goalQueryKeys.messages(managerId!, goalId!)
      const before = client.getQueryData<ManagerMessagesResponse>(key)
      const since = streamTick()
      const fresh = await getGoalMessages(managerId!, goalId!, { signal })
      return mergeGoalPage(managerId!, before, client.getQueryData<ManagerMessagesResponse>(key), fresh, since)
    },
    enabled: Boolean(managerId && goalId),
  }
}

export function useGoalMessages(managerId: string | undefined, goalId: string | undefined) {
  return useQuery({
    ...goalMessagesQuery(managerId, goalId),
    refetchInterval: (query) => {
      const messages = query.state.data?.messages
      if (messages?.some((message) => message.kind === 'assistant' && message.reviewPublishReceipt?.status === 'posting')) return 3_000
      return messages?.some(isOpenReviewProposal) ? REVIEW_PROPOSAL_REFRESH_MS : false
    },
  })
}

/** Every cached routines read model, whatever its workspace or goal. */
export const isRoutinesQueryKey = (key: QueryKey): boolean =>
  key[0] === 'workspace' && key[1] === 'managers' && key[3] === 'routines'

/** A goal list, detail, thread or branch-sessions projection: what the stream feeds. Not its memory. */
const isLiveGoalKey = (key: QueryKey): boolean =>
  key[0] === 'workspace' && key[1] === 'managers' && key[3] === 'goals' && key[5] !== 'memory'

/** The stream was down or the tab was away: re-read the goals on screen and mark the rest stale. */
export function refreshGoals(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ predicate: (query) => isLiveGoalKey(query.queryKey) })
}

/** How long after a slot comes due the read model is re-read: the launch and its log row land by then. */
export const ROUTINE_DUE_SETTLE_MS = 20_000
/** The first re-read while a slot still reads as due (a script gate running, a late timer). */
export const ROUTINE_OVERDUE_POLL_MS = 60_000
/** Each further overdue answer doubles the wait up to this: a slot held on purpose stops costing polls. */
export const ROUTINE_OVERDUE_MAX_POLL_MS = 10 * 60_000
/** A slot this close counts as due now: the server clamps an overdue job's `nextRunAt` to its own clock. */
const ROUTINE_DUE_NOW_MS = 1_000
/** How far ahead of the browser a server clock may run before a held slot reads as a future one. */
const ROUTINE_CLOCK_SKEW_MS = 20_000

/** What one query's re-reads remember between answers: the last answer, its earliest slot, the overdue wait. */
export interface RoutinesOverdueBackoff {
  answeredAt?: number
  earliest?: number
  delay?: number
}

/**
 * When to re-read the routines read model on its own: just after its earliest `nextRunAt`.
 * The `automation-change` event is the usual refresh; this is the fallback for one the stream
 * missed, so a fired slot never leaves the card saying it is still coming. `fetchedAt` is when
 * `data` arrived: the server floors an overdue job's `nextRunAt` to its own clock, so a slot due
 * by then is overdue, not 20 s away. An answer that arrives still due doubles the wait, up to
 * `ROUTINE_OVERDUE_MAX_POLL_MS`; a call while a fetch is in flight never advances it.
 */
export function routinesRefetchDelay(
  data: RoutinesResponse | undefined,
  now: number = Date.now(),
  fetchedAt: number = now,
  backoff: RoutinesOverdueBackoff = {},
  fetching = false,
): number | false {
  let earliest = Infinity
  for (const routine of data?.routines ?? []) {
    if (!routine.enabled || !routine.nextRunAt) continue
    const at = Date.parse(routine.nextRunAt)
    if (Number.isFinite(at) && at < earliest) earliest = at
  }
  if (earliest === Infinity) {
    backoff.answeredAt = backoff.earliest = backoff.delay = undefined
    return false
  }
  if (fetching) return backoff.delay ?? ROUTINE_OVERDUE_POLL_MS
  if (backoff.answeredAt !== fetchedAt) {
    // The previous slot came due and the server still names one about now: held there, even
    // when its clock runs ahead of this browser's.
    const held = backoff.earliest !== undefined && backoff.earliest <= fetchedAt && earliest <= fetchedAt + ROUTINE_CLOCK_SKEW_MS
    const due = earliest <= fetchedAt + ROUTINE_DUE_NOW_MS || held
    backoff.delay = !due ? undefined : backoff.delay === undefined ? ROUTINE_OVERDUE_POLL_MS : Math.min(backoff.delay * 2, ROUTINE_OVERDUE_MAX_POLL_MS)
    backoff.answeredAt = fetchedAt
    backoff.earliest = earliest
  }
  if (backoff.delay !== undefined) {
    // A held slot must not mask another routine's slot still ahead: re-read just after that one.
    let ahead = Infinity
    for (const routine of data?.routines ?? []) {
      if (!routine.enabled || !routine.nextRunAt) continue
      const at = Date.parse(routine.nextRunAt)
      if (Number.isFinite(at) && at > fetchedAt + ROUTINE_CLOCK_SKEW_MS && at < ahead) ahead = at
    }
    const untilAhead = ahead + ROUTINE_DUE_SETTLE_MS - now
    return untilAhead > 0 ? Math.min(backoff.delay, untilAhead) : backoff.delay
  }
  const wait = earliest + ROUTINE_DUE_SETTLE_MS - now
  return wait > 0 ? Math.min(wait, 2 ** 31 - 1) : ROUTINE_OVERDUE_POLL_MS
}

const overdueBackoffs = new WeakMap<object, RoutinesOverdueBackoff>()

export function useWorkspaceRoutines(managerId: string | undefined, goalId?: string) {
  return useQuery({
    queryKey: managerId
      ? goalQueryKeys.routines(managerId, goalId)
      : ['workspace', 'managers', 'none', 'routines', 'all'],
    queryFn: ({ signal }) => getWorkspaceRoutines(managerId!, { ...(goalId !== undefined ? { goalId } : {}), signal }),
    enabled: Boolean(managerId),
    refetchInterval: (query) => {
      let backoff = overdueBackoffs.get(query)
      if (!backoff) overdueBackoffs.set(query, backoff = {})
      return routinesRefetchDelay(query.state.data, Date.now(), query.state.dataUpdatedAt, backoff, query.state.fetchStatus === 'fetching')
    },
  })
}

export function useGoalBranchSessions(
  managerId: string | undefined,
  goalId: string | undefined,
  projectId: string | undefined,
  runId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey:
      managerId && goalId && projectId && runId
        ? goalQueryKeys.branchSessions(managerId, goalId, projectId, runId)
        : ['workspace', 'managers', 'none', 'goals', 'none', 'branch-sessions', 'none', 'none'],
    queryFn: ({ signal }) => getGoalBranchSessions(managerId!, goalId!, projectId!, runId!, { signal }),
    enabled: Boolean(enabled && managerId && goalId && projectId && runId),
    refetchInterval: (query) => (query.state.data?.sessions.some((s) => s.state === 'running') ? 10_000 : false),
  })
}

// ---- live updates ----------------------------------------------------------------------------

const GOAL_REFRESH_MS = 300
const staleGoalKeys = new Map<string, QueryKey>()
let goalRefreshTimer: ReturnType<typeof setTimeout> | undefined

function scheduleGoalRefresh(client: QueryClient, keys: readonly QueryKey[]): void {
  for (const key of keys) staleGoalKeys.set(JSON.stringify(key), key)
  if (goalRefreshTimer !== undefined) return
  goalRefreshTimer = setTimeout(() => {
    goalRefreshTimer = undefined
    const due = [...staleGoalKeys.values()]
    staleGoalKeys.clear()
    for (const queryKey of due) void client.invalidateQueries({ queryKey, exact: true })
  }, GOAL_REFRESH_MS)
}

/**
 * A task changed: re-read every routine read model that lists it with another state. The read
 * model derives a run's state from its task, but only `automation-change` refetched it, so a run
 * stayed "Queued" after its task started. `task` undefined = the task was deleted.
 */
export function noteRoutineTaskChanged(client: QueryClient, projectId: string, runId: string, task: TaskStateInput | undefined): void {
  const outcome = task && routineOutcomeOfTask(task)
  const keys: QueryKey[] = []
  for (const [key, data] of client.getQueriesData<RoutinesResponse>({ queryKey: ['workspace', 'managers'] })) {
    if (key[3] !== 'routines' || !data?.routines) continue
    const stale = data.routines.some((routine) => routine.runs.some((run) =>
      run.destination.kind === 'task' && run.destination.projectId === projectId && run.destination.runId === runId
      && outcome !== run.outcome))
    if (stale) keys.push(key)
  }
  if (keys.length > 0) scheduleGoalRefresh(client, keys)
}

/**
 * `goal-change` (`{ managerId }`): a workspace's goals were written (a task or routine linked or
 * unlinked, a goal created, edited, done or deleted). Re-read its goal list, every open goal
 * detail, and any open branch-sessions projection; chat and memory have their own events.
 */
export function applyGoalChange(client: QueryClient, data: string): void {
  let managerId: unknown
  try {
    managerId = (JSON.parse(data) as { managerId?: unknown }).managerId
  } catch {
    return
  }
  if (typeof managerId !== 'string') return
  const affected = client
    .getQueryCache()
    .findAll({ queryKey: goalQueryKeys.list(managerId) })
    .map((query) => query.queryKey)
    .filter((key) => key.length <= 5 || (key.length === 8 && key[5] === 'branch-sessions'))
  scheduleGoalRefresh(client, [goalQueryKeys.list(managerId), ...affected])
}

/**
 * A run changed (created, its state moved, it finished): the goals and open branch-sessions tabs
 * that list it re-read, so their task panel, sessions ledger, dots and counts follow without
 * waiting for a poll. A dispatched child is in no goal's taskRefs: `lineage` (its dispatch parent and
 * root) finds the goal that tracks it, and a goal's own task rows name it once listed.
 */
export function noteGoalTaskChanged(client: QueryClient, projectId: string, runId: string, lineage: readonly (string | undefined)[] = []): void {
  const ids = new Set([runId, ...lineage.filter((id): id is string => Boolean(id))])
  const same = (ref: { projectId: string; runId: string } | undefined) => ref?.projectId === projectId && ref.runId === runId
  const tracks = (ref: { projectId: string; runId: string } | undefined) => ref?.projectId === projectId && ids.has(ref.runId)
  const names = (goal: Pick<GoalSummary, 'taskRefs' | 'attention'>) =>
    goal.taskRefs.some(tracks) || goal.attention?.tasks.some(same)
  const keys: QueryKey[] = []
  const matchedGoals = new Set<string>()
  const branchSessionQueries: Array<[QueryKey, GoalBranchSessionsResponse]> = []
  for (const [key, data] of client.getQueriesData<GoalDetailResponse | GoalListResponse | GoalBranchSessionsResponse>({ queryKey: ['workspace', 'managers'] })) {
    if (key[3] !== 'goals' || !data) continue
    if (key.length === 5 && 'goal' in data && (names(data.goal) || data.tasks?.some(same))) {
      keys.push(key, goalQueryKeys.list(String(key[2])))
      matchedGoals.add(`${String(key[2])}/${String(key[4])}`)
    }
    if (key.length === 4 && 'goals' in data && data.goals.some(names)) keys.push(key)
    if (key.length === 8 && key[5] === 'branch-sessions' && 'sessions' in data) {
      branchSessionQueries.push([key, data])
    }
  }
  for (const [key, data] of branchSessionQueries) {
    const goalKey = `${String(key[2])}/${String(key[4])}`
    if (matchedGoals.has(goalKey) || data.sessions.some(same)) keys.push(key)
  }
  if (keys.length > 0) scheduleGoalRefresh(client, keys)
}
