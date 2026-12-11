import { parseQuestionKey, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { isCezarShell } from '@/lib/phone-app'
import { DESKTOP_NAV_MIN_WIDTH } from '@/lib/use-compact-navigation'

import { NEW_VIEW_FOR_YOU, NEW_VIEW_HOME, NEW_VIEW_MORE, NEW_VIEW_NOW, NEW_VIEW_TASKS, goalDecisionPath, goalIdOf, goalPath, goalTaskPath, newViewTaskPath, rememberedWorkspace, workspaceChatPath, workspaceDecisionPath, workspaceGoalsPath, workspaceIdOf, workspacePath } from './paths'
import { NEW_VIEW_PHONE_TASKS, goalTodoPath } from './phone-tasks-model'
import { NEW_VIEW_TODOS } from './todos-model'

export type PhoneTabId = 'todos' | 'tasks' | 'workspaces'

/** The Tasks tab's page: Running / Queued (item-4d525d). `/w/tasks` stays the full list. */
export { NEW_VIEW_PHONE_TASKS }
/** The Workspaces tab's root: every workspace, one row each (prototype B `scrWsList`). */
export const NEW_VIEW_WORKSPACES = '/w/workspaces'
/** Inside a goal the Tasks tab becomes that goal's "Checklist N" list (item-4d525d builds the page). */
export const phoneGoalTodoPath = goalTodoPath

const GOAL_TODO = /^\/ws\/[^/]+\/goals\/[^/]+\/todo(?:\/|$)/
const under = (pathname: string, root: string) => pathname === root || pathname.startsWith(`${root}/`)
const pathOf = (url: string) => url.split(/[?#]/)[0] ?? url

/** For you URLs that only redirect on a phone: a question deep link (`/w/now…#…`) and legacy `/w/todos`. */
function isTabRedirect(url: string): boolean {
  const path = pathOf(url)
  return path === NEW_VIEW_TODOS || (path === NEW_VIEW_NOW && url.includes('#'))
}

/** The bottom-bar tab a URL belongs to (spec 2026-12-04-phone-bottom-nav, Variant B); null for pages outside the tabs. */
export function currentTab(pathname: string): PhoneTabId | null {
  if (pathname === NEW_VIEW_FOR_YOU || pathname === NEW_VIEW_TODOS || pathname === NEW_VIEW_NOW) return 'todos'
  if (under(pathname, NEW_VIEW_PHONE_TASKS) || under(pathname, NEW_VIEW_TASKS) || GOAL_TODO.test(pathname)) return 'tasks'
  // `/w` and legacy URLs (`/manager/…`) only redirect; a stack holding one would bounce its tab there.
  if (pathname === NEW_VIEW_MORE || pathname === NEW_VIEW_HOME || !/^\/ws?\//.test(pathname)) return null
  return 'workspaces'
}

/** Each tab's own back stack of URLs (prototype `S.stacks`); `goalTodo` is the Tasks tab while a goal is open. */
export type PhoneStackKey = PhoneTabId | 'goalTodo'
export interface PhoneTabState {
  tab: PhoneTabId | null
  stacks: Record<PhoneStackKey, string[]>
}

export const emptyPhoneTabs = (): PhoneTabState => ({ tab: null, stacks: { todos: [], tasks: [], workspaces: [], goalTodo: [] } })

/** The goal the Workspaces stack is inside, if any: it keeps its name in the bar on every tab. */
export function phoneGoalContext(state: PhoneTabState): { workspaceId: string; goalId: string } | null {
  for (const url of [...state.stacks.workspaces].reverse()) {
    const path = pathOf(url)
    const goalId = goalIdOf(path)
    const workspaceId = workspaceIdOf(path)
    if (goalId && workspaceId) return { workspaceId, goalId }
  }
  return null
}

/** The workspace the Workspaces stack is inside, if any. */
export function phoneWorkspaceContext(state: PhoneTabState): string | null {
  for (const url of [...state.stacks.workspaces].reverse()) {
    const workspaceId = workspaceIdOf(pathOf(url))
    if (workspaceId) return workspaceId
  }
  return null
}

function stackKey(tab: PhoneTabId, state: PhoneTabState): PhoneStackKey {
  return tab === 'tasks' && phoneGoalContext(state) ? 'goalTodo' : tab
}

function rootOf(key: PhoneStackKey, state: PhoneTabState): string {
  if (key === 'todos') return NEW_VIEW_FOR_YOU
  if (key === 'tasks') return NEW_VIEW_PHONE_TASKS
  if (key === 'workspaces') return NEW_VIEW_WORKSPACES
  const goal = phoneGoalContext(state)
  return goal ? phoneGoalTodoPath(goal.workspaceId, goal.goalId) : NEW_VIEW_PHONE_TASKS
}

/** The Workspaces pages above a URL: the list, its workspace, its goal. */
export function workspacesAncestors(pathname: string): string[] {
  const workspaceId = workspaceIdOf(pathname)
  const goalId = goalIdOf(pathname)
  const chain = [NEW_VIEW_WORKSPACES]
  if (workspaceId) chain.push(workspaceGoalsPath(workspaceId))
  if (workspaceId && goalId) chain.push(goalPath(workspaceId, goalId))
  return chain.filter((url) => url !== pathname)
}

/** One level up in the Workspaces tab: anything under a goal → the goal → its workspace's goals → the list. */
export function workspacesUp(pathname: string): string {
  return workspacesAncestors(pathname).at(-1) ?? NEW_VIEW_WORKSPACES
}

function stackOf(key: PhoneStackKey, state: PhoneTabState): string[] {
  const root = rootOf(key, state)
  const stack = state.stacks[key]
  // A goal's Checklist stack belongs to that goal: opening another goal starts it afresh.
  return stack.length && pathOf(stack[0]!) === pathOf(root) ? stack : [root]
}

export type PhoneVisit = 'push' | 'replace' | 'pop' | 'tab'

/**
 * Records a page in its tab's stack. Revisiting a URL already in the stack (Back, a tab tap) cuts
 * the stack there; a link from another tab starts that tab's stack from the page's ancestors, as
 * prototype `openGoal` does; anything else pushes.
 */
export function visitPhoneTab(state: PhoneTabState, url: string, how: PhoneVisit): PhoneTabState {
  const path = pathOf(url)
  const tab = currentTab(path)
  // A redirect never becomes a tab's page, or the tab would reopen the deep-linked question.
  if (!tab || isTabRedirect(url)) return { ...state, tab: null }
  const key = stackKey(tab, state)
  const fresh = tab === 'workspaces' ? [...workspacesAncestors(path), url] : [rootOf(key, state), url]
  const own = stackOf(key, state)
  const at = own.findIndex((entry) => pathOf(entry) === path)
  const crossed = state.tab !== tab
  let stack: string[]
  if (at >= 0 && (how === 'pop' || how === 'tab' || !crossed)) stack = [...own.slice(0, at), url]
  else if (crossed && how !== 'tab') stack = fresh.filter((entry, index) => index === fresh.length - 1 || pathOf(entry) !== path)
  else if (how === 'replace' && own.length > 1) stack = [...own.slice(0, -1), url]
  else if (how === 'pop') stack = fresh.filter((entry, index) => index === fresh.length - 1 || pathOf(entry) !== path)
  else stack = [...own, url]
  const next: PhoneTabState = { tab, stacks: { ...state.stacks, [key]: stack } }
  // A different goal in the Workspaces stack means a different Checklist behind the Tasks tab.
  if (key === 'workspaces' && !sameGoal(phoneGoalContext(state), phoneGoalContext(next))) next.stacks.goalTodo = []
  return next
}

function sameGoal(a: ReturnType<typeof phoneGoalContext>, b: ReturnType<typeof phoneGoalContext>) {
  return a?.workspaceId === b?.workspaceId && a?.goalId === b?.goalId
}

/** Where a tab tap goes: another tab → where you left it; the tab you are on → one level up. */
export function phoneTabHref(tab: PhoneTabId, state: PhoneTabState, currentUrl: string): string {
  const key = stackKey(tab, state)
  const stack = stackOf(key, state)
  if (state.tab !== tab) return stack.at(-1)!
  if (tab === 'workspaces') return workspacesUp(pathOf(currentUrl))
  return stack[0]!
}

/** The Workspaces tab names where a tap takes you, never where you are (item-4beeca). */
export interface PhonePlaceTab {
  href: string
  label: string
}

const TASK_PAGE = /^\/w\/tasks\/([^/]+)\/([^/]+)/

/**
 * The third tab's destination and label. On it, a tap goes one level up (goal chat → its workspace →
 * Workspaces). On a task page it opens the task's goal, else its workspace (`taskPlace`). From any
 * other tab it returns to where the Workspaces tab was left.
 */
export function phonePlaceTab(
  state: PhoneTabState,
  currentUrl: string,
  names: { workspace: (id: string) => string | undefined; goal: (workspaceId: string, goalId: string) => string | undefined },
  taskPlace?: (projectId: string, runId: string) => { workspaceId: string; goalId?: string } | undefined,
): PhonePlaceTab {
  const path = pathOf(currentUrl)
  const task = TASK_PAGE.exec(path)
  const place = task && taskPlace ? taskPlace(decodeURIComponent(task[1]!), decodeURIComponent(task[2]!)) : undefined
  const href = place
    ? place.goalId ? goalPath(place.workspaceId, place.goalId) : workspaceGoalsPath(place.workspaceId)
    : phoneTabHref('workspaces', state, currentUrl)
  return { href, label: placeLabel(href, names) }
}

function placeLabel(url: string, names: Parameters<typeof phonePlaceTab>[2]): string {
  const path = pathOf(url)
  const workspaceId = workspaceIdOf(path)
  const goalId = goalIdOf(path)
  if (workspaceId && goalId) return names.goal(workspaceId, goalId) ?? 'Goal'
  if (workspaceId) return names.workspace(workspaceId) ?? 'Workspace'
  return 'Workspaces'
}

/** The page under this one in the current tab's stack, or null at a tab's root. */
export function phoneStackBack(state: PhoneTabState): string | null {
  if (!state.tab) return null
  const stack = stackOf(stackKey(state.tab, state), state)
  return stack.length > 1 ? stack[stack.length - 2]! : null
}

/** A stack page's short name for the header's Back (prototype `backLabelFor`). */
export function phoneStackLabel(url: string, names: { workspace: (id: string) => string | undefined; goal: (workspaceId: string, goalId: string) => string | undefined }): string {
  const path = pathOf(url)
  if (path === NEW_VIEW_FOR_YOU || path === NEW_VIEW_TODOS || path === NEW_VIEW_NOW) return 'For you'
  if (GOAL_TODO.test(path)) return 'Checklist'
  if (path === NEW_VIEW_PHONE_TASKS || path === NEW_VIEW_TASKS) return 'Tasks'
  if (path === NEW_VIEW_WORKSPACES) return 'Workspaces'
  const workspaceId = workspaceIdOf(path)
  const goalId = goalIdOf(path)
  if (workspaceId && goalId && path === goalPath(workspaceId, goalId)) return names.goal(workspaceId, goalId) ?? 'Goal'
  if (workspaceId && (path === workspaceGoalsPath(workspaceId) || path === workspaceChatPath(workspaceId) || path === workspacePath(workspaceId))) return names.workspace(workspaceId) ?? 'Workspace'
  return 'Back'
}

const TABS_KEY = 'cez-phone-tabs'

/** The stacks survive a reload of the tab (per browser tab, like history itself). */
export function loadPhoneTabs(): PhoneTabState {
  try {
    const raw = JSON.parse(sessionStorage.getItem(TABS_KEY) ?? 'null') as Partial<PhoneTabState> | null
    const fresh = emptyPhoneTabs()
    if (!raw || typeof raw !== 'object' || !raw.stacks) return fresh
    for (const key of Object.keys(fresh.stacks) as PhoneStackKey[]) {
      const list = (raw.stacks as Record<string, unknown>)[key]
      if (Array.isArray(list)) fresh.stacks[key] = list.filter((entry): entry is string => typeof entry === 'string' && entry.startsWith('/') && !isTabRedirect(entry)).slice(-30)
    }
    return fresh
  } catch {
    return emptyPhoneTabs()
  }
}

export function savePhoneTabs(state: PhoneTabState): void {
  try {
    sessionStorage.setItem(TABS_KEY, JSON.stringify({ stacks: state.stacks }))
  } catch {
    // Private mode: the stacks live as long as the page.
  }
}

/** Before the shell measures its width, use the same initial viewport rule. */
export function isNewViewPhoneViewport(): boolean {
  return isCezarShell() || window.innerWidth < DESKTOP_NAV_MIN_WIDTH
}

/**
 * Where `/w` lands once there is a workspace: For you on a phone (spec 2026-12-04-phone-bottom-nav,
 * the bar's first tab), the remembered workspace on desktop.
 */
export function newViewHomeTarget(phone: boolean, workspaces: readonly ManagerSummary[], remembered = rememberedWorkspace()): string {
  if (phone) return NEW_VIEW_FOR_YOU
  const target = workspaces.find((workspace) => workspace.id === remembered) ?? workspaces[0]
  return target ? workspaceChatPath(target.id) : NEW_VIEW_HOME
}

export function activePhoneWorkspace(workspaces: readonly ManagerSummary[]) {
  const remembered = rememberedWorkspace()
  return workspaces.find((workspace) => workspace.id === remembered && !workspace.closed)
    ?? workspaces.find((workspace) => !workspace.closed)
    ?? workspaces[0]
}

/** Location state the header's ⋯ carries to More: the screen it was opened from (item-5cbbfd). */
export interface PhoneMoreState { phoneMoreFrom: string }

export function phoneMoreOrigin(state: unknown): string | undefined {
  const from = (state as Partial<PhoneMoreState> | null)?.phoneMoreFrom
  return typeof from === 'string' && from.startsWith('/') ? from : undefined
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
