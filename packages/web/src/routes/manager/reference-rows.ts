import { useQueries } from '@tanstack/react-query'
import { useContext } from 'react'

import { runReferenceQuery, ScopedRunReferences } from '@/api/new-view-runs'
import { useRunsIndex } from '@/api/queries'

export type ReferenceRowsTarget = { projectId: string } & ({ runId: string } | { pr: string })

/** The new view looks up only the runs named by what it renders. Classic shares its existing index. */
export function useReferenceRows(targets: readonly ReferenceRowsTarget[]) {
  const scoped = useContext(ScopedRunReferences)
  const index = useRunsIndex(!scoped && targets.length > 0)
  const matches = useQueries({
    queries: scoped ? targets.map(({ projectId, ...target }) => runReferenceQuery(projectId, target)) : [],
    combine: (queries) => ({
      runs: queries.flatMap((query) => query.data?.runs ?? []),
      isPending: queries.some((query) => query.isPending),
    }),
  })
  return scoped
    ? { ...matches, truncated: [] }
    : { runs: index.data?.runs, isPending: targets.length > 0 && index.isPending, truncated: index.data?.truncated ?? [] }
}
