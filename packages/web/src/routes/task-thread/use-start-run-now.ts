import { useMutation, useQueryClient } from '@tanstack/react-query'

import { ApiError, promoteRun, startRunNow } from '@/api/client'
import { queryKeys } from '@/api/queries'
import { toast } from '@/components/ui/toaster'

/** A 409 means the run left the queue under the click (it started, or was cancelled): refresh
 *  the list and say so calmly (no danger tone). It is an expected outcome, not a crash report. */
export function queueRaceToast(error: Error, refresh: () => void) {
  const raced = error instanceof ApiError && error.status === 409
  if (raced) refresh()
  if (raced) toast('This task already left the queue.', { expected: true })
  else toast(error.message, { tone: 'danger' })
}

/** The queued placeholder's "Start now" (`POST /runs/:id/start-now`): skip the `maxParallel` cap. */
export function useStartRunNow(runId: string, projectId?: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => startRunNow(runId, projectId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
    onError: (error: Error) => queueRaceToast(error, () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })),
  })
}

/** The queued placeholder's "Run First" (`POST /runs/:id/promote`): take the next free slot, never past a cap. */
export function usePromoteRun(runId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => promoteRun(runId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
    onError: (error: Error) => queueRaceToast(error, () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })),
  })
}
