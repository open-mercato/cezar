/**
 * The one resolver for every deep link that reaches the cockpit while the new view is on (item-28a057):
 * the notch/island, OS notifications, phone push taps and Classic links all land on a Classic URL
 * (`/manager/<id>…`, `/tasks/…`), and this turns it into a new-view page. It never returns a Classic
 * manager URL, so the Classic manager page can never render inside the new shell.
 */
import { parseQuestionKey, type AttentionItem } from '@open-mercato/cezar-api-client'

import { isNowManagerDecision, nowItemHref } from './now-decision-target'
import {
  DESKTOP_FOR_YOU, NEW_VIEW_FOR_YOU, NEW_VIEW_HOME, NEW_VIEW_NOW, NEW_VIEW_WELCOME,
  goalDecisionPath, goalPath, isNewViewPathname, newViewFromClassic, workspaceChatPath, workspacePath,
} from './paths'
import { phoneManagerDestination, phoneNowDestination } from './phone-navigation'

export interface DeepLink {
  pathname: string
  search?: string
  hash?: string
}

export interface DeepLinkContext {
  phone: boolean
  bootProjectId: string | null
  /** The attention list, when loaded: it names the goal a question belongs to. */
  attention?: readonly AttentionItem[] | undefined
}

/** Classic's manager pages: `/manager` and everything under it. */
export function isClassicManagerPath(pathname: string): boolean {
  return /^\/manager(?:\/|$)/.test(pathname)
}

const RESERVED = new Set(['new', 'now', 'approvals', 'questions'])

/** A Classic workspace chat (`/manager/:id`, `/manager/:id/goals/:goal`): the notch's and push tap's link. */
export function managerChatOf(pathname: string): { workspaceId: string; goalId: string | null } | null {
  const match = /^\/manager\/([^/]+)(?:\/goals\/([^/]+))?\/?$/.exec(pathname)
  if (!match?.[1]) return null
  const workspaceId = decoded(match[1])
  if (!workspaceId || RESERVED.has(workspaceId)) return null
  return { workspaceId, goalId: match[2] ? decoded(match[2]) ?? null : null }
}

/** True when resolving `pathname` reads the attention list, so the caller waits for it. */
export function deepLinkNeedsAttention(pathname: string): boolean {
  return managerChatOf(pathname) !== null
}

/**
 * The new-view page for `link`, or null when `link` is already a new-view page or a shared page the
 * new view keeps (settings, project pages). Never a `/manager…` URL.
 */
export function resolveNewViewDeepLink(link: DeepLink, ctx: DeepLinkContext): string | null {
  const { pathname, search = '', hash = '' } = link
  if (isNewViewPathname(pathname)) return null
  const chat = managerChatOf(pathname)
  if (chat) return workspaceTarget(chat.workspaceId, chat.goalId, search, hash, ctx)
  const desktop = newViewFromClassic(pathname, ctx.bootProjectId, search, hash)
  const target = ctx.phone
    ? phoneManagerDestination(pathname, hash, search) ?? (desktop?.split('?')[0] === NEW_VIEW_NOW ? null : desktop)
    : desktop
  if (target) return target
  if (!isClassicManagerPath(pathname)) return null
  // Classic manager pages without a direct twin; never render them in the new shell.
  if (pathname.startsWith('/manager/questions')) return ctx.phone || DESKTOP_FOR_YOU ? NEW_VIEW_FOR_YOU : NEW_VIEW_NOW
  if (pathname.startsWith('/manager/new')) return NEW_VIEW_WELCOME
  if (pathname.startsWith('/manager/now')) return ctx.phone ? NEW_VIEW_FOR_YOU : NEW_VIEW_NOW
  return NEW_VIEW_HOME
}

/** A question opens its card in its goal's chat; no question opens the goal, else the workspace. */
function workspaceTarget(workspaceId: string, goalId: string | null, search: string, hash: string, ctx: DeepLinkContext): string {
  const params = new URLSearchParams(search)
  if (goalId) params.set('goalId', goalId)
  const explicit = phoneNowDestination(workspaceId, hash, params.toString())
  const items = (ctx.attention ?? []).filter((item) => item.managerId === workspaceId && !item.settled)

  // A named decision with no goal: the attention list says which goal's reply box holds it.
  const decision = /^\/ws\/[^/]+\/chat#decision-(.+)$/.exec(explicit)
  if (decision?.[1]) {
    const messageId = decoded(decision[1]) ?? ''
    const owner = items.find((item) => messageIdOf(item) === messageId && item.goalId)
    return owner?.goalId ? goalDecisionPath(workspaceId, owner.goalId, messageId) : explicit
  }
  if (explicit !== `${workspaceChatPath(workspaceId)}#needs-you`) return explicit

  // Nothing named (the notch, a push tap): the workspace's first open question, as For you opens it.
  const first = items.find((item) => isNowManagerDecision(item) && item.kind === 'question')
    ?? items.find((item) => isNowManagerDecision(item))
    ?? items.find((item) => item.kind === 'question')
  if (first) return nowItemHref(first, ctx.phone)
  const goal = items.find((item) => item.goalId)?.goalId
  return goal ? goalPath(workspaceId, goal) : workspaceChatPath(workspaceId)
}

function messageIdOf(item: AttentionItem): string | undefined {
  if (item.kind === 'approval') return item.actionId
  const source = item.questionKey ? parseQuestionKey(item.questionKey) : undefined
  return source?.kind === 'manager' ? source.messageId : undefined
}

function decoded(value: string): string | undefined {
  try { return decodeURIComponent(value) } catch { return undefined }
}
