import { parseQuestionKey, type AttentionItem } from '@open-mercato/cezar-api-client'

import { itemHref } from '@/routes/now/now-attention-model'

import { anchorTarget } from './anchor-seek'
import { NEW_VIEW_NOW, NOW_SCOPE_PARAM, goalDecisionPath, goalPath, newViewFromClassic, workspaceDecisionPath, workspaceChatPath } from './paths'

const NOW_DECISION_PREFIX = 'now-decision-'

export const nowDecisionAnchorId = (key: string) => `${NOW_DECISION_PREFIX}${key}`

export function nowDecisionFocusKey(hash: string): string | null {
  const anchor = anchorTarget(hash)
  return anchor?.startsWith(NOW_DECISION_PREFIX) ? anchor.slice(NOW_DECISION_PREFIX.length) || null : null
}

function scopedNow(managerId: string): string {
  return `${NEW_VIEW_NOW}?${NOW_SCOPE_PARAM}=${encodeURIComponent(managerId)}`
}

/** Preserve Now's existing destinations for tasks and manager items without a decision target. */
export function newViewHref(classic: string): string {
  const url = new URL(classic, 'http://x')
  const chat = /^\/manager\/([^/]+)$/.exec(url.pathname)
  if (chat?.[1] && chat[1] !== 'approvals' && chat[1] !== 'new') return `${NEW_VIEW_NOW}?${NOW_SCOPE_PARAM}=${chat[1]}`
  return newViewFromClassic(url.pathname, null, url.search, url.hash) ?? classic
}

export function isNowManagerDecision(item: AttentionItem): item is AttentionItem & {
  managerId: string
  kind: 'approval' | 'question'
} {
  return Boolean(item.managerId) && !(item.projectId && item.runId) && (item.kind === 'approval' || item.kind === 'question')
}

export function nowItemHref(item: AttentionItem, phone = false): string {
  if (!isNowManagerDecision(item)) {
    // A workspace message with no question opens its goal, else the workspace (item-28a057).
    if (item.managerId && !(item.projectId && item.runId) && item.kind === 'message') {
      return item.goalId ? goalPath(item.managerId, item.goalId) : workspaceChatPath(item.managerId)
    }
    return newViewHref(itemHref(item))
  }
  const source = item.kind === 'question' && item.questionKey ? parseQuestionKey(item.questionKey) : undefined
  const questionId = source?.kind === 'manager' && source.managerId === item.managerId ? source.messageId : undefined
  const messageId = item.kind === 'approval' ? item.actionId : questionId
  if (item.goalId && messageId) {
    return goalDecisionPath(item.managerId, item.goalId, messageId)
  }
  if (phone && messageId) return workspaceDecisionPath(item.managerId, messageId)
  return `${scopedNow(item.managerId)}#${encodeURIComponent(nowDecisionAnchorId(item.key))}`
}
