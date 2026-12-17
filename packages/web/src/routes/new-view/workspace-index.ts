import { useQueries } from '@tanstack/react-query'
import { useMemo } from 'react'

import { getGoals, getWorkspaceRoutines, goalQueryKeys } from '@/api/goals'
import type { GoalListResponse, GoalSummary, GoalTaskEntry, ManagerSummary, Routine, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { useWorkspaces } from './new-view-sidebar'

/**
 * What the cross-workspace pages (`/w/now`, `/w/tasks`, ⌘K) know about every workspace at once:
 * its goals and, on request, its routines. One query per workspace on the data layer's own keys,
 * so the sidebar and the goal pages share the cache.
 */
export interface WorkspaceIndex {
  workspaces: readonly ManagerSummary[]
  goals: ReadonlyMap<string, readonly GoalSummary[]>
  routines: ReadonlyMap<string, readonly Routine[]>
  /** Per workspace, per goal id: its tasks (the goal list's `checklistTasks`), which its branches group. */
  checklistTasks?: ReadonlyMap<string, Readonly<Record<string, readonly GoalTaskEntry[]>>>
  loading: boolean
  confirmedEmpty: boolean
}

export function useWorkspaceIndex({ routines = false }: { routines?: boolean } = {}): WorkspaceIndex {
  const { workspaces, loading, confirmedEmpty } = useWorkspaces()
  // `combine` keeps each map's identity until a query's data changes, so callers can memo on it.
  const lists = useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: goalQueryKeys.list(workspace.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getGoals(workspace.id, { signal }),
    })),
    combine: (results) => results.map((result) => result.data),
  })
  const routineLists = useQueries({
    queries: (routines ? workspaces : []).map((workspace) => ({
      queryKey: goalQueryKeys.routines(workspace.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getWorkspaceRoutines(workspace.id, { signal }),
    })),
    combine: (results) => results.map((result) => result.data?.routines),
  })
  const goalMap = useMemo(() => byWorkspace(workspaces, lists.map((list) => list?.goals)), [workspaces, lists])
  const taskMap = useMemo(() => checklistTasksByWorkspace(workspaces, lists), [workspaces, lists])
  const routineMap = useMemo(() => byWorkspace(routines ? workspaces : [], routineLists), [routines, workspaces, routineLists])
  return useMemo(() => ({ workspaces, goals: goalMap, routines: routineMap, checklistTasks: taskMap, loading, confirmedEmpty }), [workspaces, goalMap, routineMap, taskMap, loading, confirmedEmpty])
}

function checklistTasksByWorkspace(workspaces: readonly ManagerSummary[], lists: readonly (GoalListResponse | undefined)[]) {
  return new Map(workspaces.map((workspace, position) => [workspace.id, lists[position]?.checklistTasks ?? {}]))
}

/** Pairs each workspace with its query's list, in the order the queries were built. */
export function byWorkspace<T>(workspaces: readonly ManagerSummary[], lists: readonly (readonly T[] | undefined)[]): Map<string, readonly T[]> {
  return new Map(workspaces.map((workspace, position) => [workspace.id, lists[position] ?? []]))
}

/** Where a task sits in the new view: its workspace and goal, or the reason it has none. */
export interface TaskPlace {
  workspace: ManagerSummary | undefined
  goal: GoalSummary | undefined
}

const taskKey = (projectId: string, runId: string) => `${projectId}/${runId}`

/**
 * Places every task (prototype `narrow`, `classic-same`): a goal's link wins; then a workspace that
 * started or follows it; then the smallest workspace whose projects cover its project, where it reads
 * as "Started in the classic view". A task no workspace sees has no place.
 */
export function placeTasks(runs: readonly Pick<RunIndexEntry, 'projectId' | 'id'>[], index: Pick<WorkspaceIndex, 'workspaces' | 'goals'>): Map<string, TaskPlace> {
  const byGoal = new Map<string, { workspace: ManagerSummary; goal: GoalSummary }>()
  const byFollow = new Map<string, ManagerSummary>()
  for (const workspace of index.workspaces) {
    for (const goal of index.goals.get(workspace.id) ?? []) {
      for (const ref of goal.taskRefs) {
        const key = taskKey(ref.projectId, ref.runId)
        if (!byGoal.has(key)) byGoal.set(key, { workspace, goal })
      }
    }
    for (const key of workspace.followedTasks) if (!byFollow.has(key)) byFollow.set(key, workspace)
  }
  const coverage = (workspace: ManagerSummary, projectId: string) =>
    workspace.projects === 'all' ? Number.MAX_SAFE_INTEGER : workspace.projects.includes(projectId) ? workspace.projects.length : undefined
  const places = new Map<string, TaskPlace>()
  for (const run of runs) {
    const key = taskKey(run.projectId, run.id)
    const linked = byGoal.get(key)
    if (linked) {
      places.set(key, linked)
      continue
    }
    const followed = byFollow.get(key)
    if (followed) {
      places.set(key, { workspace: followed, goal: undefined })
      continue
    }
    let best: { workspace: ManagerSummary; size: number } | undefined
    for (const workspace of index.workspaces) {
      const size = coverage(workspace, run.projectId)
      if (size !== undefined && (best === undefined || size < best.size)) best = { workspace, size }
    }
    places.set(key, { workspace: best?.workspace, goal: undefined })
  }
  return places
}

export const placeOf = (places: ReadonlyMap<string, TaskPlace>, projectId: string, runId: string): TaskPlace =>
  places.get(taskKey(projectId, runId)) ?? { workspace: undefined, goal: undefined }
