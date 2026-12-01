/**
 * The new view's URLs (spec 2026-11-26-manager-workspace, STACK.md). A workspace is a manager, so
 * its pages hang off the manager id under `/ws`; the pages that span every workspace (the phone
 * tabs) live under `/w`, where no manager id can shadow them.
 */
export const NEW_VIEW_HOME = '/w'
export const NEW_VIEW_NOW = '/w/now'
export const NEW_VIEW_TASKS = '/w/tasks'
export const NEW_VIEW_MORE = '/w/more'

const NEW_VIEW_PATH = /^\/(?:w|ws)(?:\/|$)/

/** True on every new-view URL: the shell swaps Classic's chrome for its own there. */
export function isNewViewPathname(pathname: string): boolean {
  return NEW_VIEW_PATH.test(pathname)
}

const seg = (value: string) => encodeURIComponent(value)

export const workspacePath = (workspaceId: string) => `/ws/${seg(workspaceId)}`
export const goalPath = (workspaceId: string, goalId: string) => `${workspacePath(workspaceId)}/goals/${seg(goalId)}`
export const goalSettingsPath = (workspaceId: string, goalId: string) => `${goalPath(workspaceId, goalId)}/settings`
export const newGoalPath = (workspaceId: string) => `${workspacePath(workspaceId)}/goals/new`
export const routinesPath = (workspaceId: string) => `${workspacePath(workspaceId)}/routines`
export const doneGoalsPath = (workspaceId: string) => `${workspacePath(workspaceId)}/done`
export const workspaceSettingsPath = (workspaceId: string) => `${workspacePath(workspaceId)}/settings`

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
