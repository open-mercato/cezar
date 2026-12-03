import { parseQuestionKey, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { isCezarShell } from '@/lib/phone-app'
import { DESKTOP_NAV_MIN_WIDTH } from '@/lib/use-compact-navigation'

import { NEW_VIEW_CHAT, NEW_VIEW_HOME, NEW_VIEW_MORE, NEW_VIEW_TASKS, rememberedWorkspace, workspaceChatPath, workspaceDecisionPath } from './paths'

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

export function phoneTab(pathname: string): 'workspaces' | 'chat' | 'more' {
  if (pathname === NEW_VIEW_CHAT || /^\/ws\/[^/]+\/chat\/?$/.test(pathname)) return 'chat'
  if (pathname === NEW_VIEW_MORE || pathname === NEW_VIEW_TASKS || pathname.startsWith(`${NEW_VIEW_TASKS}/`)) return 'more'
  return 'workspaces'
}

/** Old scoped Now links named an exact workspace question or approval in the hash. */
export function phoneNowDestination(workspaceId: string | null, hash: string): string {
  if (hash.startsWith('#now-decision-')) {
    let key: string
    try { key = decodeURIComponent(hash.slice('#now-decision-'.length)) } catch { key = '' }
    if (key.startsWith('question:')) {
      const question = parseQuestionKey(key.slice('question:'.length))
      if (question?.kind === 'manager' && (!workspaceId || question.managerId === workspaceId)) {
        return workspaceDecisionPath(question.managerId, question.messageId)
      }
    }
    const approvalPrefix = `approval:${workspaceId}:`
    if (workspaceId && key.startsWith(approvalPrefix) && key.length > approvalPrefix.length) {
      return workspaceDecisionPath(workspaceId, key.slice(approvalPrefix.length))
    }
  }
  if (!workspaceId) return NEW_VIEW_HOME
  const anchor = hash.startsWith('#decision-') ? hash : '#needs-you'
  return `${workspaceChatPath(workspaceId)}${anchor}`
}

/** Native notification taps still arrive at the Classic manager URL. */
export function phoneManagerDestination(pathname: string, hash: string): string | null {
  if (/^\/(?:now|manager\/(?:now|approvals))\/?$/.test(pathname)) return NEW_VIEW_HOME
  const match = /^\/manager\/([^/]+)\/?$/.exec(pathname)
  if (!match?.[1] || match[1] === 'new' || match[1] === 'questions') return null
  try {
    return phoneNowDestination(decodeURIComponent(match[1]), hash)
  } catch {
    return NEW_VIEW_HOME
  }
}
