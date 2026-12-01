import { CircleDotIcon, ListChecksIcon, PlusIcon, RepeatIcon, SettingsIcon, SparklesIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router'

import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { managerRowPreview } from '@/lib/managers'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useSetupAvailability, useSetupPlan } from '@/api/new-view-setup'

import { DoneGoalsPage } from './goal/done-goals'
import { NewViewFirstRun } from './first-run'
import { NewViewFirstVisit } from './first-visit'
import { GoalPage } from './goal/goal-page'
import { NewGoalPage } from './new-goal-page'
import { NewViewPage, useNewViewPhone, useWorkspaceCrumb } from './new-view-shell'
import { NewViewPill } from './new-view-pill'
import { useWorkspaces } from './new-view-sidebar'
import { NewViewTasksTab } from './new-view-tasks-tab'
import { NEW_VIEW_HOME, NEW_VIEW_SETUP, NEW_VIEW_WELCOME, rememberedWorkspace, workspacePath, workspaceSettingsPath } from './paths'
import { useSwitchView } from './view-preference'
import { WorkspaceBrief } from './workspace-brief'

/** Every new-view page. Mounted under `/w/*` and `/ws/*` by `AppRoutes`; later stack PRs replace the placeholders. */
export function NewViewRoutes({ base }: { base: 'w' | 'ws' }) {
  return base === 'w' ? (
    <Routes>
      <Route index element={<NewViewHome />} />
      <Route path="now" element={<PlaceholderTab title="Now" icon={<CircleDotIcon />} text="What needs you, across your workspaces." />} />
      <Route path="tasks" element={<NewViewTasksTab />} />
      <Route path="more" element={<MoreTab />} />
      <Route path="welcome" element={<NewViewFirstRun />} />
      <Route path="setup" element={<NewViewFirstVisit />} />
      <Route path="*" element={<Navigate to={NEW_VIEW_HOME} replace />} />
    </Routes>
  ) : (
    <Routes>
      <Route path=":workspaceId" element={<WorkspaceScope page="brief" />} />
      <Route path=":workspaceId/goals/new" element={<WorkspaceScope page="new-goal" />} />
      <Route path=":workspaceId/goals/:goalId" element={<WorkspaceScope page="goal" />} />
      <Route path=":workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={<WorkspaceScope page="goal" />} />
      <Route path=":workspaceId/routines" element={<WorkspaceScope page="routines" />} />
      <Route path=":workspaceId/done" element={<WorkspaceScope page="done" />} />
      <Route path=":workspaceId/settings" element={<WorkspaceScope page="settings" />} />
      <Route path="*" element={<Navigate to={NEW_VIEW_HOME} replace />} />
    </Routes>
  )
}

/** `/w`: a phone lists the workspaces (the Manager tab's list); desktop opens the last one. */
function NewViewHome() {
  const phone = useNewViewPhone()
  const { workspaces, loading } = useWorkspaces()
  // F7: a first visit reviews what is here; a first run starts the first workspace.
  const setup = useSetupPlan()
  if (loading || (setup.isPending && setup.fetchStatus !== 'idle')) return <ScreenLoading label="Loading workspaces…" />
  // Onboarding has its own URLs, so finishing it (a workspace appears) cannot yank it away mid-step.
  if (setup.data?.status === 'pending') return <Navigate to={NEW_VIEW_SETUP} replace />
  if (workspaces.length === 0 && setup.data) {
    const skipped = setup.data.status === 'skipped' && setup.data.found.tasks > 0
    const note = skipped ? `Your ${setup.data.found.tasks} tasks stay as they are; they are all in Tasks and in Classic.` : undefined
    return <Navigate to={NEW_VIEW_WELCOME} replace state={note ? { note } : null} />
  }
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
  if (!phone) {
    const remembered = rememberedWorkspace()
    const target = workspaces.find((workspace) => workspace.id === remembered) ?? workspaces[0]!
    return <Navigate to={workspacePath(target.id)} replace />
  }
  return (
    <NewViewPage title="Workspaces" actions={<NewViewPill />} slot="new-view-workspaces">
      <ul className="flex flex-col gap-1">
        {workspaces.map((workspace) => (
          <li key={workspace.id}>
            <Link to={workspacePath(workspace.id)} className="flex min-h-14 items-center gap-3 rounded-xl px-2 py-2 hover:bg-muted">
              <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-9" sizes="36px" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-semibold">{workspace.name}</span>
                <span className="block truncate text-meta text-muted-foreground">{managerRowPreview(workspace)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <Button asChild variant="outline" className="mt-4 self-start">
        <Link to={NEW_VIEW_WELCOME}><PlusIcon aria-hidden="true" />New workspace</Link>
      </Button>
    </NewViewPage>
  )
}

type WorkspacePage = 'brief' | 'new-goal' | 'goal' | 'routines' | 'done' | 'settings'

/** Resolves `:workspaceId` to its manager once, for every workspace page. */
function WorkspaceScope({ page }: { page: WorkspacePage }) {
  const { workspaceId = '', goalId = '' } = useParams()
  const { workspaces, loading } = useWorkspaces()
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
  return <WorkspacePageBody workspace={workspace} page={page} goalId={goalId} />
}

function WorkspacePageBody({ workspace, page, goalId }: { workspace: ManagerSummary; page: WorkspacePage; goalId: string }) {
  const home = workspacePath(workspace.id)
  const upToWorkspace = { to: home, label: workspace.name }
  const settings = (
    <Button asChild variant="ghost" size="icon-sm" aria-label={`Settings for ${workspace.name}`} title="Workspace settings">
      <Link to={workspaceSettingsPath(workspace.id)}><SettingsIcon aria-hidden="true" /></Link>
    </Button>
  )
  if (page === 'brief') {
    return (
      <NewViewPage
        title={workspace.name}
        subtitle={managerRowPreview(workspace)}
        leading={<ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-8" sizes="32px" />}
        actions={settings}
        back={{ to: NEW_VIEW_HOME, label: 'Workspaces' }}
        slot="new-view-workspace-page"
      >
        <WorkspaceBrief workspace={workspace} />
      </NewViewPage>
    )
  }
  if (page === 'goal') return <GoalPage key={goalId} manager={workspace} goalId={goalId} back={upToWorkspace} />
  if (page === 'done') return <DoneGoalsPage workspaceId={workspace.id} back={upToWorkspace} />
  if (page === 'new-goal') return <NewGoalRoute workspace={workspace} back={upToWorkspace} />
  return <WorkspaceSubPage workspace={workspace} page={page} />
}

const SUB_PAGES: Record<Exclude<WorkspacePage, 'brief' | 'goal' | 'done' | 'new-goal'>, { title: string; text: string }> = {
  routines: { title: 'Routines', text: 'Manager jobs and project automations as one list, one line per goal.' },
  settings: { title: 'Settings', text: 'Projects, agent, merge proposals, rules, routines and the workflows of each project.' },
}

/** A workspace's sub-page placeholder, under the workspace crumb its real page will have. */
function WorkspaceSubPage({ workspace, page }: { workspace: ManagerSummary; page: keyof typeof SUB_PAGES }) {
  const { title, text } = SUB_PAGES[page]
  const crumb = useWorkspaceCrumb(workspace.id, title)
  return (
    <NewViewPage {...crumb} back={{ to: workspacePath(workspace.id), label: workspace.name }} slot={`new-view-${page}-page`}>
      <Coming title={title} text={text} />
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

function PlaceholderTab({ title, icon, text }: { title: string; icon: ReactNode; text: string }) {
  return (
    <NewViewPage title={title} slot={`new-view-${title.toLowerCase()}-tab`}>
      <CenteredState icon={icon} heading="h2" title={title} subtitle={`${text} Coming in a later preview build.`} />
    </NewViewPage>
  )
}

/** What a later stack PR fills in: said plainly, so a reviewer knows the empty page is expected. */
function Coming({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div data-slot="new-view-coming" className="rounded-xl border border-dashed border-border px-5 py-6">
      <p className="text-ui font-semibold">{title}</p>
      <p className="mt-1 text-meta text-muted-foreground">{text} Coming in a later preview build.</p>
      {children ? <div className="mt-3 flex flex-wrap gap-2">{children}</div> : null}
    </div>
  )
}

/** The phone's More tab (prototype `phoneMore()`): the view switch first, then settings and theme. */
function MoreTab() {
  const switchView = useSwitchView()
  const setupOn = useSetupAvailability() === 'on'
  const row = 'flex min-h-12 w-full items-center gap-3 rounded-xl px-2 text-left text-ui hover:bg-muted'
  return (
    <NewViewPage title="More" slot="new-view-more-tab">
      <button type="button" className={row} onClick={() => switchView('classic')} data-slot="more-switch-classic">
        <ListChecksIcon className="size-[18px]" aria-hidden="true" />
        <span className="flex-1">
          <span className="block font-semibold">Switch to Classic view</span>
          <span className="block text-meta text-muted-foreground">You can come back any time</span>
        </span>
      </button>
      {setupOn ? <Link to={NEW_VIEW_SETUP} className={row} data-slot="more-setup"><RepeatIcon className="size-[18px]" aria-hidden="true" />First-visit setup</Link> : null}
      <Link to="/settings/global/agents" className={row}><SparklesIcon className="size-[18px]" aria-hidden="true" />Agents and accounts</Link>
      <Link to="/settings/global" className={row}><SettingsIcon className="size-[18px]" aria-hidden="true" />Settings</Link>
      <div className="mt-4 px-2">
        <p className="mb-2 eyebrow text-soft-foreground">Theme</p>
        <ThemeToggle full />
      </div>
    </NewViewPage>
  )
}
