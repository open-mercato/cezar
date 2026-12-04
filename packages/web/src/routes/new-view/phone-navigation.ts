import { parseQuestionKey, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { isCezarShell } from '@/lib/phone-app'
import { DESKTOP_NAV_MIN_WIDTH } from '@/lib/use-compact-navigation'

import { NEW_VIEW_HOME, NEW_VIEW_MORE, NEW_VIEW_NOW, NEW_VIEW_TASKS, goalDecisionPath, goalPath, goalTaskPath, newViewTaskPath, rememberedWorkspace, workspaceChatPath, workspaceDecisionPath, workspacePath } from './paths'

export type PhoneTabId = 'now' | 'tasks' | 'manager' | 'more'

export function currentTab(pathname: string): PhoneTabId {
  if (pathname === NEW_VIEW_NOW) return 'now'
  if (pathname === NEW_VIEW_TASKS || pathname.startsWith(`${NEW_VIEW_TASKS}/`)) return 'tasks'
  if (pathname === NEW_VIEW_MORE) return 'more'
  return 'manager'
}

/**
 * Where the Manager tab goes (prototype `phoneTab`): from another tab, back to the workspace you
 * were in; inside a workspace, up to `/w` (which opens that workspace's home).
 */
export function managerTabHref(pathname: string, remembered: string | null): string {
  return currentTab(pathname) !== 'manager' && remembered ? workspacePath(remembered) : NEW_VIEW_HOME
}

/** Say something is the workspace home's compose control, not a global FAB. */
export function showPhoneSay(pathname: string): boolean {
  return /^\/ws\/[^/]+\/?$/.test(pathname)
}

/** Before the shell measures its width, use the same initial viewport rule. */
export function isNewViewPhoneViewport(): boolean {
  return isCezarShell() || window.innerWidth < DESKTOP_NAV_MIN_WIDTH
}

export function activePhoneWorkspace(workspaces: readonly ManagerSummary[]) {
  const remembered = rememberedWorkspace()
  return workspaces.find((workspace) => workspace.id === remembered && !workspace.closed)
    ?? workspaces.find((workspace) => !workspace.closed)
    ?? workspaces[0]
}

export interface PhoneQuestionState {
  phoneQuestions: string
}

export function questionStackWorkspace(state: unknown): string | undefined {
  const id = (state as Partial<PhoneQuestionState> | null)?.phoneQuestions
  return typeof id === 'string' && id.length > 0 ? id : undefined
}

function oldDecisionKey(hash: string) {
  const prefix = '#now-decision-'
  if (hash.startsWith(prefix)) return decoded(hash.slice(prefix.length))
  return undefined
}

function decoded(value: string) {
  try { return decodeURIComponent(value) } catch { return undefined }
}

/** Resolve identifiers before applying the workspace-only notification fallback. */
export function phoneNowDestination(workspaceId: string | null, hash: string, search = ''): string {
  const params = new URLSearchParams(search)
  const goalId = params.get('goalId') || params.get('goal')
  const legacy = oldDecisionKey(hash)
  const question = parseQuestionKey(legacy?.startsWith('question:') ? legacy.slice('question:'.length) : params.get('questionKey') ?? '')
  if (question?.kind === 'task') {
    const path = workspaceId && goalId
      ? goalTaskPath(workspaceId, goalId, question.projectId, question.runId)
      : newViewTaskPath(question.projectId, question.runId)
    return `${path}#ask-${encodeURIComponent(question.requestId)}`
  }
  const projectId = params.get('projectId')
  const runId = params.get('runId')
  if (projectId && runId) {
    const path = workspaceId && goalId ? goalTaskPath(workspaceId, goalId, projectId, runId) : newViewTaskPath(projectId, runId)
    return path + (hash === '#ask' || hash.startsWith('#ask-') ? hash : '')
  }
  const approval = legacy?.match(/^approval:([^:]+):(.+)$/)
  const message = hash.startsWith('#decision-') ? decoded(hash.slice('#decision-'.length)) : params.get('actionId') ?? params.get('decision')
  const managerQuestion = question?.kind === 'manager' && (!workspaceId || question.managerId === workspaceId) ? question : undefined
  const approvalMatches = approval?.[1] && (!workspaceId || approval[1] === workspaceId)
  const ws = workspaceId ?? managerQuestion?.managerId ?? (approvalMatches ? approval?.[1] : undefined)
  if (!ws) return NEW_VIEW_HOME
  const messageId = managerQuestion?.messageId ?? (approvalMatches ? approval?.[2] : undefined) ?? message
  if (messageId) return goalId ? goalDecisionPath(ws, goalId, messageId) : workspaceDecisionPath(ws, messageId)
  return goalId ? `${goalPath(ws, goalId)}${hash}` : `${workspaceChatPath(ws)}#needs-you`
}

/** Native notification and legacy manager URLs use the same identifier rules as Now. */
export function phoneManagerDestination(pathname: string, hash: string, search = ''): string | null {
  if (/^\/(?:now|manager\/(?:now|approvals))\/?$/.test(pathname)) {
    return phoneNowDestination(new URLSearchParams(search).get('ws'), hash, search)
  }
  const match = /^\/manager\/([^/]+)(?:\/goals\/([^/]+))?\/?$/.exec(pathname)
  if (!match?.[1] || match[1] === 'new' || match[1] === 'questions') return null
  const workspaceId = decoded(match[1])
  if (!workspaceId) return NEW_VIEW_HOME
  const params = new URLSearchParams(search)
  if (match[2]) params.set('goalId', decoded(match[2]) ?? '')
  return phoneNowDestination(workspaceId, hash, params.toString())
}
