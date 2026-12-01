import type {
  ApplySetupInput,
  SetupBranchesResponse,
  SetupPlanResponse,
  SetupResultResponse,
  SetupStatus,
  SetupSuggestion,
  SetupWorkspace,
} from '@open-mercato/cezar-api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useHealth } from './queries'
import { cez, unwrap } from './client'

export type { ApplySetupInput, SetupPlanResponse, SetupStatus, SetupSuggestion, SetupWorkspace }

/** The new view's first-visit plan and its reversible step (spec 2026-11-26-manager-workspace, F7). */
const setup = () => cez.api.v1.workspace['new-view'].setup
const PATH = '/workspace/new-view/setup'

export const setupQueryKey = ['workspace', 'new-view', 'setup'] as const

export async function getSetupPlan(opts?: { signal?: AbortSignal }): Promise<SetupPlanResponse> {
  return unwrap(await setup().$get({}, { init: { signal: opts?.signal } }), PATH)
}

export function useSetupPlan(enabled = true) {
  const managers = useHealth().data?.capabilities.managers === true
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
    onSuccess: async () => {
      // Goals and their routines moved under new goals: every workspace's lists re-read.
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'managers'] })
      await queryClient.invalidateQueries({ queryKey: setupQueryKey })
    },
  })
}

export function useApplySetup() {
  return useSetupMutation(async (input: ApplySetupInput) => unwrap(await setup().apply.$post({ json: input }), `${PATH}/apply`))
}

export function useSkipSetup() {
  return useSetupMutation(async (_: void) => unwrap(await setup().skip.$post(), `${PATH}/skip`))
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
