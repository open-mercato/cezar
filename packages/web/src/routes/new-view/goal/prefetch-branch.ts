import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect } from 'react'

import { getRun, getRunArtifacts, getRunChanges } from '@/api/client'
import { useProjects } from '@/api/queries'
import { preloadableRoute } from '@/lib/telemetry'

import { readBranchPane } from '../task/branch-pane-memory'

/** The branch pane's chunk (the chat-first task workspace). Preloadable: once loaded, opening a
 *  branch renders it at once instead of through a Suspense fallback and React's 300 ms reveal
 *  throttle, which held every open on "Opening the branch…" (#perf-instant-branch). */
export const taskWorkspace = preloadableRoute('new-view/chat-first-task', () => import('../task/chat-first-task').then((m) => m.ChatFirstTaskRoute))
export const loadTaskWorkspace = taskWorkspace.preload

/** Hovering down a list must not re-ask for what it fetched moments ago. */
const PREFETCH_STALE_MS = 30_000

/**
 * Warm what opening a branch waits on, on hover or focus of its row or chip: the pane's chunk,
 * the run record and the tool it opens on (Changes unless it was left on another; the Assets list
 * is cheap and always warmed), under the keys the pane's own queries read (GoalTaskView mounts
 * the boot project unscoped, so its key segment is `default`). Errors are left to the pane.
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
      staleTime: PREFETCH_STALE_MS,
    })
    void queryClient.prefetchQuery({
      queryKey: [scope, 'runs', 'artifacts', runId] as const,
      queryFn: ({ signal }) => getRunArtifacts(runId, { signal }, scope),
      staleTime: PREFETCH_STALE_MS,
    })
    if ((readBranchPane(runId) ?? 'changes') === 'changes') {
      void queryClient.prefetchQuery({
        queryKey: [scope, 'runs', 'changes', runId] as const,
        queryFn: ({ signal }) => getRunChanges(runId, { signal }, scope),
        staleTime: PREFETCH_STALE_MS,
        retry: false,
      })
    }
  }, [queryClient, bootProject])
}

/** Load the branch pane's chunk while the goal page idles, so even a first click that never
 *  hovered (keyboard, touch) finds it ready. */
export function usePreloadBranchPane(enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    const warm = () => void loadTaskWorkspace().catch(() => undefined)
    const idle = window.requestIdleCallback?.(warm, { timeout: 3000 })
    const timer = idle === undefined ? window.setTimeout(warm, 1000) : undefined
    return () => {
      if (idle !== undefined) window.cancelIdleCallback?.(idle)
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [enabled])
}
