import { useQuery } from '@tanstack/react-query'
import { createContext } from 'react'

import { cez, unwrap } from './client'

export const ScopedRunReferences = createContext(false)

export const newViewRunKeys = {
  all: ['workspace', 'new-view-runs'] as const,
  now: ['workspace', 'new-view-runs', 'now'] as const,
  briefs: ['workspace', 'new-view-runs', 'brief'] as const,
  briefWorkspace: (id: string) => ['workspace', 'new-view-runs', 'brief', id] as const,
  brief: (id: string, since: string) => ['workspace', 'new-view-runs', 'brief', id, since] as const,
  references: ['workspace', 'new-view-runs', 'reference'] as const,
}

export const nowRunsQuery = {
  queryKey: newViewRunKeys.now,
  queryFn: async ({ signal }: { signal: AbortSignal }) => unwrap(
    await cez.api.v1.workspace['new-view']['now-runs'].$get({}, { init: { signal } }),
    '/workspace/new-view/now-runs',
  ),
}

export function useNowRuns() {
  return useQuery(nowRunsQuery)
}

export function useBriefRuns(id: string, since: string) {
  return useQuery({
    queryKey: newViewRunKeys.brief(id, since),
    queryFn: async ({ signal }) => unwrap(
      await cez.api.v1.workspace.managers[':id']['brief-runs'].$get({ param: { id }, query: { since } }, { init: { signal } }),
      '/workspace/managers/:id/brief-runs',
    ),
  })
}

type RunReference = { runId: string } | { pr: string }

export function runReferenceQuery(projectId: string, target: RunReference) {
  return {
    queryKey: [...newViewRunKeys.references, projectId, target] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => unwrap(
      await cez.api.v1.workspace['new-view']['run-reference'].$get({ query: { projectId, ...target } }, { init: { signal } }),
      '/workspace/new-view/run-reference',
    ),
  }
}

export function useRunReference(projectId: string | undefined, runId: string | undefined) {
  return useQuery({
    ...runReferenceQuery(projectId ?? '', { runId: runId ?? '' }),
    enabled: Boolean(projectId && runId),
  })
}
