import type { RunRecord } from '@open-mercato/cezar-api-client'

import { useRunChanges } from '@/api/queries'

/**
 * The Changes tab's count: the run's `diffStat` snapshot, except once its worktree was reclaimed.
 * Then it is what `/changes` can show from the kept branch, and no count while that is unknown or
 * when nothing can be shown (the branch is gone too), so a count never sits over an empty tab.
 */
export function changesCount(
  run: Pick<RunRecord, 'diffStat' | 'worktreeReclaimedAt'>,
  reclaimed: { files: number } | 'unavailable' | undefined,
): number {
  if (run.worktreeReclaimedAt === undefined) return run.diffStat?.files ?? 0
  return reclaimed === undefined || reclaimed === 'unavailable' ? 0 : reclaimed.files
}

/** {@link changesCount} for one run; reads `/changes` only for a reclaimed worktree (the tab shares the query). */
export function useChangesCount(run: Pick<RunRecord, 'id' | 'diffStat' | 'worktreeReclaimedAt'>): number {
  const reclaimed = run.worktreeReclaimedAt !== undefined
  const changes = useRunChanges(reclaimed ? run.id : undefined)
  return changesCount(run, changes.isError ? 'unavailable' : changes.data ? { files: changes.data.stat.files } : undefined)
}
