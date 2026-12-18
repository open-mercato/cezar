import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { getRun } from '@/api/client'
import { useProjects } from '@/api/queries'

/** The branch pane's chunk (the chat-first task workspace); one import shared with its `lazy`. */
export const loadTaskWorkspace = () => import('../task/chat-first-task')

/**
 * Warm what opening a branch waits on, on hover or focus of its row or chip: the pane's chunk and
 * the run record, under the key the pane's own `useRun` reads (GoalTaskView mounts the boot
 * project unscoped, so its key segment is `default`). Errors are left to the pane's own read.
 */
export function usePrefetchBranch(): (task: { projectId: string; runId: string }) => void {
  const queryClient = useQueryClient()
  const bootProject = useProjects().data?.bootProject
  return useCallback(({ projectId, runId }) => {
    void loadTaskWorkspace().catch(() => undefined)
    const scope = projectId === bootProject ? 'default' : projectId
    void queryClient.prefetchQuery({
      queryKey: [scope, 'runs', 'detail', runId] as const,
      queryFn: ({ signal }) => getRun(runId, { signal }, scope),
      // Hovering down a list must not re-ask for a record it fetched moments ago.
      staleTime: 30_000,
    })
  }, [queryClient, bootProject])
}
