import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { useMemo } from 'react'

import { useGoals } from '@/api/goals'
import { useManagerUserMessages } from '@/api/managers'

import { lastUserRequest, predictWorkspaceActions, type WorkspacePrediction } from './workspace-predictions-model'

// The pure model lives beside it so its tests load no API client.
export { MAX_PREDICTIONS, predictWorkspaceActions } from './workspace-predictions-model'
export type { WorkspacePrediction, WorkspacePredictionIcon } from './workspace-predictions-model'

export interface WorkspacePredictionOptions {
  /** Texts a row must never echo, e.g. the composer's current draft. The last sent request is always excluded. */
  exclude?: readonly (string | undefined)[]
}

/** No workspace (the composer has no target yet): no rows and no requests. */
export function useWorkspacePredictions(
  workspace: ManagerSummary | undefined,
  options: WorkspacePredictionOptions = {},
): { predictions: WorkspacePrediction[]; loading: boolean } {
  const id = workspace?.id
  // Both queries are disabled without a workspace.
  const goals = useGoals(id)
  const userMessages = useManagerUserMessages(id ?? '', Boolean(id))
  const exclude = options.exclude ?? []
  const excludeKey = exclude.join('\u0000')
  const predictions = useMemo(() => {
    if (!id) return []
    return predictWorkspaceActions({
      workspaceId: id,
      goals: goals.data?.goals ?? [],
      tasks: goals.data?.checklistTasks ?? {},
      exclude: [...exclude, lastUserRequest(userMessages.data)],
    }, Date.now())
    // `excludeKey` stands for `exclude`, so a fresh array with the same texts reuses the rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, goals.data, userMessages.data, excludeKey])
  return id ? { predictions, loading: goals.isPending } : { predictions: [], loading: false }
}
