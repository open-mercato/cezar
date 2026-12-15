import { useQueries } from '@tanstack/react-query'
import { useState } from 'react'
import { Navigate, useLocation, useParams } from 'react-router'

import { getGoals, goalQueryKeys } from '@/api/goals'
import { LoadingState } from '@/components/loading-state'
import { useOpenFeedback } from '@/components/open-feedback'

import { useNewViewPhone } from './new-view-shell'
import { GoalTaskView, type TaskView } from './goal/goal-task-view'
import { TaskHandOffButton } from './task-hand-off'
import { useWorkspaces } from './new-view-sidebar'
import { backLabel, goalTaskPath, lastNewViewPage, NEW_VIEW_HOME, NEW_VIEW_TASKS, type TaskFrom } from './paths'

/** Classic's sub-page names → the task workspace's views (`routes.tsx`, `/p/:project/tasks/:id/…`). */
const VIEW_OF: Record<string, TaskView | 'notes' | undefined> = {
  notes: 'notes',
  chat: 'session',
  changes: 'changes',
  files: 'files',
  graph: 'graph',
  commits: 'commits',
  preview: 'browser',
  assets: 'assets',
  terminal: 'terminal',
}

/** The goal a task is linked to, across every workspace; `undefined` while the goal lists load. */
export function useTaskGoal(projectId: string, runId: string): { workspaceId: string; goalId: string } | null | undefined {
  const { workspaces, loading } = useWorkspaces()
  const lists = useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: goalQueryKeys.list(workspace.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getGoals(workspace.id, { signal }),
    })),
  })
  if (loading || lists.some((list) => list.isPending)) return undefined
  for (const [index, list] of lists.entries()) {
    const goal = list.data?.goals.find((candidate) => candidate.taskRefs.some((ref) => ref.projectId === projectId && ref.runId === runId))
    if (goal) return { workspaceId: workspaces[index]!.id, goalId: goal.id }
  }
  return null
}

/**
 * `/w/tasks/:projectId/:id/…`: every task the new view opens (prototype `openTask`). A goal's task
 * opens inside its goal's page; any other task here, in the new view's frame, with a way back to
 * the page it was opened from.
 */
export function NewViewTaskRoute() {
  const { projectId = '', id = '', sub } = useParams()
  const location = useLocation()
  const phone = useNewViewPhone()
  // A link that named no origin (a chat chip, a deep link) returns to the last new-view page shown.
  const from = phone ? undefined : (location.state as TaskFrom | null)?.from ?? lastNewViewPage() ?? undefined
  const lookup = useTaskGoal(projectId, id)
  // Goal lists that never settle must not hide the task: past the wait it opens here without one,
  // and stays here when they arrive later, so a late list never moves a reader away mid-task.
  const { slow } = useOpenFeedback(lookup === undefined)
  const taskKey = `${projectId}/${id}`
  const [openedWithoutGoal, setOpenedWithoutGoal] = useState<string | undefined>(undefined)
  if (slow && openedWithoutGoal !== taskKey) setOpenedWithoutGoal(taskKey)
  const goal = slow || openedWithoutGoal === taskKey ? null : lookup
  const { workspaces } = useWorkspaces()
  if (goal === undefined) return <LoadingState label="Loading task…" />
  const page = sub ?? (location.pathname.includes('/commits/') ? 'commits' : location.pathname.includes('/assets/') ? 'assets' : undefined)
  // The goal page shows a task's activity or its changes; deeper views stay on this page.
  if (goal && (page === undefined || page === 'chat' || page === 'changes')) {
    const to = goalTaskPath(goal.workspaceId, goal.goalId, projectId, id, page === 'changes' ? 'changes' : undefined)
    return <Navigate to={`${to}${location.search}${location.hash}`} replace state={from ? { from } : location.state} />
  }
  const back = from ?? (phone ? NEW_VIEW_HOME : NEW_VIEW_TASKS)
  // `data-fill-page` makes the shell clip instead of scrolling; min-w-0 lets flex children
  // shrink so long status lines and asset rows cannot widen the page.
  return (
    <div data-slot="new-view-task-page" data-fill-page="" className="flex h-full min-h-0 min-w-0 flex-col overflow-clip">
      <GoalTaskView key={`${projectId}/${id}`} projectId={projectId} view={page ? VIEW_OF[page] : undefined} backTo={back} backText={backLabel(back)} workspace={goal ? workspaces.find((entry) => entry.id === goal.workspaceId) : undefined} headerActions={<TaskHandOffButton projectId={projectId} runId={id} />} />
    </div>
  )
}
