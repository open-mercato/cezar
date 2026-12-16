import { ArrowLeftIcon } from 'lucide-react'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ProjectScopeProvider } from '@/api/project-scope-context'
import { useProjects } from '@/api/queries'
import { LoadingState } from '@/components/loading-state'
import { useOpenFeedback } from '@/components/open-feedback'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { LinkScope } from '@/lib/project-router'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from '../new-view-shell'
import { usePhoneBack } from '../phone-back'
import { PhoneWorkspaceMenu } from '../phone-workspace-chrome'

/** The task workspace's views (`layout-state.ts` `ViewId`). */
export type TaskView = 'session' | 'changes' | 'commits' | 'files' | 'browser' | 'graph' | 'assets' | 'terminal'

/** The handoff journal is its own page in Classic (`/tasks/:id/notes`), so it has its own mode here. */
const TaskNotes = lazy(() => import('@/routes/task-thread/task-notes').then((m) => ({ default: m.TaskNotesRoute })))

/** Classic's task workspace, lazy: the goal page should not pay for its diff and terminal chunks. */
const TaskWorkspace = lazy(() => import('@/routes/task-workspace/task-workspace').then((m) => ({ default: m.TaskWorkspaceRoute })))

/**
 * A goal's task, opened in place of the goal's chat (prototype `taskView`, scenario `taskview`):
 * the task workspace itself, scoped to the task's project, with a way back to the chat and
 * an optional "Move to…" selector to re-file the task under another active goal (#uc=goal-edit).
 */
export function GoalTaskView({
  projectId,
  view,
  backTo,
  backText = 'Back to the goal’s chat',
  onBack,
  otherGoals,
  onMoveToGoal,
  moving = false,
  workspace,
  headerActions,
}: {
  projectId: string
  view: TaskView | 'notes' | undefined
  backTo: string
  backText?: string
  onBack?: () => void
  otherGoals?: ReadonlyArray<{ id: string; title: string }>
  onMoveToGoal?: (targetGoalId: string) => void
  moving?: boolean
  /** The task's workspace: its avatar leads the phone header, as on every other phone page (item-61b560). */
  workspace?: Pick<ManagerSummary, 'avatar' | 'mascot'> | undefined
  /** Extra header buttons beside "Move to…" (the task's Hand off). */
  headerActions?: ReactNode
}) {
  const projects = useProjects()
  // The project list only decides the API scope; past the wait the scoped spelling serves any project.
  const { slow: slowProjects } = useOpenFeedback(!projects.data && !projects.isError)
  // Latched: a project list arriving later must not re-scope (and remount) the open task.
  const [scopedFallback, setScopedFallback] = useState(false)
  if (slowProjects && !scopedFallback) setScopedFallback(true)
  const phone = useNewViewPhone()
  const phoneBack = usePhoneBack(backTo)
  // The boot project mounts unscoped, as `ProjectScopeRoute` does: its API calls stay `/api/v1/…`.
  const scopeId = !scopedFallback && projects.data?.bootProject === projectId ? null : projectId
  const backContents = <><ArrowLeftIcon aria-hidden="true" className="size-3.5" />{phone && !onBack ? phoneBack.label : backText}</>
  const goBack = onBack ?? (phone ? phoneBack.action : undefined)
  return (
    <div data-slot="goal-task-view" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
      <div className="flex min-w-0 items-center gap-2 border-b border-border px-4 py-1.5 md:px-6">
        {phone && workspace ? <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-6" sizes="24px" /> : null}
        {/* No Back on a phone: the bar's place tab names and opens the goal (item-a85792). */}
        {phone && !onBack ? null : goBack ? (
          <Button type="button" variant="ghost" size="sm" className="-ml-2 h-8 gap-1 px-2 text-meta text-muted-foreground" data-slot="goal-task-back" onClick={goBack}>
            {backContents}
          </Button>
        ) : (
          <Link to={phone ? phoneBack.to : backTo} replace={phone} className="inline-flex items-center gap-1 rounded-md text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50" data-slot="goal-task-back">
            {backContents}
          </Link>
        )}
        <span className="flex-1" />
        {headerActions}
        {otherGoals && otherGoals.length > 0 && onMoveToGoal ? (
          <Select value="" disabled={moving} onValueChange={onMoveToGoal}>
            <SelectTrigger size="sm" aria-label="Move to another goal" data-slot="goal-task-move" className="max-w-[200px] text-meta text-muted-foreground">
              <SelectValue placeholder="Move to…" />
            </SelectTrigger>
            <SelectContent>
              {otherGoals.map((goal) => (
                <SelectItem key={goal.id} value={goal.id}>{goal.title}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {phone ? <PhoneWorkspaceMenu /> : null}
      </div>
      {!projects.data && !projects.isError && !slowProjects && !scopedFallback ? <LoadingState label="Loading task…" /> : (
        // overflow-clip, not overflow-y-auto: pairing would make this a page-wide horizontal
        // scroller. The workspace columns own vertical scroll.
        <div className="min-h-0 min-w-0 flex-1 overflow-clip">
          <ProjectScopeProvider projectId={scopeId}>
            <LinkScope projectId={projectId}>
              <Suspense fallback={<LoadingState label="Loading task…" />}>
                {view === 'notes' ? <TaskNotes /> : <TaskWorkspace {...(view ? { view } : {})} />}
              </Suspense>
            </LinkScope>
          </ProjectScopeProvider>
        </div>
      )}
    </div>
  )
}
