import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { useMemo, useState } from 'react'

import { useGoals } from '@/api/goals'
import { useManagerUserMessages } from '@/api/managers'
import { useBriefRuns } from '@/api/new-view-runs'

import { useSeenAt } from './seen-at'
import { predictWorkspaceActions, userRequests, type WorkspacePrediction } from './workspace-predictions-model'

// The pure model lives beside it so its tests load no API client.
export { MAX_PREDICTIONS, predictWorkspaceActions } from './workspace-predictions-model'
export type { WorkspacePrediction, WorkspacePredictionIcon } from './workspace-predictions-model'

function localMidnight(date: Date): string {
  const midnight = new Date(date)
  midnight.setHours(0, 0, 0, 0)
  return midnight.toISOString()
}

export interface WorkspacePredictionOptions {
  /** Texts a row must never echo: the composer's current draft and the last request sent from it. */
  exclude?: readonly (string | undefined)[]
}

/** No workspace (the composer has no target yet): no rows. */
export function useWorkspacePredictions(workspace: ManagerSummary | undefined, _options: WorkspacePredictionOptions = {}): { predictions: WorkspacePrediction[]; loading: boolean } {
  const id = workspace?.id ?? ''
  const goals = useGoals(workspace?.id)
  const userMessages = useManagerUserMessages(id, Boolean(workspace))
  // The same query key as the home's activity line, so both read one cached brief.
  const [selection] = useSeenAt(id)
  const [today] = useState(() => localMidnight(new Date()))
  const since = selection?.since ?? today
  const brief = useBriefRuns(id, since, selection && {
    since,
    tasksSeenThrough: selection.tasksSeenThrough,
    seenFacts: selection.seenFacts.map(({ id }) => id),
  })
  const predictions = useMemo(() => predictWorkspaceActions({
    workspaceId: id,
    goals: goals.data?.goals ?? [],
    tasks: goals.data?.checklistTasks ?? {},
    changes: brief.data?.changes ?? [],
    userMessages: userRequests(userMessages.data),
  }, Date.now()), [id, goals.data, brief.data, userMessages.data])
  return workspace ? { predictions, loading: goals.isPending } : { predictions: [], loading: false }
}
