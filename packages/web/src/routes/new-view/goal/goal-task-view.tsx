import { ArrowLeftIcon } from 'lucide-react'
import { lazy, Suspense } from 'react'
import { Link } from 'react-router'

import { ProjectScopeProvider } from '@/api/project-scope-context'
import { useProjects } from '@/api/queries'
import { LoadingState } from '@/components/loading-state'
import { LinkScope } from '@/lib/project-router'

/** Classic's task workspace, lazy: the goal page should not pay for its diff and terminal chunks. */
const TaskWorkspace = lazy(() => import('@/routes/task-workspace/task-workspace').then((m) => ({ default: m.TaskWorkspaceRoute })))

/**
 * A goal's task, opened in place of the goal's chat (prototype `taskView`, scenario `taskview`):
 * the task workspace itself, scoped to the task's project, with a way back to the chat.
 */
export function GoalTaskView({ projectId, view, backTo }: { projectId: string; view: 'changes' | undefined; backTo: string }) {
  const projects = useProjects()
  if (!projects.data && !projects.isError) return <LoadingState label="Loading task…" />
  // The boot project mounts unscoped, as `ProjectScopeRoute` does: its API calls stay `/api/v1/…`.
  const scopeId = projects.data?.bootProject === projectId ? null : projectId
  return (
    <div data-slot="goal-task-view" className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 py-1.5 md:px-6">
        <Link to={backTo} className="inline-flex items-center gap-1 rounded-md text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50" data-slot="goal-task-back">
          <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
          Back to the goal’s chat
        </Link>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ProjectScopeProvider projectId={scopeId}>
          <LinkScope projectId={projectId}>
            <Suspense fallback={<LoadingState label="Loading task…" />}>
              <TaskWorkspace {...(view ? { view } : {})} />
            </Suspense>
          </LinkScope>
        </ProjectScopeProvider>
      </div>
    </div>
  )
}
