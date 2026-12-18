import { ArrowLeftIcon, FolderInputIcon } from 'lucide-react'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ProjectScopeProvider } from '@/api/project-scope-context'
import { useProjects } from '@/api/queries'
import { LoadingState } from '@/components/loading-state'
import { useOpenFeedback } from '@/components/open-feedback'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { LinkScope } from '@/lib/project-router'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { HeaderGitSlotContext } from '@/routes/task-git/header-git-slot'
import { RunHeaderChromeContext, type RunHeaderChrome } from '@/routes/task-thread/run-header-chrome'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from '../new-view-shell'
import { usePhoneBack } from '../phone-back'
import { PhoneWorkspaceMenu } from '../phone-workspace-chrome'
import { HeaderGitButton } from '../task/header-git-button'
import { BranchModeContext, type BranchMode } from '../task/branch-mode'
import { loadTaskWorkspace } from './prefetch-branch'
import { BranchPlaceholder } from '../task/branch-placeholder'

/** The task workspace's views (`layout-state.ts` `ViewId`). */
export type TaskView = 'session' | 'changes' | 'commits' | 'files' | 'browser' | 'graph' | 'assets' | 'terminal'

/** The handoff journal is its own page in Classic (`/tasks/:id/notes`), so it has its own mode here. */
const TaskNotes = lazy(() => import('@/routes/task-thread/task-notes').then((m) => ({ default: m.TaskNotesRoute })))

/** The task workspace in its chat-first arrangement (spec 2026-12-11-chat-first-task-view § 2),
 *  lazy: the goal page should not pay for its diff and terminal chunks. */
const TaskWorkspace = lazy(() => loadTaskWorkspace().then((m) => ({ default: m.ChatFirstTaskRoute })))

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
  goal,
  trail,
  branch,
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
  /** The goal the task belongs to: on desktop the task header leads with it as a breadcrumb
   *  (its title goes back, `menu` is the goal's own ▾), in place of the Back bar. */
  goal?: { title: string; icon?: ReactNode; menu?: ReactNode }
  /** Goal controls for the end of the task header (desktop). */
  trail?: ReactNode
  /** Show the task as its branch beside the goal chat: no task chat (item-879fef). */
  branch?: BranchMode | undefined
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
  // Desktop folds the Back bar into the task header (one row: goal › task); a phone, and the
  // Notes page (no run header), keep the bar.
  const ownBar = phone || view === 'notes'
  const canMove = Boolean(otherGoals && otherGoals.length > 0 && onMoveToGoal)
  const crumbClass = 'flex min-w-0 items-center gap-1 rounded-md px-1 py-px text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
  const crumbBody = <>{goal?.icon ?? <ArrowLeftIcon aria-hidden="true" className="size-3.5 shrink-0" />}<span className="truncate">{goal?.title ?? backText}</span></>
  const chrome: RunHeaderChrome | null = ownBar ? null : {
    // An open branch is a sub-view of the goal under its one header: no way "back" to show (item-879fef).
    lead: branch ? undefined : (
      <span data-slot="goal-task-crumb" className="-ml-1 flex min-w-0 max-w-full items-center gap-0.5">
        {goBack ? (
          <button type="button" data-slot="goal-task-back" title={backText} aria-label={backText} className={crumbClass} onClick={goBack}>{crumbBody}</button>
        ) : (
          <Link to={backTo} data-slot="goal-task-back" title={backText} aria-label={backText} className={crumbClass}>{crumbBody}</Link>
        )}
        {goal?.menu}
      </span>
    ),
    // The bar's extra buttons (the task's Hand off) ride the header's end on desktop.
    trail: headerActions && !branch ? <>{headerActions}{trail}</> : trail,
    menu: canMove ? (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger data-slot="goal-task-move" disabled={moving}>
          <FolderInputIcon aria-hidden="true" />
          Move to another goal
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent aria-label="Move to another goal" className="max-w-[260px]">
          {otherGoals!.map((other) => (
            <DropdownMenuItem key={other.id} data-slot={`goal-task-move-${other.id}`} onSelect={() => onMoveToGoal!(other.id)}>
              <span className="truncate">{other.title}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    ) : null,
  }
  // An opening branch shows what its row already said, never a bare spinner.
  const opening = branch?.summary ? <BranchPlaceholder branch={branch} /> : <LoadingState label="Loading task…" />
  return (
    <div data-slot="goal-task-view" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-clip">
      {ownBar ? <div className="flex min-w-0 items-center gap-2 border-b border-border px-4 py-1.5 md:px-6">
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
              {otherGoals.map((other) => (
                <SelectItem key={other.id} value={other.id}>{other.title}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {phone ? <PhoneWorkspaceMenu /> : null}
      </div> : null}
      {!projects.data && !projects.isError && !slowProjects && !scopedFallback ? opening : (
        // overflow-clip, not overflow-y-auto: pairing would make this a page-wide horizontal
        // scroller. The workspace columns own vertical scroll.
        <div className="min-h-0 min-w-0 flex-1 overflow-clip">
          <ProjectScopeProvider projectId={scopeId}>
            <LinkScope projectId={projectId}>
              {/* The new view's header git button (spec 2026-12-11-chat-first-task-view § 1); Classic
                  never sets the slot, so its header is unchanged. */}
              <HeaderGitSlotContext.Provider value={HeaderGitButton}>
                <RunHeaderChromeContext.Provider value={chrome}>
                  <BranchModeContext.Provider value={branch ?? null}>
                    <Suspense fallback={opening}>
                      {view === 'notes' ? <TaskNotes /> : <TaskWorkspace {...(view ? { view } : {})} />}
                    </Suspense>
                  </BranchModeContext.Provider>
                </RunHeaderChromeContext.Provider>
              </HeaderGitSlotContext.Provider>
            </LinkScope>
          </ProjectScopeProvider>
        </div>
      )}
    </div>
  )
}
