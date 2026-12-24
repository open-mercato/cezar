/**
 * The new view's URLs (spec 2026-11-26-manager-workspace, STACK.md). A workspace is a manager, so
 * its pages hang off the manager id under `/ws`; the pages that span every workspace (the phone
 * tabs) live under `/w`, where no manager id can shadow them.
 */
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

export const NEW_VIEW_HOME = '/w'
export const NEW_VIEW_NOW = '/w/now'
/** For you (item-a18b49): the phone's first tab and the desktop sidebar's first row. `/w/todos` redirects here. */
export const NEW_VIEW_FOR_YOU = '/w/for-you'
/** For you history, the Timeline (spec 2026-12-18-for-you-history): one step away from For you, on phone and desktop. */
export const NEW_VIEW_FOR_YOU_HISTORY = '/w/for-you/history'
/** One workspace's For you on the phone's workspace stack: a deep link opens straight into it. */
export const FOR_YOU_WORKSPACE_PARAM = 'workspace'
export const forYouWorkspacePath = (workspaceId: string | undefined) =>
  workspaceId ? `${NEW_VIEW_FOR_YOU}?${FOR_YOU_WORKSPACE_PARAM}=${encodeURIComponent(workspaceId)}` : NEW_VIEW_FOR_YOU
/** Desktop For you is hidden for now (item-fe5429): no sidebar row, its URL opens Now. The phone tab keeps it. */
export const DESKTOP_FOR_YOU = false
export const NOW_SCOPE_PARAM = 'ws'
export const NEW_VIEW_TASKS = '/w/tasks'
/** All tasks' `?from=<workspaceId>~<goalId>`: the goal it was widened from (This goal / All goals switch). */
export const ALL_TASKS_FROM_PARAM = 'from'
export const allGoalsHref = (workspaceId: string, goalId: string) =>
  `${NEW_VIEW_TASKS}?${ALL_TASKS_FROM_PARAM}=${encodeURIComponent(`${workspaceId}~${goalId}`)}&ws=${encodeURIComponent(workspaceId)}`
export const NEW_VIEW_MORE = '/w/more'
export const NEW_VIEW_CHAT = '/w/chat'
/** F7: the first run and the first-visit review (and its undo). */
export const NEW_VIEW_WELCOME = '/w/welcome'
export const NEW_VIEW_SETUP = '/w/setup'

const NEW_VIEW_PATH = /^\/(?:w|ws)(?:\/|$)/

/** True on every new-view URL: the shell swaps Classic's chrome for its own there. */
export function isNewViewPathname(pathname: string): boolean {
  return NEW_VIEW_PATH.test(pathname)
}

const seg = (value: string) => encodeURIComponent(value)

export const workspacePath = (workspaceId: string) => `/ws/${seg(workspaceId)}`
export const goalPath = (workspaceId: string, goalId: string) => `${workspacePath(workspaceId)}/goals/${seg(goalId)}`
export const goalDecisionPath = (workspaceId: string, goalId: string, messageId: string) =>
  `${goalPath(workspaceId, goalId)}#decision-${seg(messageId)}`
export const goalSettingsPath = (workspaceId: string, goalId: string) => `${goalPath(workspaceId, goalId)}/settings`
export const goalMemoryPath = (workspaceId: string, goalId: string) => `${goalSettingsPath(workspaceId, goalId)}?memory=edit`
export const newGoalPath = (workspaceId: string) => `${workspacePath(workspaceId)}/goals/new`

export const automationSettingsPath = (projectId: string, automationId: string) => `/p/${seg(projectId)}/automations/${seg(automationId)}`
export interface NewGoalDraftState {
  goalDraft: { title: string; kind: 'once' | 'ongoing'; purpose: string }
}
export const routinesPath = (workspaceId: string) => `${workspacePath(workspaceId)}/routines`
export const routinePath = (workspaceId: string, routineId: string) => `${routinesPath(workspaceId)}?routine=${seg(routineId)}`
/** The Scripts page beside Routines; `script` opens one stored script (`<project>/<file>`). */
export const routineScriptsPath = (workspaceId: string, script?: { project: string; path: string }) =>
  `${routinesPath(workspaceId)}/scripts${script ? `?project=${seg(script.project)}&script=${seg(script.path)}` : ''}`
export const newRoutinePath = (workspaceId: string, goalId: string | null, script = false) =>
  `${routinePath(workspaceId, 'new')}${goalId ? `&goal=${seg(goalId)}` : ''}${script ? '&action=script' : ''}`
export const workspaceChatPath = (workspaceId: string) => `${workspacePath(workspaceId)}/chat`
/** The phone's page for a workspace: its goals list (desktop shows them in the sidebar). */
export const workspaceGoalsPath = (workspaceId: string) => `${workspacePath(workspaceId)}/goals`
/** A workspace's own page: its goals list on a phone, its chat on desktop (#2794). */
export const workspaceHomePath = (workspaceId: string, phone: boolean) => (phone ? workspaceGoalsPath(workspaceId) : workspaceChatPath(workspaceId))
export const workspaceDecisionPath = (workspaceId: string, messageId: string) =>
  `${workspaceChatPath(workspaceId)}#decision-${seg(messageId)}`
export const doneGoalsPath = (workspaceId: string) => `${workspacePath(workspaceId)}/done`
export const workspaceSettingsPath = (workspaceId: string) => `${workspacePath(workspaceId)}/settings`
export const workspaceMemoryPath = (workspaceId: string) => `${workspaceSettingsPath(workspaceId)}?memory=edit#memory`

/** A workflow page inside a workspace; `projectId` disambiguates when two projects define the same name. */
export const workflowPath = (workspaceId: string, workflowName: string, projectId?: string) =>
  `${workspacePath(workspaceId)}/workflows/${seg(workflowName)}${projectId ? `?project=${seg(projectId)}` : ''}`

/** Create a new workflow in a workspace (optionally copying an existing built-in or project workflow). */
export const newWorkflowPath = (
  workspaceId: string,
  opts?: { projectId?: string; copyFrom?: string; copyProject?: string },
) => {
  const params = new URLSearchParams()
  if (opts?.projectId) params.set('project', opts.projectId)
  if (opts?.copyFrom) params.set('copy', opts.copyFrom)
  if (opts?.copyProject) params.set('copyProject', opts.copyProject)
  const qs = params.toString()
  return `${workspacePath(workspaceId)}/workflows/new${qs ? `?${qs}` : ''}`
}

/** Reach a workflow page from outside a workspace URL (for example a task header's workflow chip). */
export const standaloneWorkflowPath = (workflowName: string, projectId?: string) =>
  `/w/workflows/${seg(workflowName)}${projectId ? `?project=${seg(projectId)}` : ''}`

/**
 * Where a task header's workflow chip goes: Classic's own project-scoped `/workflows/:name`
 * (a flat path the project router prefixes), or the new view's standalone page. Null for an
 * inline chain (`(planned)` and friends), which has no page.
 */
export function runWorkflowChipTarget(
  workflow: string | undefined,
  opts: { newView: boolean; projectId?: string | undefined },
): { to: string; scoped: boolean } | null {
  if (!workflow || workflow.startsWith('(')) return null
  if (opts.newView) return { to: standaloneWorkflowPath(workflow, opts.projectId), scoped: false }
  return { to: `/workflows/${seg(workflow)}`, scoped: true }
}

/**
 * The workspace a standalone workflow page borrows: the remembered one, else the first. With a
 * `?project=`, only a workspace that includes that project; none → null, scoped by the project.
 */
export function standaloneWorkflowWorkspace<W extends Pick<ManagerSummary, 'id' | 'projects'>>(
  workspaces: readonly W[],
  remembered: string | null,
  projectId: string | null,
): W | null {
  const candidates = projectId
    ? workspaces.filter((candidate) => candidate.projects === 'all' || candidate.projects.includes(projectId))
    : workspaces
  return (
    (remembered ? candidates.find((candidate) => candidate.id === remembered) : undefined) ??
    candidates[0] ??
    null
  )
}

/** The workspace a new-view URL is about, or null on the cross-workspace pages. */
export function workspaceIdOf(pathname: string): string | null {
  const match = /^\/ws\/([^/?#]+)/.exec(pathname)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}

/** The goal a new-view URL is about (`/ws/:id/goals/:goalId`), never the `new` page. */
export function goalIdOf(pathname: string): string | null {
  const match = /^\/ws\/[^/?#]+\/goals\/([^/?#]+)/.exec(pathname)
  if (!match?.[1] || match[1] === 'new') return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}

const LAST_WORKSPACE_KEY = 'cez-new-view-workspace'

/** Per browser: the workspace `/w` opens, so coming back lands where you were. */
export function rememberWorkspace(workspaceId: string): void {
  try {
    localStorage.setItem(LAST_WORKSPACE_KEY, workspaceId)
  } catch {
    // Private mode: `/w` opens the first workspace.
  }
}

export function rememberedWorkspace(): string | null {
  try {
    return localStorage.getItem(LAST_WORKSPACE_KEY)
  } catch {
    return null
  }
}

/** A branch's tool in the goal URL (item-879fef): Changes, Commits, Files, Assets, Terminal or the app's preview. */
export type GoalBranchPage = 'changes' | 'commits' | 'files' | 'assets' | 'terminal' | 'preview'

/** A goal's task, opened as its branch beside the goal chat; `view` picks the tool it opens on. */
export const goalTaskPath = (workspaceId: string, goalId: string, projectId: string, runId: string, view?: GoalBranchPage) =>
  `${goalPath(workspaceId, goalId)}/tasks/${seg(projectId)}/${seg(runId)}${view ? `/${view}` : ''}`

/** A task's own sub-pages, as Classic names them under `/p/:project/tasks/:id/…`. */
export const TASK_SUB_PAGES = ['chat', 'changes', 'files', 'graph', 'commits', 'notes', 'preview', 'assets', 'terminal'] as const
export type TaskSubPage = (typeof TASK_SUB_PAGES)[number]

/**
 * Any task, from anywhere in the new view: it opens inside its goal's page when it has one
 * (prototype `openTask`), else on the new view's own task page. `rest` is a sub-page
 * (`changes`, `commits/<sha>`, `assets/<name>`).
 */
export const newViewTaskPath = (projectId: string, runId: string, rest?: string) =>
  `${NEW_VIEW_TASKS}/${seg(projectId)}/${seg(runId)}${rest ? `/${rest}` : ''}`

/**
 * Classic's task URL (`/p/:project/tasks/:id/…`, or the boot project's unscoped `/tasks/:id/…`)
 * as the new view's, or null for any other URL. Keeps the sub-page, search and hash.
 */
export function newViewTaskFromClassic(pathname: string, bootProjectId: string | null, search = '', hash = ''): string | null {
  const match = /^(?:\/p\/([^/]+))?\/tasks\/([^/]+)(?:\/(.*?))?\/?$/.exec(pathname)
  if (!match) return null
  const [, scoped, runId, rest] = match
  const projectId = scoped ? decodeURIComponent(scoped) : bootProjectId
  if (!projectId || !runId) return null
  if (rest && !TASK_SUB_PAGES.some((page) => rest === page || rest.startsWith(`${page}/`))) return null
  return `${newViewTaskPath(projectId, decodeURIComponent(runId), rest || undefined)}${search}${hash}`
}

/** Where "Back" goes from an opened task: the new-view page it was opened from. */
export interface TaskFrom { from?: string }

/** The back link's words for the page a task was opened from. */
export function backLabel(from: string): string {
  const path = from.split(/[?#]/)[0] ?? ''
  if (path === NEW_VIEW_TASKS) return 'Back to Tasks'
  if (path === NEW_VIEW_NOW) return 'Back to Now'
  if (/^\/ws\/[^/]+\/routines$/.test(path)) return 'Back to Routines'
  if (/^\/ws\/[^/]+\/routines\/scripts$/.test(path)) return 'Back to Scripts'
  if (/^\/ws\/[^/]+\/done$/.test(path)) return 'Back to Done goals'
  if (/^\/ws\/[^/]+\/goals\/[^/]+$/.test(path)) return 'Back to the goal’s chat'
  if (/^\/ws\/[^/]+(?:\/chat)?$/.test(path)) return 'Back to the workspace'
  return 'Back'
}

let lastPage: string | null = null
const isTaskPage = (pathname: string) => /^\/w\/tasks\/[^/]+\/[^/]+/.test(pathname) || /^\/ws\/[^/]+\/goals\/[^/]+\/tasks\//.test(pathname)

/** The shell records each new-view page it shows; an opened task's Back goes to the last one. */
export function rememberNewViewPage(pathname: string, search = ''): void {
  if (isNewViewPathname(pathname) && !isTaskPage(pathname)) lastPage = `${pathname}${search}`
}

export function lastNewViewPage(): string | null {
  return lastPage
}

/**
 * Classic pages that have a counterpart here, for someone who chose the new view: tasks open as new
 * view tasks; the manager chat's questions and approvals are answered on Now; a new workspace starts
 * with the first run. Null for anything else, the manager chat's conversation included (it stays Classic's).
 */
export function newViewFromClassic(pathname: string, bootProjectId: string | null, search = '', hash = ''): string | null {
  const task = newViewTaskFromClassic(pathname, bootProjectId, search, hash)
  if (task) return task
  if (pathname === '/tasks') return NEW_VIEW_TASKS
  if (pathname === '/manager') return NEW_VIEW_HOME
  if (pathname === '/manager/new') return NEW_VIEW_WELCOME
  if (pathname === '/manager/approvals') return NEW_VIEW_NOW
  // A question or approval in the workspace chat is answered on Now; the chat itself has no page here yet.
  const manager = /^\/manager\/([^/]+)\/?$/.exec(pathname)
  if (manager?.[1] && (hash.startsWith('#decision-') || hash === '#needs-you')) return `${NEW_VIEW_NOW}?ws=${manager[1]}`
  return null
}

let inNewView = false
let leavingNewView = false

/** The shell notes which chrome it last showed; a link out of the new view then stays in it. */
export function noteShownView(newView: boolean): void {
  inNewView = newView
  if (!newView) leavingNewView = false
}

/** "Back to Classic" and the other deliberate ways out: the next Classic page is meant. */
export function leaveNewView(): void {
  leavingNewView = true
}

/** True while a Classic URL is reached from inside the new view (not by the switch back to Classic). */
export function stayInNewView(storedNewView: boolean): boolean {
  return !leavingNewView && (storedNewView || inNewView)
}

/**
 * True whenever the new-view shell & sidebar must wrap `pathname`: on every `/w` and `/ws` URL,
 * and on every other route (workflow graph editor, settings, PR views, project pages, usage, etc.)
 * while the new view is on or was navigated from.
 */
export function shouldUseNewViewShell(pathname: string, storedNewView: boolean): boolean {
  return isNewViewPathname(pathname) || stayInNewView(storedNewView)
}
