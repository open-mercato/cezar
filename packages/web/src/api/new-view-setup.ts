import { sortJobSchema } from '@open-mercato/cezar-api-client'
import type {
  ApplySetupInput,
  ApplySortResponse,
  MigrationProposal,
  SaveSortInput,
  SortAccount,
  SortFailure,
  SortGoal,
  SortItem,
  SortJob,
  SortJobGoal,
  SortStateResponse,
  SetupBranchesResponse,
  SetupPlanResponse,
  SetupResultResponse,
  SetupStatus,
  SetupSuggestion,
  SetupWorkspace,
} from '@open-mercato/cezar-api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useHealth } from './queries'
import { cez, unwrap } from './client'

export type { ApplySetupInput, ApplySortResponse, MigrationProposal, SaveSortInput, SetupPlanResponse, SetupStatus, SetupSuggestion, SetupWorkspace, SortAccount, SortFailure, SortGoal, SortItem, SortJob, SortJobGoal, SortStateResponse }

/** The new view's first-visit plan and its reversible step (spec 2026-11-26-manager-workspace, F7). */
const setup = () => cez.api.v1.workspace['new-view'].setup
const PATH = '/workspace/new-view/setup'

export const setupQueryKey = ['workspace', 'new-view', 'setup'] as const

export async function getSetupPlan(opts?: { signal?: AbortSignal }): Promise<SetupPlanResponse> {
  return unwrap(await setup().$get({}, { init: { signal: opts?.signal } }), PATH)
}

/** Whether the plan can be read at all: it lives with managers (`unknown` while health loads). */
export function useSetupAvailability(): 'on' | 'off' | 'unknown' {
  const health = useHealth().data
  if (!health) return 'unknown'
  return health.capabilities.managers === true ? 'on' : 'off'
}

export function useSetupPlan(enabled = true) {
  const managers = useSetupAvailability() === 'on'
  return useQuery({
    queryKey: setupQueryKey,
    queryFn: ({ signal }) => getSetupPlan({ signal }),
    enabled: enabled && managers,
    staleTime: 30_000,
  })
}

function useSetupMutation<T>(run: (input: T) => Promise<SetupResultResponse>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      // Goals and their routines moved under new goals: every workspace's lists re-read. Not awaited,
      // so the caller's own next step (finished screen, navigate) lands before the plan flips.
      void queryClient.invalidateQueries({ queryKey: ['workspace', 'managers'] })
      void queryClient.invalidateQueries({ queryKey: setupQueryKey })
    },
  })
}

export function useApplySetup() {
  return useSetupMutation(async (input: ApplySetupInput) => unwrap(await setup().apply.$post({ json: input }), `${PATH}/apply`))
}

/** The first run started a workspace from nothing, so the first-visit review is not offered afterwards. */
export function useMarkSetupFresh() {
  return useSetupMutation(async (managerId: string) => unwrap(await setup().fresh.$post({ query: { managerId } }), `${PATH}/fresh`))
}

export function useUndoSetup() {
  return useSetupMutation(async (_: void) => unwrap(await setup().undo.$post(), `${PATH}/undo`))
}

/** HEAD and local branches of one project, for the first run's branch select. */
export function useProjectBranches(projectId: string | undefined) {
  return useQuery({
    queryKey: ['workspace', 'new-view', 'branches', projectId ?? 'none'],
    queryFn: async ({ signal }): Promise<SetupBranchesResponse> =>
      unwrap(
        await setup().branches[':projectId'].$get({ param: { projectId: encodeURIComponent(projectId!) } }, { init: { signal } }),
        `${PATH}/branches/${projectId}`,
      ),
    enabled: Boolean(projectId),
    staleTime: 60_000,
  })
}

/** Migration sort (AI-SORTING.md § 1): the review lives on the server, so a reload keeps it. */
const sort = () => cez.api.v1.workspace['new-view'].sort
const SORT_PATH = '/workspace/new-view/sort'
export const sortQueryKey = ['workspace', 'new-view', 'sort'] as const

export function useSortState(enabled = true) {
  const managers = useSetupAvailability() === 'on'
  return useQuery({
    queryKey: sortQueryKey,
    queryFn: async ({ signal }): Promise<SortStateResponse> => unwrap(await sort().$get({}, { init: { signal } }), SORT_PATH),
    enabled: enabled && managers,
    staleTime: 30_000,
  })
}

/** Writes the answer into the sort state, so the review shows it without a second read. */
function useSortWrite<T>(run: (input: T) => Promise<MigrationProposal | null>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: run,
    onSuccess: (proposal) => {
      queryClient.setQueryData<SortStateResponse>(sortQueryKey, (old) => (old ? { ...old, proposal } : old))
    },
  })
}

export type ProposeSortArgs = 'ai' | 'project' | { mode: 'ai' | 'project'; accountId?: string }

export function useProposeSort() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: ProposeSortArgs): Promise<MigrationProposal> => {
      const json = typeof input === 'string' ? { mode: input } : { mode: input.mode, ...(input.accountId ? { accountId: input.accountId } : {}) }
      return unwrap(await sort().propose.$post({ json }), `${SORT_PATH}/propose`)
    },
    onSuccess: (proposal) => {
      queryClient.setQueryData<SortStateResponse>(sortQueryKey, (old) => (old ? { ...old, proposal } : old))
      // Refresh account holds/availability when a sort finishes or records a new limit.
      void queryClient.invalidateQueries({ queryKey: sortQueryKey })
    },
  })
}

export function useStartSort() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (input: ProposeSortArgs): Promise<SortJob> => {
      const json = typeof input === 'string' ? { mode: input } : { mode: input.mode, ...(input.accountId ? { accountId: input.accountId } : {}) }
      return unwrap(await sort().start.$post({ json }), `${SORT_PATH}/start`)
    },
    onSuccess: (job) => {
      queryClient.setQueryData<SortStateResponse>(sortQueryKey, (old) => (old ? { ...old, job } : old))
    },
  })
}

/** One shared sort-events stream: subscribers ref-count it so the cockpit never holds more than one. */
type SortJobListener = (job: SortJob) => void
const sortJobListeners = new Set<SortJobListener>()
let sortJobSource: EventSource | null = null

function onSortJobMessage(event: MessageEvent<string>): void {
  let raw: unknown
  try {
    raw = JSON.parse(event.data)
  } catch {
    return
  }
  const parsed = sortJobSchema.safeParse(raw)
  if (!parsed.success) return
  for (const listener of [...sortJobListeners]) listener(parsed.data)
}

/** Subscribe to sort job frames; the EventSource opens on the first subscriber and closes on the last. */
export function subscribeSortJobEvents(listener: SortJobListener): () => void {
  const Source = globalThis.EventSource
  if (typeof Source === 'undefined') return () => undefined
  sortJobListeners.add(listener)
  if (!sortJobSource) {
    sortJobSource = new Source('/api/v1/workspace/new-view/sort/events', { withCredentials: true })
    sortJobSource.addEventListener('job', onSortJobMessage as EventListener)
  }
  return () => {
    if (!sortJobListeners.delete(listener) || sortJobListeners.size > 0 || !sortJobSource) return
    sortJobSource.removeEventListener('job', onSortJobMessage as EventListener)
    sortJobSource.close()
    sortJobSource = null
  }
}

/** Stream real sort progress (`batch`, `place`, `merge`, `ready`, `failed`) over SSE into `sortQueryKey`. */
export function useSortJobEvents(enabled: boolean): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    return subscribeSortJobEvents((job) => {
      queryClient.setQueryData<SortStateResponse>(sortQueryKey, (old) => (old ? { ...old, job } : old))
      if (job.status === 'ready' || job.status === 'failed') {
        void queryClient.invalidateQueries({ queryKey: sortQueryKey })
      }
    })
  }, [enabled, queryClient])
}

export function useSaveSort() {
  return useSortWrite(async (input: SaveSortInput) => unwrap(await sort().$put({ json: input }), SORT_PATH))
}

export function useDropSort() {
  return useSortWrite(async (_: void) => {
    unwrap(await sort().$delete(), SORT_PATH)
    return null
  })
}

export function useApplySort() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (newWorkspaceId: string | undefined): Promise<ApplySortResponse> =>
      unwrap(await sort().apply.$post({ json: newWorkspaceId ? { newWorkspaceId } : {} }), `${SORT_PATH}/apply`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['workspace', 'managers'] })
      void queryClient.invalidateQueries({ queryKey: setupQueryKey })
      void queryClient.invalidateQueries({ queryKey: sortQueryKey })
    },
  })
}
