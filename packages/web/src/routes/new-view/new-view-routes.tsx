import { MessageSquareIcon, PlusIcon, SettingsIcon, SparklesIcon } from 'lucide-react'
import { Link, Navigate, Route, Routes, useLocation, useParams, useSearchParams } from 'react-router'

import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useGoalDetail, useGoalMessages } from '@/api/goals'
import { lazyRoute } from '@/lib/telemetry'
import { useSetupPlan } from '@/api/new-view-setup'

import { briefRoute, goalRoute, nowRoute } from './cold-routes'
import { NewViewPage, useNewViewPhone, useWorkspaceCrumb } from './new-view-shell'
import { useWorkspaces } from './new-view-sidebar'
import { PhoneMore } from './phone-more'
import { PhoneWorkspaces } from './phone-workspaces'
import { activePhoneWorkspace, newViewHomeTarget, phoneNowDestination } from './phone-navigation'
import { PhoneHome } from './phone-home'
import { SayFirstRun } from './say-first-run'
import { DESKTOP_FOR_YOU, NEW_VIEW_FOR_YOU, NEW_VIEW_HOME, NEW_VIEW_NOW, NEW_VIEW_SETUP, NEW_VIEW_WELCOME, NOW_SCOPE_PARAM, rememberedWorkspace, standaloneWorkflowWorkspace, workspaceChatPath, workspacePath, workspaceSettingsPath } from './paths'
import { WorkspaceMoreMenu } from './workspace-merge-menu'

const DoneGoalsPage = lazyRoute('new-view/goal/done-goals', () => import('./goal/done-goals').then((module) => ({ default: module.DoneGoalsPage })))
const NewViewFirstRun = lazyRoute('new-view/first-run', () => import('./first-run').then((module) => ({ default: module.NewViewFirstRun })))
const NewViewFirstVisit = lazyRoute('new-view/first-visit', () => import('./first-visit').then((module) => ({ default: module.NewViewFirstVisit })))
const GoalPage = goalRoute.Route
const NewGoalPage = lazyRoute('new-view/new-goal-page', () => import('./new-goal-page').then((module) => ({ default: module.NewGoalPage })))
const NowPage = nowRoute.Route
const NewViewTaskRoute = lazyRoute('new-view/new-view-task-page', () => import('./new-view-task-page').then((module) => ({ default: module.NewViewTaskRoute })))
const PhoneTasksPage = lazyRoute('new-view/phone-tasks-page', () => import('./phone-tasks-page').then((module) => ({ default: module.PhoneTasksPage })))
const GoalTodoPage = lazyRoute('new-view/goal-todo-page', () => import('./goal-todo-page').then((module) => ({ default: module.GoalTodoPage })))
const ForYouPage = lazyRoute('new-view/for-you-page', () => import('./for-you-page').then((module) => ({ default: module.ForYouPage })))
const NewViewTasksTab = lazyRoute('new-view/new-view-tasks-tab', () => import('./new-view-tasks-tab').then((module) => ({ default: module.NewViewTasksTab })))
const RoutinesPage = lazyRoute('new-view/routines-page', () => import('./routines-page').then((module) => ({ default: module.RoutinesPage })))
const WorkflowDetailPage = lazyRoute('new-view/workflow-page', () => import('./workflow-page').then((module) => ({ default: module.WorkflowDetailPage })))
const WorkspaceBrief = briefRoute.Route
const WorkspaceChatRoute = lazyRoute('new-view/workspace-chat', () => import('./workspace-chat').then((module) => ({ default: module.WorkspaceChatRoute })))
const WorkspaceSettingsPage = lazyRoute('new-view/workspace-settings-page', () => import('./workspace-settings-page').then((module) => ({ default: module.WorkspaceSettingsPage })))

/** Every new-view page. Mounted under `/w/*` and `/ws/*` by `AppRoutes`. Preview merge of F1–F8 (STACK.md). */
export function NewViewRoutes({ base }: { base: 'w' | 'ws' }) {
  return base === 'w' ? (
    <Routes>
      <Route index element={<NewViewHome />} />
      <Route path="now" element={<NowEntry />} />
      <Route path="for-you" element={<ForYouEntry />} />
      <Route path="todos" element={<LegacyTodos />} />
      <Route path="running" element={<PhoneTasksPage />} />
      <Route path="workspaces" element={<WorkspacesTab />} />
      <Route path="chat" element={<ActiveWorkspaceChat />} />
      <Route path="tasks" element={<NewViewTasksTab />} />
      <Route path="tasks/:projectId/:id" element={<NewViewTaskRoute />} />
      <Route path="tasks/:projectId/:id/commits/:sha" element={<NewViewTaskRoute />} />
      <Route path="tasks/:projectId/:id/assets/:name" element={<NewViewTaskRoute />} />
      <Route path="tasks/:projectId/:id/:sub" element={<NewViewTaskRoute />} />
      <Route path="more" element={<MoreTab />} />
      <Route path="welcome" element={<NewViewFirstRun />} />
      <Route path="setup" element={<NewViewFirstVisit />} />
      <Route path="workflows/:workflowName" element={<StandaloneWorkflowRoute />} />
      <Route path="*" element={<Navigate to={NEW_VIEW_HOME} replace />} />
    </Routes>
  ) : (
    <Routes>
      <Route path=":workspaceId" element={<WorkspaceScope page="brief" />} />
      <Route path=":workspaceId/goals/new" element={<WorkspaceScope page="new-goal" />} />
      <Route path=":workspaceId/goals/:goalId" element={<WorkspaceScope page="goal" />} />
      <Route path=":workspaceId/goals/:goalId/settings" element={<WorkspaceScope page="goal-settings" />} />
      <Route path=":workspaceId/goals/:goalId/todo" element={<WorkspaceScope page="goal-todo" />} />
      <Route path=":workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={<WorkspaceScope page="goal" />} />
      <Route path=":workspaceId/routines" element={<WorkspaceScope page="routines" />} />
      <Route path=":workspaceId/chat" element={<WorkspaceScope page="chat" />} />
      <Route path=":workspaceId/done" element={<WorkspaceScope page="done" />} />
      <Route path=":workspaceId/settings" element={<WorkspaceScope page="settings" />} />
      <Route path=":workspaceId/workflows/new" element={<WorkspaceScope page="workflow-new" />} />
      <Route path=":workspaceId/workflows/:workflowName" element={<WorkspaceScope page="workflow" />} />
      <Route path="*" element={<Navigate to={NEW_VIEW_HOME} replace />} />
    </Routes>
  )
}

/** Reached from outside a workspace URL (for example a task header's workflow chip). */
function StandaloneWorkflowRoute() {
  const { workflowName = '' } = useParams()
  const [searchParams] = useSearchParams()
  const { workspaces } = useWorkspaces()
  const workspace = standaloneWorkflowWorkspace(workspaces, rememberedWorkspace(), searchParams.get('project'))
  return (
    <>
      {workspace ? <WorkspaceSettingsPage workspace={workspace} /> : null}
      <WorkflowDetailPage workspace={workspace} mode="view" workflowName={workflowName} />
    </>
  )
}

/** The phone's More tab (F8 `PhoneMore`). Desktop has no More tab, so `/w/more` goes to the overview (F6). */
function MoreTab() {
  const phone = useNewViewPhone()
  if (!phone) return <Navigate to={NEW_VIEW_HOME} replace />
  return <PhoneMore />
}

/** The phone's Workspaces tab root; desktop lists workspaces in its sidebar. */
function WorkspacesTab() {
  const phone = useNewViewPhone()
  if (!phone) return <Navigate to={NEW_VIEW_HOME} replace />
  return <PhoneWorkspaces />
}

function NowEntry() {
  const phone = useNewViewPhone()
  const { search, hash } = useLocation()
  // The Now tab is the list. A hash is a deep link (notification, Now row) to the question itself.
  if (phone && hash) {
    return <Navigate to={phoneNowDestination(new URLSearchParams(search).get(NOW_SCOPE_PARAM), hash, search)} replace />
  }
  return <NowPage />
}

function ActiveWorkspaceChat() {
  const { workspaces, loading } = useWorkspaces()
  if (loading) return <ScreenLoading label="Loading workspace…" />
  const workspace = activePhoneWorkspace(workspaces)
  return <Navigate to={workspace ? workspaceChatPath(workspace.id) : NEW_VIEW_HOME} replace />
}

/** Desktop has no For you for now (item-fe5429): its URL opens Now, search and hash kept. */
function ForYouEntry() {
  const phone = useNewViewPhone()
  const { search, hash } = useLocation()
  if (!phone && !DESKTOP_FOR_YOU) return <Navigate to={`${NEW_VIEW_NOW}${search}${hash}`} replace />
  return <ForYouPage />
}

/** The old Needs you URL (item-3f6bbf) is For you now, search and hash kept. */
function LegacyTodos() {
  const { search, hash } = useLocation()
  return <Navigate to={`${NEW_VIEW_FOR_YOU}${search}${hash}`} replace />
}

/** `/w` opens For you on a phone and the remembered workspace on desktop. */
function NewViewHome() {
  const phone = useNewViewPhone()
  const { workspaces, loading } = useWorkspaces()
  // F7: a first visit reviews what is here; a first run starts the first workspace.
  const setup = useSetupPlan()
  if (loading || (setup.isPending && setup.fetchStatus !== 'idle')) return <ScreenLoading label="Loading workspaces…" />
  // Onboarding has its own URLs, so finishing it (a workspace appears) cannot yank it away mid-step.
  if (setup.data?.status === 'pending') return <Navigate to={NEW_VIEW_SETUP} replace />
  // Desktop has no home page (item-7d3375): one sentence and the Do something button.
  if (workspaces.length === 0 && !phone) return <SayFirstRun />
  if (workspaces.length === 0 && setup.data) return <Navigate to={NEW_VIEW_WELCOME} replace />
  if (workspaces.length === 0) {
    return (
      <CenteredState
        icon={<SparklesIcon />}
        tone="primary"
        backdrop
        title="Start your first workspace"
        subtitle="A workspace looks after a few projects for you: it holds your goals, their tasks and the routines that keep them going."
        action={
          <Button asChild>
            <Link to={NEW_VIEW_WELCOME}><PlusIcon aria-hidden="true" />New workspace</Link>
          </Button>
        }
      />
    )
  }
  return <Navigate to={newViewHomeTarget(phone, workspaces)} replace />
}

type WorkspacePage = 'chat' | 'brief' | 'new-goal' | 'goal' | 'goal-settings' | 'goal-todo' | 'routines' | 'done' | 'settings' | 'workflow' | 'workflow-new'

/** Resolves `:workspaceId` to its manager once, for every workspace page. */
function WorkspaceScope({ page }: { page: WorkspacePage }) {
  const { workspaceId = '', goalId = '', workflowName = '' } = useParams()
  const { workspaces, loading } = useWorkspaces()
  const onGoal = page === 'goal' || page === 'goal-settings'
  // Goal URLs carry both ids, so the detail and chat can load alongside the manager list.
  useGoalDetail(onGoal ? workspaceId : undefined, onGoal ? goalId : undefined)
  useGoalMessages(onGoal ? workspaceId : undefined, onGoal ? goalId : undefined)
  if (loading) return <ScreenLoading label="Loading workspace…" />
  const workspace = workspaces.find((candidate) => candidate.id === workspaceId)
  if (!workspace) {
    return (
      <CenteredState
        icon={<SparklesIcon />}
        title="This workspace is gone"
        subtitle="It was deleted, or the link is from another computer."
        action={<Button asChild variant="outline"><Link to={NEW_VIEW_HOME}>All workspaces</Link></Button>}
      />
    )
  }
  return <WorkspacePageBody workspace={workspace} workspaces={workspaces} page={page} goalId={goalId} workflowName={workflowName} />
}

function WorkspacePageBody({ workspace, workspaces, page, goalId, workflowName }: { workspace: ManagerSummary; workspaces: readonly ManagerSummary[]; page: WorkspacePage; goalId: string; workflowName: string }) {
  const phone = useNewViewPhone()
  const location = useLocation()
  const home = workspacePath(workspace.id)
  const upToWorkspace = { to: home, label: workspace.name }
  const settings = (
    <Button asChild variant="ghost" size="icon-sm" aria-label={`Settings for ${workspace.name}`} title="Workspace settings">
      <Link to={workspaceSettingsPath(workspace.id)}><SettingsIcon aria-hidden="true" /></Link>
    </Button>
  )
  if (page === 'settings') return <WorkspaceSettingsPage workspace={workspace} />
  if (page === 'workflow' || page === 'workflow-new') {
    // F5: the workflow opens as a sheet over the page it came from (routines or workspace settings).
    const fromRoutines = (location.state as { from?: string } | null)?.from === 'routines'
    return (
      <>
        {fromRoutines ? <RoutinesRoute workspace={workspace} back={upToWorkspace} /> : <WorkspaceSettingsPage workspace={workspace} />}
        <WorkflowDetailPage workspace={workspace} mode={page === 'workflow-new' ? 'new' : 'view'} workflowName={page === 'workflow' ? workflowName : undefined} />
      </>
    )
  }
  if (page === 'brief') {
    if (phone) return <PhoneHome workspace={workspace} />
    return (
      <NewViewPage
        title={workspace.name}
        leading={<ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-[30px]" sizes="30px" />}
        actions={(
          <>
            <WorkspaceChatButton workspace={workspace} />
            <WorkspaceMoreMenu workspace={workspace} workspaces={workspaces} />
            {settings}
          </>
        )}
        back={{ to: NEW_VIEW_HOME, label: 'Workspaces' }}
        slot="new-view-workspace-page"
      >
        <WorkspaceBrief workspace={workspace} />
      </NewViewPage>
    )
  }
  // F5's goal settings popover opens over F1's goal page (preview integration, STACK.md).
  if (page === 'goal' || page === 'goal-settings') return <GoalPage key={goalId} manager={workspace} workspaces={workspaces} goalId={goalId} back={upToWorkspace} settingsOpen={page === 'goal-settings'} />
  if (page === 'chat') {
    const fromOverview = (location.state as { from?: string } | null)?.from === home
    return <WorkspaceChatRoute workspace={workspace} back={phone && !fromOverview ? { to: NEW_VIEW_HOME, label: 'Workspaces' } : upToWorkspace} />
  }
  if (page === 'goal-todo') return <GoalTodoPage workspace={workspace} goalId={goalId} />
  if (page === 'done') return <DoneGoalsPage workspaceId={workspace.id} back={upToWorkspace} />
  if (page === 'new-goal') return <NewGoalRoute workspace={workspace} back={upToWorkspace} />
  return <RoutinesRoute workspace={workspace} back={upToWorkspace} />
}

/** The way into the workspace chat, left of ⋯ and settings, with a dot while it has unseen messages. */
function WorkspaceChatButton({ workspace }: { workspace: ManagerSummary }) {
  const unseen = workspace.unread > 0
  return (
    <Button asChild variant="ghost" size="sm" className="relative gap-1.5">
      <Link to={workspaceChatPath(workspace.id)} data-slot="ws-chat-btn" aria-label={unseen ? 'Chat, new messages' : 'Chat'} title="Chat">
        <MessageSquareIcon aria-hidden="true" />
        Chat
        {unseen ? <span data-slot="ws-chat-unread" aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-violet" /> : null}
      </Link>
    </Button>
  )
}

/** Hooks need a component of their own: `WorkspacePageBody` branches before this page renders. */
function RoutinesRoute({ workspace, back }: { workspace: ManagerSummary; back: { to: string; label: string } }) {
  const crumb = useWorkspaceCrumb(workspace.id, 'Routines')
  return (
    <NewViewPage {...crumb} back={back} slot="new-view-routines-page">
      <RoutinesPage workspace={workspace} />
    </NewViewPage>
  )
}

function NewGoalRoute({ workspace, back }: { workspace: ManagerSummary; back: { to: string; label: string } }) {
  const crumb = useWorkspaceCrumb(workspace.id, 'New goal')
  return (
    <NewViewPage {...crumb} back={back} slot="new-view-new-goal-page">
      <NewGoalPage workspace={workspace} />
    </NewViewPage>
  )
}
