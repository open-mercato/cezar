import { parseQuestionKey, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { isCezarShell } from '@/lib/phone-app'
import { DESKTOP_NAV_MIN_WIDTH } from '@/lib/use-compact-navigation'

import { NEW_VIEW_HOME, goalDecisionPath, goalPath, goalTaskPath, newViewTaskPath, rememberedWorkspace, workspaceChatPath, workspaceDecisionPath } from './paths'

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
