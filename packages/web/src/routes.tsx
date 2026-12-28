import { ProjectWebhookNotifications } from './hooks/use-webhook-toasts'
import { useQueryClient } from '@tanstack/react-query'
import { lazy, memo, Suspense, useEffect, type ReactNode } from 'react'
import {
  matchPath,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useParams,
} from 'react-router'

import { useHealth, useProjects, useProviderStatus, useTrackerAssociation, useWorkspaceUiState } from './api/queries'
import { LegacyWebhooksRedirect } from './routes/settings/legacy-webhooks-redirect'
import { ProjectScopeProvider } from './api/project-scope-context'
import { lazyRoute, preloadableRoute } from './lib/telemetry'
import { bareRootLanding, locationToRestore, readStoredLastLocation } from './lib/last-location'
import { isCezarShell, isFirstLocation, isPhone, phoneLanding, rememberFirstLocation } from './lib/phone-app'
import { noteManagerEntry } from './lib/manager-telemetry'
import { newViewRoutes, prefetchNewViewData, preloadNewViewRoute } from './routes/new-view/cold-routes'
import { NEW_VIEW_HOME } from './routes/new-view/paths'
import { storedView } from './routes/new-view/view-preference'
import { Navigate as ScopedNavigate, pathnameProjectId, stripProjectPrefix } from './lib/project-router'
import { AgentStep } from './components/first-run'
import { hasSignedInAgent } from './lib/onboarding'
import { ScreenLoading } from './components/loading-state'
import { AutomationsLoading } from './routes/automations/automations-loading'
import { CompareLoading } from './routes/compare-loading'
import { GithubLoading } from './routes/github/github-loading'
import { InboxRoute } from './routes/inbox'
import { ManagerChatLoading, ManagerIndexLoading } from './routes/manager/manager-loading'
import { NotFoundRoute } from './routes/not-found'
import { RepoGitLoading } from './routes/repo-git/repo-git-loading'
import { SkillsLoading } from './routes/skills-loading'
import { UnknownProjectRoute } from './routes/unknown-project'
import { WorkflowsLoading } from './routes/workflows/workflows-loading'
import { GitTabLoading } from './routes/task-git/git-tab-loading'
import { ThreadLoading } from './routes/task-thread/thread-loading'
import { visibleSettingsSections, type SettingsSectionId } from './routes/settings/registry'
import {
  SettingsIndexRoute,
  SettingsSectionRoute,
  settingsSectionPath,
} from './routes/settings/settings-shell'
import { nowScopeFromState } from './routes/now/now-attention-model'

const TasksOverviewRoute = lazyRoute('tasks-overview', () => import('./routes/tasks-overview').then((module) => ({ default: module.TasksOverviewRoute })))
const NowRoute = lazyRoute('now', () => import('./routes/now/now').then((module) => ({ default: module.NowRoute })))
const GlobalTasksRoute = lazyRoute('global-tasks', () => import('./routes/global-tasks').then((module) => ({ default: module.GlobalTasksRoute })))
const NewTaskRoute = lazyRoute('new-task', () => import('./routes/new-task').then((module) => ({ default: module.NewTaskRoute })))
const AssetsRoute = lazyRoute('assets-route', () => import('./routes/assets/assets-route').then((module) => ({ default: module.AssetsRoute })))
// Dashboard charts, drag controls and exports are paid for only on this route.
const DashboardRoute = lazyRoute('dashboard', () =>
  import('./routes/dashboard').then((m) => ({ default: m.DashboardRoute })),
)

/** Lazy for the same reason: the compare view renders Progress excerpts through Streamdown and
 *  full diffs through the Shiki singleton — thread-chunk weight the home screen must not pay. */
const CompareVariantsRoute = lazyRoute('compare', () =>
  import('./routes/compare-variants').then((m) => ({ default: m.CompareVariantsRoute })),
)

const TaskCommitsRoute = lazyRoute('task-commits', () =>
  import('./routes/task-git/task-commits').then((m) => ({ default: m.TaskCommitsRoute })),
)
const TaskNotesRoute = lazy(() =>
  import('./routes/task-thread/task-notes').then((m) => ({ default: m.TaskNotesRoute })),
)
/** The task workspace (spec `.ai/specs/2026-10-07-task-workspace.md`): `/tasks/:id` and its
 *  view deep links all render it, with `view` naming the card a link opens. */
const TaskWorkspaceRoute = lazyRoute('task-workspace', () =>
  import('./routes/task-workspace/task-workspace').then((m) => ({ default: m.TaskWorkspaceRoute })),
)

/** Lazy because the repo view renders through the `<Diff>` facade and the Shiki singleton —
 *  the same heavy chunk the task git tabs ride; the home screen must not pay for it. */
const RepoGitRoute = lazyRoute('repo-git', () =>
  import('./routes/repo-git/repo-git').then((m) => ({ default: m.RepoGitRoute })),
)

/** Lazy because the GitHub detail pane renders issue/PR bodies through the same markdown
 *  stack the thread carries — thread-chunk weight the home screen must not pay. */
const GithubRoute = lazyRoute('github', () =>
  import('./routes/github/github').then((m) => ({ default: m.GithubRoute })),
)
const TrackerRoute = lazyRoute('tracker', () =>
  import('./routes/tracker/tracker').then((m) => ({ default: m.TrackerRoute })),
)


/** The workflow node editor (spec 2026-09-30-workflow-node-editor) — the Workflows surface. Lazy
 *  so React Flow stays out of the main bundle. */
const WorkflowGraphRoute = lazyRoute('workflow-graph', () =>
  import('./routes/workflow-graph/workflow-graph').then((m) => ({ default: m.WorkflowGraphRoute })),
)

/** #1608: the Preview beside the project terminal; lazy for the same xterm weight. */
const ProjectWorkspaceRoute = lazyRoute('workspace', () =>
  import('./routes/project-workspace/project-workspace').then((m) => ({ default: m.ProjectWorkspaceRoute })),
)
/** Lazy: xterm is the heaviest chunk a page can pull in (#1526). */
const ProjectTerminalRoute = lazyRoute('terminal', () =>
  import('./routes/project-terminal/project-terminal').then((m) => ({ default: m.ProjectTerminalRoute })),
)
/** Lazy because the skill detail renders the skill body through the same markdown stack the
 *  thread carries — thread-chunk weight the home screen must not pay (it used to ride the main
 *  bundle as a static Settings section). */
const SkillsRoute = lazyRoute('skills', () => import('./routes/skills').then((m) => ({ default: m.SkillsRoute })))

/** Lazy for the transcript's markdown stack; the sidebar list rides the main bundle on its own. */
const managerIndex = preloadableRoute('manager', () =>
  import('./routes/manager/manager-index').then((m) => m.ManagerIndexRoute),
)
const managerNew = preloadableRoute('manager', () =>
  import('./routes/manager/manager-new').then((m) => m.ManagerNewRoute),
)
const managerChat = preloadableRoute('manager', () =>
  import('./routes/manager/manager-chat').then((m) => m.ManagerChatRoute),
)
/** Now in Manager mode: every manager's items, a filter for one (spec 2026-11-23-needs-you-triage). */
const ManagerNowRoute = lazyRoute('manager', () =>
  import('./routes/manager/manager-now').then((m) => ({ default: m.ManagerNowRoute })),
)
const ManagerApprovalsRoute = lazyRoute('manager', () =>
  import('./routes/manager/manager-approvals').then((m) => ({ default: m.ManagerApprovalsRoute })),
)
/** Workspace-level, with or without managers (spec 2026-11-17-questions-inbox). */
const QuestionsRoute = lazyRoute('questions', () =>
  import('./routes/questions/questions-route').then((m) => ({ default: m.QuestionsRoute })),
)
const ManagerIndexRoute = managerIndex.Route
/** The new view (spec 2026-11-26-manager-workspace): its own chunk, nothing in Classic pays for it. */
const NewViewRoutes = newViewRoutes.Route
const ManagerNewRoute = managerNew.Route
const ManagerChatRoute = managerChat.Route

/** Warms the Manager chunks so the first switch from Tasks renders without a fallback. */
export function preloadManagerRoutes(): void {
  // A failure here is the route's own to report when it is really opened.
  for (const route of [managerIndex, managerNew, managerChat]) void route.preload().catch(() => {})
}

/** Lazy because the surface carries the editor (templates, schedule/GitHub fields, a next-five-
 *  runs preview), the week/day calendars, and the log — ~3k lines nothing outside this route
 *  imports, and now that automations are on by default, every visitor would otherwise pay for
 *  it before ever opening `/automations`. */
const AutomationsRoute = lazyRoute('automations', () =>
  import('./routes/automations/automations-route').then((m) => ({ default: m.AutomationsRoute })),
)

function SettingsTrackerRedirect() {
  const location = useLocation()
  const search = new URLSearchParams(location.search)
  const lookup = !search.has('integration')
  const association = useTrackerAssociation({ enabled: lookup })
  if (lookup && association.isPending) return null
  // Land on the associated provider's own panel, as the old page showed it; else the gallery.
  const kind = lookup ? association.data?.association?.kind : undefined
  if (kind) search.set('integration', kind)
  const query = search.toString()
  return <ScopedNavigate to={{ pathname: '/settings/integrations', search: query ? `?${query}` : '', hash: location.hash }} replace />
}

/** `/settings/skills` moved to the top-level `/skills` (out of the Settings shell). Redirect —
 *  preserving the `?skill=` selection and any hash — so pasted links and saved bookmarklets
 *  still land. The scoped Navigate keeps the redirect inside the active project. */
function SettingsSkillsRedirect() {
  const location = useLocation()
  const legacySkill = new URLSearchParams(location.search).get('skill')
  if (legacySkill === '__bm') {
    return <ScopedNavigate to={{ pathname: '/settings/bookmarklets', hash: location.hash }} replace />
  }
  return (
    <ScopedNavigate
      to={{ pathname: '/skills', search: location.search, hash: location.hash }}
      replace
    />
  )
}

/** A settings section that MOVED from the project area to the global one. Its own hop, not an
 *  inline `<Navigate>`, because `settingsSectionPath` returns a bare pathname: only a component
 *  can read `useLocation` and carry the query and hash across. Legacy flat URLs reach here on a
 *  SECOND hop (`LegacyPathRedirect` first), and dropping either half there would silently undo
 *  what that hop just preserved. Plain Navigate — the target is outside every project. */
function MovedSettingsSectionRedirect({ sectionId }: { sectionId: SettingsSectionId }) {
  const location = useLocation()
  return (
    <Navigate
      to={{
        pathname: settingsSectionPath('global', sectionId),
        search: location.search,
        hash: location.hash,
      }}
      replace
    />
  )
}

/** What renders while a redirect target is still being resolved (the boot id from `/api/health`,
 *  the registry from `/api/projects`). Deliberately quiet: the answer arrives in one local round
 *  trip, and any real screen here would flash the WRONG screen (spec, "URL scheme"). */
function ScopeResolving() {
  return (
    <div data-route="scope-resolving" className="flex min-h-full flex-col">
      <ScreenLoading label="Opening project…" />
    </div>
  )
}

/**
 * The `/p/:projectId` layout gate (multi-project spec, step 3.2) — the ONE place the URL's
 * project id becomes the app's project scope:
 *
 *  - `/p/default/…` is the reserved alias for the boot project (never an allocated slug):
 *    normalized to the real slug with a `replace` navigation, so the address bar always names
 *    the project. Params, query and hash survive byte-for-byte.
 *  - an id the registry doesn't know renders the "not registered here" screen — the cockpit
 *    twin of the API's 404;
 *  - a known id mounts `ProjectScopeProvider`, which scopes the API client and the query
 *    cache for the whole routed subtree (`<Outlet />`).
 *
 * When `/api/projects` itself errors (server unreachable), the gate mounts the scope anyway:
 * known-ness cannot be verified, and the routed views' own error states are the honest surface
 * for an unreachable server — a permanent "Loading…" here would not be.
 */
function ProjectScopeRoute() {
  const { projectId = '' } = useParams()
  const location = useLocation()
  const projects = useProjects()
  const health = useHealth()

  if (projectId === 'default') {
    // The registry names the boot slug; health's additive `bootProject` (the same slug) is the
    // fallback when the registry query ERRORED. With neither and the registry still fetching,
    // stay quiet; with the registry errored and no fallback either, fall through — the
    // server-side `default` alias answers every `/api/p/default/*` route as the boot project,
    // so mounting the scope (whose routed views own the honest error states) beats a permanent
    // "Loading…" (the same doctrine as the projects-error path below).
    const boot =
      projects.data?.bootProject ?? (projects.isError ? health.data?.bootProject : undefined)
    if (boot !== undefined) {
      const rest = location.pathname.replace(/^\/p\/default(?=\/|$)/, '')
      return (
        <Navigate
          to={`/p/${encodeURIComponent(boot)}${rest || '/'}${location.search}${location.hash}`}
          replace
        />
      )
    }
    if (!projects.isError) return <ScopeResolving />
  }

  if (projects.data) {
    const known =
      projects.data.bootProject === projectId ||
      projects.data.projects.some((project) => project.id === projectId)
    if (!known) return <UnknownProjectRoute projectId={projectId} registry={projects.data} />
  } else if (!projects.isError) {
    return <ScopeResolving />
  }

  // The BOOT project mounts UNSCOPED (projectId null): the step-3.1 invariant keeps its API
  // requests byte-identical to the single-project cockpit — the protected legacy `/api/*`
  // surface — and its cache under the same `'default'`-led keys the shell chrome (which
  // renders outside this provider) already uses. Only non-boot projects pay the `/api/p/<id>`
  // prefix. Links carry the URL prefix either way (project-router falls back to the URL).
  const scopeId = projects.data?.bootProject === projectId ? null : projectId

  return (
    <ProjectScopeProvider projectId={scopeId}>
      {/* React Router keeps the matched child mounted when only this parent param changes.
          Project-local queries and mount-time state must instead start from the project the URL
          now names. Key the child boundary (not the provider, whose unmount resets API scope). */}
      <ProjectWebhookNotifications key={`webhooks:${projectId}`} projectId={projectId} />
      <Outlet key={projectId} />
    </ProjectScopeProvider>
  )
}

/**
 * The composer, remounted per project (multi-project spec, step 3.4).
 *
 * A `/p/:projectId` param change alone re-renders the SAME `NewTaskRoute` instance — React
 * Router matches the same route element either way. That is fine for the queries (their keys
 * carry the scope) but wrong for the composer's mount-time state: the draft is read once from
 * the departing project's storage key, and the write-back effect would then persist it under
 * the arriving project's key — exactly the draft leak the per-project keys exist to prevent.
 * Keying on the project makes the swap a real unmount/mount, so the draft, the pickers and the
 * deep-link capture all start from the project the URL now names.
 */
function NewTaskProjectRoute() {
  const { projectId = '' } = useParams()
  return <Suspense fallback={<ScreenLoading label="Loading…" />}><NewTaskRoute key={projectId} /></Suspense>
}

/**
 * Legacy flat URLs — every pre-multi-project path, `/tasks/:id` bookmarks and the `/new?...`
 * bookmarklet grammar included — redirect to the boot project's scoped twin, preserving path,
 * query and hash byte-for-byte (BACKWARD_COMPATIBILITY.md protects the bookmarklet contract).
 * The exact bare root is the sole exception: once health and the registry settle, it may restore
 * the last valid project-scoped page THIS browser was on (localStorage, so a second client never
 * decides where this one lands). Any query/hash makes `/` explicit, so pasted links always win.
 * `replace` keeps Back from bouncing off either startup redirect.
 */
function LegacyPathRedirect() {
  const location = useLocation()
  const health = useHealth()
  const projects = useProjects()
  const resolvedBoot = health.data?.bootProject ?? projects.data?.bootProject
  const bootSourcesSettled =
    (health.data !== undefined || health.isError) &&
    (projects.data !== undefined || projects.isError)
  if (resolvedBoot === undefined && !bootSourcesSettled) return <ScopeResolving />
  // Health and the registry normally name the same boot project. If neither can answer after
  // both queries settle, the server-side `default` alias remains the no-config fallback.
  const boot = resolvedBoot ?? 'default'

  const isBareRoot =
    location.pathname === '/' && location.search === '' && location.hash === ''
  if (isBareRoot) {
    // The remembered location itself is local and synchronous; only the registry that validates
    // its project is still worth waiting for.
    if (projects.data === undefined && !projects.isError) return <ScopeResolving />

    // A Now scope handoff (the bottom bar) asks for Now itself, not the last page this browser was on.
    const restored = nowScopeFromState(location.state) === undefined
      ? locationToRestore(readStoredLastLocation(), projects.data, resolvedBoot)
      : null
    if (restored !== null) return <Navigate to={restored} replace state={location.state} />

    // Nothing remembered. The boot folder is the landing project only while the registry lists
    // it: since `/api/v1/projects` stopped listing an unregistered boot folder once the user has
    // projects (the seed-once rule), landing there would open the cockpit on a project with no
    // sidebar row — the launch folder quietly taking over a workspace the user filled on purpose.
    // The most recently opened registered project is what the sidebar leads with, so it is what
    // a bare launch opens. `/p/<bootProject>/` and every legacy deep link below still resolve.
    const landing = bareRootLanding(projects.data, boot)
    if (landing !== boot) return <Navigate to={`/p/${encodeURIComponent(landing)}/`} replace state={location.state} />
  }

  // A bare `/p` (or `/p/`) names no project — send it to the boot project's home rather than
  // minting a nonsense `/p/<boot>/p` path.
  const path = location.pathname === '/p' || location.pathname === '/p/' ? '/' : location.pathname
  return (
    <Navigate
      to={`/p/${encodeURIComponent(boot)}${path}${location.search}${location.hash}`}
      replace
      // A handoff in state (the bottom bar's Now scope) survives the hop into the project.
      state={location.state}
    />
  )
}

/** A fresh load of the bare `/` on a phone (spec 2026-10-31-managers, Phones).
 *  Its own component so nobody else pays for its queries; anything but a yes is the restore. */
function PhoneFreshLoad() {
  const health = useHealth()
  const providers = useProviderStatus()
  const landing = phoneLanding({
    health: health.data,
    healthFailed: health.isError,
    providers: providers.data,
    providersFailed: providers.isError,
  })
  if (landing === 'wait') return <ScopeResolving />
  if (landing === 'manager') noteManagerEntry('phone_default')
  return landing === 'manager' ? <Navigate to="/manager" replace /> : <LegacyPathRedirect />
}

/** Both native shells launch /manager directly, including on existing installs. */
function MobileManagerEntry() {
  return isPhone() || isCezarShell() ? <ManagerAgentSetup /> : <ManagerIndexRoute />
}

function ManagerAgentSetup() {
  const providers = useProviderStatus()
  const uiState = useWorkspaceUiState()
  const signedIn = hasSignedInAgent(providers.data)
  // A skipped sign-in page is final, as in FirstRun: no wait on provider detection.
  if (uiState.data?.onboarding?.agentCheckSkipped === true) return <ManagerIndexRoute />
  if (signedIn === undefined && !providers.isError) return <ManagerIndexLoading />
  if (signedIn === false) {
    if (uiState.data === undefined && !uiState.isError) return <ManagerIndexLoading />
    if (!uiState.data?.onboarding?.agentCheckSkipped) return <AgentStep />
  }
  return <ManagerIndexRoute />
}

/** Everything `/` and flat. Only the first location may count: the Tasks link and every Back to
 *  tasks link point at `/`, and would bounce straight back to Manager otherwise. */
function FlatPathRoute() {
  const location = useLocation()
  const freshBareRoot =
    location.pathname === '/' && location.search === '' && location.hash === '' && isFirstLocation(location.key)
  // The view this person picked last (spec 2026-11-26-manager-workspace); deep links keep theirs.
  if (freshBareRoot && storedView() === 'new') return <Navigate to={NEW_VIEW_HOME} replace />
  return freshBareRoot && (isPhone() || isCezarShell()) ? <PhoneFreshLoad /> : <LegacyPathRedirect />
}

/** Outside `Routes` so it runs on a deep-link boot too, which never reaches `FlatPathRoute`. */
function FirstLocationFlag(): null {
  rememberFirstLocation(useLocation().key)
  return null
}

export interface PageTitleContext {
  pageLabel: string | null
  taskId: string | null
}

const PAGE_TITLE_ROUTES = [
  { pattern: '/', pageLabel: 'Now' },
  { pattern: '/tasks', pageLabel: 'Tasks' },
  { pattern: '/dashboard', pageLabel: 'Dashboard' },
  { pattern: '/manager/new', pageLabel: 'New manager' },
  { pattern: '/manager/now', pageLabel: 'Now' },
  { pattern: '/manager/approvals', pageLabel: 'Approvals' },
  { pattern: '/manager/questions', pageLabel: 'Questions' },
  { pattern: '/questions', pageLabel: 'Questions' },
  { pattern: '/manager/*', pageLabel: 'Manager' },
  { pattern: '/new', pageLabel: 'New task' },
  { pattern: '/compare/:groupId', pageLabel: 'Compare' },
  { pattern: '/git/*', pageLabel: 'Git' },
  { pattern: '/github/*', pageLabel: 'GitHub' },
  { pattern: '/tracker/*', pageLabel: 'Tracker' },
  { pattern: '/assets', pageLabel: 'Assets' },
  { pattern: '/terminal', pageLabel: 'Terminal' },
  { pattern: '/workspace', pageLabel: 'Workspace' },
  { pattern: '/automations/*', pageLabel: 'Automations' },
  { pattern: '/skills', pageLabel: 'Skills' },
  { pattern: '/inbox', pageLabel: 'Inbox' },
  { pattern: '/workflows/*', pageLabel: 'Workflows' },
  { pattern: '/settings/*', pageLabel: 'Settings' },
] as const

/** Browser-title context from the project-relative route map; raw ids are lookup keys only. */
export function pageTitleContext(pathname: string): PageTitleContext {
  const projectPath = stripProjectPrefix(pathname)
  const task = matchPath({ path: '/tasks/:id/*', end: true }, projectPath)
  if (task) return { pageLabel: null, taskId: task.params.id ?? null }
  // The global page shares the flat spelling with the project table; only the prefix tells them
  // apart, and it goes through the same table because the browser title is one mechanism.
  if (projectPath === '/tasks' && pathnameProjectId(pathname) === null) return { pageLabel: 'All tasks', taskId: null }

  const route = PAGE_TITLE_ROUTES.find(({ pattern }) =>
    matchPath({ path: pattern, end: true }, projectPath),
  )
  return { pageLabel: route?.pageLabel ?? null, taskId: null }
}

/** One Questions page, two URLs: `/manager/questions` with managers on, `/questions` without (§ F). */
function QuestionsGate({ managersRoute }: { managersRoute: boolean }) {
  const health = useHealth()
  if (health.data) {
    const managers = health.data.capabilities.managers === true
    if (managers !== managersRoute) return <Navigate to={managers ? '/manager/questions' : '/questions'} replace />
  }
  return <Suspense fallback={<ScreenLoading label="Loading questions…" />}><QuestionsRoute /></Suspense>
}

/** `CEZ_MANAGERS=0`: a pasted `/manager` link lands on the cockpit instead of a page of 409s. The
 *  fallback is the route's own skeleton, so a cold chat never flashes the list's first. */
function ManagersGate({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const health = useHealth()
  if (health.data && health.data.capabilities.managers !== true) return <Navigate to="/" replace />
  return <Suspense fallback={fallback}>{children}</Suspense>
}

/** The route map from the spec's "Routing — every surface is a URL" section.
 *
 *  Real URLs, not hash routes: the Hono server serves the built index.html for
 *  every non-/api GET (src/server/static-ui.ts `resolveGetRequest`), so each of
 *  these cold-loads and survives a refresh — `/p/…` paths included.
 *
 *  Every path lives under `/p/:projectId/` (multi-project spec, step 3.2) via the one
 *  `ProjectScopeRoute` layout above; the flat spellings below are relative to that prefix and
 *  stay stable — they are what teammates paste, and the legacy flat URLs redirect onto them.
 */
export const AppRoutes = memo(function AppRoutes() {
  const { pathname } = useLocation()
  useEffect(() => preloadNewViewRoute(pathname), [pathname])
  const capabilities = useHealth().data?.capabilities
  const queryClient = useQueryClient()
  const managersEnabled = capabilities?.managers === true
  useEffect(() => {
    if (managersEnabled) prefetchNewViewData(queryClient, pathname)
  }, [managersEnabled, pathname, queryClient])
  return (
    <>
    <FirstLocationFlag />
    <Routes>
      <Route path="/p/:projectId" element={<ProjectScopeRoute />}>
        {/* The project home is Now (spec: attention-first cockpit (2026-11-11), Proposal 2) — the
            triage board; the full table moved one segment down to `tasks`. The flat `/` still
            redirects here, so a remembered `/` lands on Now on purpose. */}
        <Route index element={<Suspense fallback={<ScreenLoading label="Loading…" />}><NowRoute /></Suspense>} />
        <Route path="tasks" element={<Suspense fallback={<ScreenLoading label="Loading…" />}><TasksOverviewRoute /></Suspense>} />
        <Route path="new" element={<NewTaskProjectRoute />} />

        <Route
          path="tasks/:id"
          element={
            <Suspense fallback={<ThreadLoading />}>
              <TaskWorkspaceRoute />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/chat"
          element={
            <Suspense fallback={<ThreadLoading />}>
              <TaskWorkspaceRoute view="session" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/changes"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="changes" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/files"
          element={
            <Suspense fallback={<GitTabLoading tab="files" />}>
              <TaskWorkspaceRoute view="files" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/graph"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="graph" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/commits"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="commits" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/notes"
          element={
            <Suspense fallback={<GitTabLoading tab="notes" />}>
              <TaskNotesRoute />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/preview"
          element={
            <Suspense fallback={<GitTabLoading tab="preview" />}>
              <TaskWorkspaceRoute view="browser" />
            </Suspense>
          }
        />
        {/* Spec 2026-10-22-html-artifacts-and-impact: `:name` is the open asset. */}
        <Route
          path="tasks/:id/assets"
          element={
            <Suspense fallback={<GitTabLoading tab="preview" />}>
              <TaskWorkspaceRoute view="assets" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/assets/:name"
          element={
            <Suspense fallback={<GitTabLoading tab="preview" />}>
              <TaskWorkspaceRoute view="assets" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/terminal"
          element={
            <Suspense fallback={<GitTabLoading tab="terminal" />}>
              <TaskWorkspaceRoute view="terminal" />
            </Suspense>
          }
        />
        {/* The extensions view's deep link (spec 2026-11-07-extension-placements). */}
        <Route
          path="tasks/:id/extensions"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskWorkspaceRoute view="extensions" />
            </Suspense>
          }
        />
        <Route
          path="tasks/:id/commits/:sha"
          element={
            <Suspense fallback={<GitTabLoading tab="changes" />}>
              <TaskCommitsRoute />
            </Suspense>
          }
        />
        <Route
          path="compare/:groupId"
          element={
            <Suspense fallback={<CompareLoading />}>
              <CompareVariantsRoute />
            </Suspense>
          }
        />

        {/* The repo view (R5 Step 1.7): each segment is a URL — /git (working-tree changes),
            /git/commits (+ /:sha for one commit's diff), /git/branches. */}
        <Route
          path="git"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="changes" />
            </Suspense>
          }
        />
        <Route
          path="git/commits"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="commits" />
            </Suspense>
          }
        />
        <Route
          path="git/commits/:sha"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="commits" />
            </Suspense>
          }
        />
        <Route
          path="git/branches"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="branches" />
            </Suspense>
          }
        />
        {/* The repository file browser (#1279). Two routes, because a file path contains slashes:
            the bare tab, and the splat that carries the selected file so `/git/files/a/b.ts` is the
            file's own address. */}
        <Route
          path="git/files"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="files" />
            </Suspense>
          }
        />
        <Route
          path="git/files/*"
          element={
            <Suspense fallback={<RepoGitLoading />}>
              <RepoGitRoute tab="files" />
            </Suspense>
          }
        />
        {/* The GitHub tab (R6 Step 1.1): issues and PRs are separate list URLs, each item a
            deep link. The nav item is forge-gated in the shell; the routes stay reachable so a
            pasted link renders the honest unavailable explainer instead of a 404. The bare
            `/github` is the one URL that restores the last-selected tab (#417) — `/github/prs`
            and the `:n` deep links are always exactly what they say. */}
        <Route
          path="github"
          element={
            <Suspense fallback={<GithubLoading />}>
              {/* `GithubRoute` itself, with `index`, rather than a wrapper component: React
                  reconciles by element type, so any other type here would unmount the route on
                  the hop to `github/issues/:n` and reset its search text — losing the very
                  cross-state hit the user clicked (#730). The `prs` pair below already renders
                  one type across its two paths, which is why it never had that bug. */}
              <GithubRoute view="issues" index />
            </Suspense>
          }
        />
        <Route
          path="tracker"
          element={<Suspense fallback={<ScopeResolving />}><TrackerRoute /></Suspense>}
        />
        <Route
          path="tracker/:id"
          element={<Suspense fallback={<ScopeResolving />}><TrackerRoute /></Suspense>}
        />
        <Route
          path="github/prs"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="prs" />
            </Suspense>
          }
        />
        <Route
          path="github/issues/:n"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="issues" />
            </Suspense>
          }
        />
        <Route
          path="github/prs/:n"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="prs" />
            </Suspense>
          }
        />
        <Route
          path="github/prs/:n/changes"
          element={
            <Suspense fallback={<GithubLoading />}>
              <GithubRoute view="prs" changes />
            </Suspense>
          }
        />
        <Route
          path="automations"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute />
            </Suspense>
          }
        />
        <Route
          path="automations/new"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute mode="new" />
            </Suspense>
          }
        />
        <Route
          path="automations/:automationId"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute mode="edit" />
            </Suspense>
          }
        />
        <Route
          path="automations/:automationId/log"
          element={
            <Suspense fallback={<AutomationsLoading />}>
              <AutomationsRoute mode="log" />
            </Suspense>
          }
        />

        {/* The skills catalog (R6 Step 1.4) — its own top-level surface, no settings sub-nav.
            `/settings/skills` redirects here (below) so pasted links keep working. */}
        <Route
          path="skills"
          element={
            <Suspense fallback={<SkillsLoading />}>
              <SkillsRoute />
            </Suspense>
          }
        />

        {/* The follow-up inbox (R6 Step 1.2): light — no markdown stack — so it rides the main
            bundle like the overview does. */}
        <Route path="inbox" element={<InboxRoute />} />

        {/* The project Assets page (spec 2026-10-22-html-artifacts-and-impact, Phase 3): a table, no
            preview — light enough to ride the main bundle like the inbox. */}
        <Route path="assets" element={<Suspense fallback={<ScreenLoading label="Loading…" />}><AssetsRoute /></Suspense>} />
        {/* #1608: preview + project terminal before any task; `cezar --preview-url` lands here. */}
        <Route path="workspace" element={<Suspense fallback={<ScopeResolving />}><ProjectWorkspaceRoute /></Suspense>} />
        <Route path="terminal" element={<Suspense fallback={<ScopeResolving />}><ProjectTerminalRoute /></Suspense>} />

        {/* The workflow node editor (spec 2026-09-30-workflow-node-editor): /workflows opens a new
            canvas, /workflows/:name deep-links a saved workflow (v1 files open as graphs). */}
        <Route
          path="workflows"
          element={
            <Suspense fallback={<WorkflowsLoading />}>
              <WorkflowGraphRoute />
            </Suspense>
          }
        />
        <Route
          path="workflows/:name"
          element={
            <Suspense fallback={<WorkflowsLoading />}>
              <WorkflowGraphRoute />
            </Suspense>
          }
        />
        {/* The editor's preview address while it was built beside the old builder. */}
        <Route path="workflows-new/*" element={<ScopedNavigate to="/workflows" replace />} />

        {/* Settings (R6 Step 1.3): registry-driven — the section list, nav and routes all come
            from routes/settings/registry.tsx. Hidden sections are NOT routed, so their URLs are
            honest 404s until the section ships (notifications unhides in Step 1.7).

            Only the PROJECT-scoped sections live here (multi-project spec, step 3.5); the
            global ones are the top-level `/settings/global/*` block below. */}
        <Route path="settings" element={<SettingsIndexRoute scope="project" capabilities={capabilities} />} />
        <Route path="settings/skills" element={<SettingsSkillsRedirect />} />
        <Route path="settings/webhooks" element={<LegacyWebhooksRedirect />} />
        <Route path="settings/tracker" element={<SettingsTrackerRedirect />} />
        {/* Prompt templates folded into Settings → Instructions; old links land on the list. */}
        <Route
          path="settings/prompt-templates"
          element={<ScopedNavigate to={{ pathname: '/settings/instructions', hash: '#prompt-templates' }} replace />}
        />
        {visibleSettingsSections('project', capabilities).map((section) => (
          <Route
            key={section.id}
            path={`settings/${section.id}`}
            element={<SettingsSectionRoute section={section} scope="project" capabilities={capabilities} />}
          />
        ))}
        {/* A section that MOVED out of the project area keeps its old URL working: every
            pre-3.5 bookmark and every legacy flat `/settings/appearance` (which the redirect
            below turns into `/p/<boot>/settings/appearance`) lands on the global twin instead
            of a 404 — query and hash intact across both hops. */}
        {visibleSettingsSections('global', capabilities).map((section) => (
          <Route
            key={section.id}
            path={`settings/${section.id}`}
            element={<MovedSettingsSectionRedirect sectionId={section.id} />}
          />
        ))}

        <Route path="*" element={<NotFoundRoute />} />
      </Route>

      {/* The global Tasks page — the second cockpit area outside `/p/:projectId`, and outside it
          for the same reason global settings are: "every project's tasks" scoped to one project
          is a contradiction. Its data is the workspace-level run index, which is never
          scope-prefixed.

          EXACTLY `/tasks`, never `/tasks/*`: `/tasks/:id` is a legacy flat task link and must
          keep redirecting to the boot project's thread (`LegacyPathRedirect` below owns it).
          React Router ranks this static segment above that `*`, so the two never compete. */}
      <Route path="/tasks" element={<Suspense fallback={<ScreenLoading label="Loading…" />}><GlobalTasksRoute /></Suspense>} />
      <Route path="/dashboard" element={<Suspense fallback={<ScreenLoading label="Loading dashboard…" />}><DashboardRoute /></Suspense>} />

      {/* Managers are global (spec 2026-10-31-managers): no project owns one. */}
      <Route path="/manager" element={<ManagersGate fallback={<ManagerIndexLoading />}><MobileManagerEntry /></ManagersGate>} />
      <Route path="/manager/new" element={<ManagersGate fallback={<ScreenLoading label="Loading setup…" />}><ManagerNewRoute /></ManagersGate>} />
      <Route path="/manager/now" element={<ManagersGate fallback={<ScreenLoading label="Loading Now…" />}><ManagerNowRoute /></ManagersGate>} />
      <Route path="/manager/approvals" element={<ManagersGate fallback={<ScreenLoading label="Loading approvals…" />}><ManagerApprovalsRoute /></ManagersGate>} />
      <Route path="/manager/questions" element={<QuestionsGate managersRoute />} />
      <Route path="/questions" element={<QuestionsGate managersRoute={false} />} />
      <Route path="/manager/:id" element={<ManagersGate fallback={<ManagerChatLoading />}><ManagerChatRoute /></ManagersGate>} />

      {/* The new view: a workspace is a manager, so it needs managers on like Manager does. */}
      <Route path="/w/*" element={<ManagersGate fallback={<ScreenLoading label="Loading…" />}><NewViewRoutes base="w" /></ManagersGate>} />
      <Route path="/ws/*" element={<ManagersGate fallback={<ScreenLoading label="Loading workspace…" />}><NewViewRoutes base="ws" /></ManagersGate>} />

      {/* Global settings (multi-project spec, step 3.5) — the one cockpit area that is NOT
          under `/p/:projectId`, because nothing here belongs to a project: appearance and
          notifications are the user's, resources are the machine's, and the Projects pane IS
          the registry. No `ProjectScopeProvider` above it, so its sections must read/write the
          workspace routes (`/api/workspace/*`), which are never scope-prefixed.

          Static segments outrank the `*` legacy redirect below in React Router's ranking, so
          these win regardless of order — listed here for readability. */}
      <Route path="/settings/global" element={<SettingsIndexRoute scope="global" capabilities={capabilities} />} />
      {visibleSettingsSections('global', capabilities).map((section) => (
        <Route
          key={section.id}
          path={settingsSectionPath('global', section.id)}
          element={<SettingsSectionRoute section={section} scope="global" capabilities={capabilities} />}
        />
      ))}
      {/* `CEZ_MANAGERS=0` unroutes the section; its old links land on Settings, not on a 404. */}
      {capabilities !== undefined && capabilities.managers !== true ? (
        <Route path={settingsSectionPath('global', 'manager')} element={<Navigate to="/settings/global" replace />} />
      ) : null}

      {/* Everything else IS a legacy flat URL — the boot-project redirect owns it. The 404 for
          truly unknown paths still renders, scoped, after the redirect. */}
      <Route path="*" element={<FlatPathRoute />} />
    </Routes>
    </>
  )
})
