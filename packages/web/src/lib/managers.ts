import { questionSummary, scheduleSentence, stripControlLines, type AutomationSchedule } from '@open-mercato/cezar-api-client'
import type {
  ManagerTurnKind,
  ManagerAccess,
  ManagerMessage,
  ManagerActionRequest,
  ManagerActionDecisionInput,
  ManagerConfirm,
  ManagerProjects,
  ManagerSummary,
  ManagerIdleReason,
  ManagerIdleStatus,
} from '@open-mercato/cezar-api-client'

import { parseChatMessage, REFERENCE_TOKEN } from '@/components/chat/chat-message-parser'

/** Pure helpers behind the Manager surface (spec `2026-10-31-managers`): no React, no clock. */

/** The mode is the URL, never stored state — so a pasted link and Back can't disagree with it. */
export function isManagerPathname(pathname: string): boolean {
  return pathname === '/manager' || pathname.startsWith('/manager/')
}

/** A card's first question as one line, without its details: what a row, a marker or a folded card shows. */
export const askedQuestion = (message: Pick<Extract<ManagerMessage, { kind: 'assistant' }>, 'ask'>): string =>
  questionSummary(message.ask?.questions[0]?.question ?? 'A question')

export {
  hasReferenceMarker,
  inlineReferenceRequests,
  inlineReferenceText,
  managerReferences,
  parseChatMessage as parseManagerText,
  parseInlineReferences,
  parseReferenceLink,
  referenceProjectOf,
  ISSUE_LINK_PREFIX,
  PR_LINK_PREFIX,
  TASK_LINK_PREFIX,
  UNKNOWN_PROJECT,
  type InlineReference,
  type ManagerReferenceProject,
} from '@/components/chat/chat-message-parser'

// ---- `/` commands --------------------------------------------------------------------------

export interface ManagerCommand {
  name: string
  description: string
  /** What is sent as the message. Absent: the cockpit handles it through a route. */
  prompt?: string
}

export const MANAGER_COMMANDS: readonly ManagerCommand[] = [
  { name: 'status', description: 'Where things stand', prompt: 'Give me a short status of my connected projects.' },
  { name: 'attention', description: 'What needs me', prompt: 'What needs my attention right now?' },
  { name: 'tasks', description: 'Running and recent tasks', prompt: 'List the running and recently finished tasks.' },
  { name: 'prs', description: 'Open pull requests', prompt: 'List the open pull requests and what each one is waiting for.' },
  { name: 'check', description: 'Run the watch check now' },
  { name: 'stop', description: 'Stop the current turn' },
]

/** The command a whole message spells, or null. `/statusline please` is a message, not a command. */
export function parseManagerCommand(text: string): ManagerCommand | null {
  const match = /^\/([a-z]+)\s*$/.exec(text.trim())
  return match ? (MANAGER_COMMANDS.find((command) => command.name === match[1]) ?? null) : null
}

/** The newest reply when it is a failed chat turn, with what the user asked it; else undefined. */
export function retryOf(messages: readonly ManagerMessage[]): { messageId: string; text: string } | undefined {
  let at = messages.length - 1
  while (at >= 0 && messages[at]!.kind !== 'assistant' && messages[at]!.kind !== 'user') at -= 1
  const last = messages[at]
  if (last?.kind !== 'assistant' || last.turn !== 'chat' || !last.error || last.streaming) return undefined
  const asked: string[] = []
  // Everything typed during a turn folded into it, so the run of user messages before it is the question.
  for (let index = at - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'assistant') break
    if (message.kind === 'user' && message.text.trim()) asked.unshift(message.text.trim())
  }
  return asked.length > 0 ? { messageId: last.id, text: asked.join('\n\n') } : undefined
}

/** Ids of the newest auth-failed chat turn per account since its last reconnect: those draw the
 *  live reconnect card, older ones a quiet line (spec 2026-11-18-inline-account-reconnect, one card
 *  per account). Only chat turns: a reconnect replays those, never a watch or a job. */
export function liveAuthFailures(messages: readonly ManagerMessage[]): ReadonlySet<string> {
  const newest = new Map<string, string>()
  for (const message of messages) {
    if (message.kind !== 'assistant' || message.turn !== 'chat') continue
    if (message.authFailure) newest.set(`${message.authFailure.provider}:${message.authFailure.profileId}`, message.id)
    else if (message.reconnectedFrom) newest.delete(`${message.reconnectedFrom.provider}:${message.reconnectedFrom.profileId}`)
  }
  return new Set(newest.values())
}

// ---- labels --------------------------------------------------------------------------------

export function cronLabel(minutes: number): string {
  if (minutes === 0) return 'Off'
  if (minutes < 60) return `${minutes} min`
  if (minutes === 60) return '1 hour'
  if (minutes < 1440) return `${minutes / 60} hours`
  return minutes === 1440 ? '1 day' : `${minutes / 1440} days`
}

/** The access half of the projects caption: "write", "read-only" or how many are read-only. */
export function accessLabel(access: readonly ManagerAccess[]): string {
  const read = access.filter((entry) => entry === 'read').length
  if (access.length === 0) return ''
  if (read === 0) return 'write'
  return read === access.length ? 'read-only' : `${read} read-only`
}

export function projectsLabel(projects: ManagerProjects, nameOf: (id: string) => string | undefined): string {
  if (projects === 'all') return 'All projects'
  if (projects.length === 1) return nameOf(projects[0]!) ?? projects[0]!
  return `${projects.length} projects`
}

export function effortLabel(effort: string | undefined): string {
  return effort ? `${effort[0]!.toUpperCase()}${effort.slice(1)}` : ''
}

/** The sidebar's time column: a clock today, then a day, then a date. */
/** A chat message's clock: unlike the sidebar's label, an older day keeps its hour too. */
export function managerMessageTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (at.toDateString() === now.toDateString()) return time
  return `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

export function managerTimeLabel(iso: string | undefined, now: Date = new Date()): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const days = Math.round(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000,
  )
  if (days <= 0) return at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (days === 1) return 'Yesterday'
  if (days < 7) return at.toLocaleDateString([], { weekday: 'long' })
  return at.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function actionTitle(action: ManagerActionRequest): string {
  switch (action.type) {
    case 'merge-pr': return `Merge #${action.number}${action.title ? ` — ${action.title}` : ''}`
    case 'enable-automation': return `Enable automation ${action.name ?? action.automationId}`
    case 'add-job': return `Add job ${action.name}`
    case 'connector-call': return `${action.connectorName ?? action.connector}: ${action.tool}`
    case 'split': return `Move “${action.title}” out of ${action.goalTitle ?? 'its goal'}`
    case 'goal-proposal': return goalProposalQuestion(action)
    case 'handoff': return handoffQuestion(action)
    case 'complete-goal': return `“${action.goalTitle}” looks reached. Mark it as done?`
    case 'cleanup-goals': {
      const n = action.goalIds.length
      const noun = `${n} ${n === 1 ? 'goal' : 'goals'}`
      if (action.mode === 'delete') return `Delete ${n} empty ${n === 1 ? 'goal' : 'goals'}?`
      const target = action.targetGoalTitle ? `“${action.targetGoalTitle}”` : action.targetGoalId ?? 'the target goal'
      return action.mode === 'merge-and-delete' ? `Merge and delete ${noun} into ${target}?` : `Merge ${noun} into ${target}?`
    }
  }
}

/** A handoff card's question (prototype `handoff` event: "Hand the fix to Delivery?"). */
export function handoffQuestion(action: Extract<ManagerActionRequest, { type: 'handoff' }>): string {
  return `Hand the fix to ${action.workspaceName ?? 'another workspace'}?`
}

type GoalProposal = Extract<ManagerActionRequest, { type: 'goal-proposal' }>
/** A goal proposal's pick; `keep` is its reject ("Keep it", "Not now"). */
export type GoalProposalPick = NonNullable<ManagerActionDecisionInput['proposalChoice']> | 'keep'

const short = (title: string) => (title.length > 34 ? `${title.slice(0, 33).trimEnd()}…` : title)

/** The reply line's question (prototype `wcProposal`). */
export function goalProposalQuestion(action: GoalProposal): string {
  const goal = action.goalTitle ?? 'that goal'
  if (action.failure) return action.proposalKind === 'add-to-goal' ? `Add this failure to “${goal}”?` : 'Investigate this failure in a new goal?'
  switch (action.proposalKind) {
    case 'add-to-goal': return `Add this to “${goal}”?`
    case 'new-goal': return `Start a goal: “${action.title}”?`
    // Only on cards from before Quick tasks was removed.
    case 'quick-task': return `Start “${action.title}” in a small goal of its own?`
    case 'complete-goal': return `Mark “${goal}” as done?`
    case 'close-goal': return `Close “${goal}”?`
    case 'pass-to-goal': return `Pass this to “${goal}”?`
    case 'move-tasks': return `${action.title}?`
    case 'pass-to-workspace': return `Pass this to “${goal}” in ${action.workspaceName ?? 'another workspace'}?`
  }
}

/** Its label in the reply line (prototype `rk`). */
export function goalProposalLabel(action: GoalProposal): string {
  if (action.failure) return 'A failure'
  if (action.proposalKind === 'new-goal') return 'New goal'
  if (action.proposalKind === 'complete-goal') return 'Finish a goal'
  if (action.proposalKind === 'close-goal') return 'Close a goal'
  if (action.proposalKind === 'move-tasks') return 'Move work'
  return 'Where this goes'
}

/** Its answers, recommended first (prototype `wcProposal` `opts`). */
export function goalProposalOptions(action: GoalProposal): { pick: GoalProposalPick; label: string }[] {
  const goal = action.goalTitle ? short(action.goalTitle) : undefined
  const addTo = goal ? [{ pick: 'add-to-goal' as const, label: `Add to “${goal}”` }] : []
  if (action.failure) {
    return action.proposalKind === 'add-to-goal'
      ? [{ pick: 'add-to-goal', label: `Add it to “${goal ?? 'that goal'}”` }, { pick: 'new-goal', label: 'Investigate it in a new goal' }, { pick: 'keep', label: 'Ignore it' }]
      : [{ pick: 'new-goal', label: 'Investigate it in a new goal' }, { pick: 'keep', label: 'Ignore it' }]
  }
  switch (action.proposalKind) {
    case 'add-to-goal': return [...addTo, { pick: 'new-goal', label: 'Start a new goal' }]
    case 'new-goal': return [{ pick: 'new-goal', label: 'Start the goal and track it' }, ...addTo]
    case 'quick-task': return [{ pick: 'quick-task', label: 'Start it in a small goal' }, ...addTo, { pick: 'new-goal', label: 'Make it a goal' }]
    case 'complete-goal': return [{ pick: 'complete-goal', label: 'Mark it done' }, { pick: 'keep', label: 'Keep it open' }]
    case 'close-goal': return [{ pick: 'close-goal', label: 'Close it' }, { pick: 'pause-goal', label: 'Pause it instead' }, { pick: 'keep', label: 'Keep it going' }]
    case 'pass-to-goal': return [{ pick: 'pass-to-goal', label: 'Pass it on' }, { pick: 'add-to-goal', label: 'Make it a separate task' }, { pick: 'new-goal', label: 'Start a new goal' }]
    case 'move-tasks': return [{ pick: 'move-tasks', label: 'Move them' }, { pick: 'keep', label: 'Not now' }]
    case 'pass-to-workspace': return [{ pick: 'pass-to-workspace', label: `Pass it to ${action.workspaceName ?? 'that workspace'}` }, { pick: 'new-goal', label: 'Start a goal here' }, { pick: 'keep', label: 'Not now' }]
  }
}

/** The types Settings → Manager can switch off. Anything else, including a type from a newer
 *  server, always confirms. */
export const MANAGER_CONFIRM_TYPES = ['merge-pr', 'enable-automation', 'add-job', 'connector-call'] as const

/** Fails safe (mobile spec, Confirmation setting): only an explicit `false` on a known type skips
 *  the step. It removes a step in the cockpit; the card and its tap stay. */
/** A manager's own answer per type, else the global one (the setting before it was per manager). */
export function managerConfirmOf(own: ManagerConfirm | undefined, global: ManagerConfirm | undefined): ManagerConfirm {
  return { ...global, ...own }
}

export function actionConfirms(setting: ManagerConfirm | undefined, type: string): boolean {
  const known = MANAGER_CONFIRM_TYPES.find((entry) => entry === type)
  return known === undefined || setting?.[known] !== false
}

// ---- back to the manager -------------------------------------------------------------------

/** Router state a session card leaves on the task it opens. */
export interface ManagerOrigin {
  id: string
  name: string
  /** The manager's filtered Tasks table the task was opened from (`/tasks?manager=…`). */
  tasks?: string
  decision?: string
}

const origins = new Map<string, ManagerOrigin>()

/** A task's tabs are URLs of their own and router state doesn't follow them, so the first arrival
 *  is remembered for the session. */
export function resolveManagerOrigin(runId: string, state: unknown): ManagerOrigin | undefined {
  const origin = managerOriginOf(state)
  if (origin) origins.set(runId, origin)
  return origins.get(runId)
}

/** The manager this history entry was opened from, if any. */
export function managerOriginOf(state: unknown): ManagerOrigin | undefined {
  const origin = (state as { manager?: Partial<ManagerOrigin> } | null | undefined)?.manager
  if (typeof origin?.id !== 'string' || typeof origin.name !== 'string') return undefined
  const tasks = typeof origin.tasks === 'string' && origin.tasks.startsWith('/tasks?') ? origin.tasks : undefined
  return { id: origin.id, name: origin.name, ...(tasks ? { tasks } : {}), ...(typeof origin.decision === 'string' ? { decision: origin.decision } : {}) }
}

export function clearManagerOrigins(): void {
  origins.clear()
}

/** Why a manager's dot shows: an approval or a question waits on the user, or only news. */
export type ManagerAttention = 'needs-you' | 'unread'

type AttentionCounts = Pick<ManagerSummary, 'unread' | 'pendingActions' | 'pendingQuestions'>

export function managerAttention(manager: AttentionCounts): ManagerAttention | null {
  if (manager.pendingActions > 0 || manager.pendingQuestions > 0) return 'needs-you'
  return manager.unread > 0 ? 'unread' : null
}

/** The strongest reason across managers: one waiting approval outranks any amount of news. */
export function managersAttention(managers: readonly (AttentionCounts & Pick<ManagerSummary, 'inactive'>)[] | undefined): ManagerAttention | null {
  let found: ManagerAttention | null = null
  for (const manager of managers ?? []) {
    // An inactive manager's approvals still wait on the user; its questions and news do not.
    const attention = isInactive(manager) ? (manager.pendingActions > 0 ? 'needs-you' : null) : managerAttention(manager)
    if (attention === 'needs-you') return attention
    found ??= attention
  }
  return found
}

/** The cockpit's attention grammar (`lib/attention.ts`): blue waits on you, violet is unread news. */
export const MANAGER_ATTENTION_DOT: Record<ManagerAttention, string> = { 'needs-you': 'bg-info', unread: 'bg-violet' }

/** Screen-reader words for the dot, read as part of the row's name. */
export const MANAGER_ATTENTION_TEXT: Record<ManagerAttention, string> = { 'needs-you': ', needs you', unread: ', unread' }

// ---- deactivation (spec 2026-11-19-manager-deactivate) -------------------------------------

export const isInactive = (manager: Pick<ManagerSummary, 'inactive'> | undefined): boolean => manager?.inactive !== undefined

/** The dot an inactive manager shows while it holds cards: grey, never the blue that waits on you. */
export const MANAGER_INACTIVE_DOT = 'bg-muted-foreground'

/** Active managers, then the inactive ones under their divider; each half keeps its order. */
export function splitByActivity<T extends Pick<ManagerSummary, 'inactive'>>(managers: readonly T[]): { active: T[]; inactive: T[] } {
  return { active: managers.filter((manager) => !isInactive(manager)), inactive: managers.filter(isInactive) }
}

export function inactiveSinceLabel(manager: Pick<ManagerSummary, 'inactive'>, now: Date = new Date()): string {
  const since = manager.inactive ? managerMessageTime(manager.inactive.since, now) : ''
  return since ? `Inactive · since ${since}` : 'Inactive'
}

export function managerRowPreview(manager: ManagerSummary): string {
  if (isInactive(manager)) return inactiveSinceLabel(manager)
  // Counts open ask cards, and one card can hold several questions: word it per answer.
  if (manager.pendingQuestions > 0) {
    return manager.pendingQuestions === 1 ? 'Waiting for your answer' : `Waiting for ${manager.pendingQuestions} answers`
  }
  if (manager.pendingActions > 0) {
    return `${manager.pendingActions} ${manager.pendingActions === 1 ? 'approval' : 'approvals'} waiting`
  }
  return manager.preview ?? (manager.status === 'working' ? 'Working…' : 'No messages yet')
}

const ANNOUNCE_LIMIT = 200

/** What a screen reader hears when a reply settles: who, then the gist as plain text. */
export function managerReplyAnnouncement(name: string, message: Extract<ManagerMessage, { kind: 'assistant' }>): string {
  if (message.error) return `${name} failed: ${message.error}`
  if (message.resumeAt) return `${name} hit a usage limit and resumes automatically at ${new Date(message.resumeAt).toLocaleString()}.`
  const text = stripControlLines(message.text)
    .replace(REFERENCE_TOKEN, (_match, kind: string, _project: string, id: string) => (kind === 'task' ? 'a task' : `#${id}`))
    .replace(/```[\s\S]*?(```|$)/g, ' code ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*#+\s/gm, '')
    .replace(/[*_`>|~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const gist = text.length > ANNOUNCE_LIMIT ? `${text.slice(0, ANNOUNCE_LIMIT).replace(/\s\S*$/, '')}…` : text
  const ask = message.ask ? ` ${message.ask.questions.length === 1 ? 'A question' : `${message.ask.questions.length} questions`} for you.` : ''
  const stopped = message.stopped ? ' Response stopped.' : ''
  return `${name} replied${gist ? `: ${gist}` : '.'}${stopped}${ask}`
}

// ---- the screen around the chat (design 2026-11, Proposal 10) ------------------------------

type NeedsYouCounts = Pick<ManagerSummary, 'pendingActions' | 'pendingQuestions'>

/** Approvals plus open questions: what the Needs-you strip and the sidebar badge count. */
export function needsYouCount(manager: NeedsYouCounts): number {
  return manager.pendingActions + manager.pendingQuestions
}

/** "2 approvals · 1 question", or '' when nothing waits. */
export function needsYouLabel(manager: NeedsYouCounts): string {
  const parts: string[] = []
  if (manager.pendingActions > 0) parts.push(`${manager.pendingActions} ${manager.pendingActions === 1 ? 'approval' : 'approvals'}`)
  if (manager.pendingQuestions > 0) parts.push(`${manager.pendingQuestions} ${manager.pendingQuestions === 1 ? 'question' : 'questions'}`)
  return parts.join(' · ')
}

export type CheckFailureKind = 'usage' | 'auth' | 'network' | 'exit' | 'unknown'

export interface CheckFailure {
  kind: CheckFailureKind
  /** One plain sentence; the raw message stays underneath it in mono. */
  sentence: string
  /** Usage and sign-in failures are the account's: offer another one. */
  switchAccount: boolean
}

const USAGE = /usage limit|rate limit|quota|too many requests|\b429\b|session limit|limit reached|out of (?:extra )?usage/i
const AUTH = /not (?:logged|signed) in|unauthori[sz]ed|authenticat|api key|\b401\b|\b403\b|\blog ?in\b|credential|token expired|forbidden|sign in/i
const NETWORK = /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|fetch failed|offline|socket hang up|timed out|timeout|unreachable/i
const EXIT = /exit(?:ed)?(?: with)?(?: code)? (\d+)/i

/** Why a watch or job turn failed, in words the card can say. Order matters: a usage limit often
 *  arrives as an exit code too, and the account is what the user can change. */
export function checkFailureCause(error: string): CheckFailure {
  if (USAGE.test(error)) return { kind: 'usage', sentence: "The agent's account hit its usage limit, so this check did not run.", switchAccount: true }
  if (AUTH.test(error)) return { kind: 'auth', sentence: "The agent's account is not signed in, so this check could not start.", switchAccount: true }
  if (NETWORK.test(error)) return { kind: 'network', sentence: 'The agent could not reach its provider, so this check did not finish.', switchAccount: false }
  const exit = EXIT.exec(error)
  if (exit) return { kind: 'exit', sentence: `The agent's CLI exited with code ${exit[1]} before the check finished.`, switchAccount: false }
  return { kind: 'unknown', sentence: 'This check failed before it finished.', switchAccount: false }
}

/** "the watch check", "the job Nightly", "your message": what the status line says it works on. */
export function turnKindLabel(message: { turn: ManagerTurnKind; jobName?: string | undefined } | undefined): string {
  if (!message) return ''
  if (message.turn === 'watch') return 'the watch check'
  if (message.turn === 'job') return message.jobName ? `the job ${message.jobName}` : 'a job'
  return 'your message'
}

/** The reply a turn is writing right now, if the chat holds it. */
export function streamingReply(messages: readonly ManagerMessage[]): Extract<ManagerMessage, { kind: 'assistant' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind === 'assistant' && message.streaming) return message
  }
  return undefined
}

/** "in 9 min", "now", or '' for no or an unreadable instant. */
export function nextCheckLabel(nextCheckAt: string | undefined, now: Date): string {
  if (!nextCheckAt) return ''
  const at = Date.parse(nextCheckAt)
  if (Number.isNaN(at)) return ''
  const minutes = Math.ceil((at - now.getTime()) / 60_000)
  if (minutes <= 0) return 'now'
  if (minutes < 60) return `in ${minutes} min`
  if (minutes < 1440) return `in ${Math.round(minutes / 60)} h`
  return `in ${Math.round(minutes / 1440)} d`
}

const IDLE_REASON_LABEL: Record<ManagerIdleReason, string> = {
  deactivated: 'Deactivated',
  'usage-limit': 'Held by a usage limit',
  'waiting-for-you': 'Waiting for you',
  queued: 'Tasks queued behind capacity',
  monitoring: 'Monitoring an external event',
  scheduled: 'Waiting for its next scheduled check',
  'no-runnable-routine': 'No runnable routine',
  'event-driven': 'Wakes on a message or a task change',
  unknown: 'Unknown',
}

const WAKE_SOURCE_LABEL = { watch: 'check', job: 'job', 'goal-routine': 'goal routine', 'usage-limit-reset': 'limit reset' } as const

export const idleReasonLabel = (reason: ManagerIdleReason): string => IDLE_REASON_LABEL[reason]

/** "check in 9 min", "Event-driven, no set time" or "Unknown": the server's own value, never inferred here. */
export function nextWakeLabel(wake: ManagerIdleStatus['nextWake'], now: Date): string {
  if (wake.source === 'unknown') return 'Unknown'
  if (wake.source === 'event-driven') return 'Event-driven, no set time'
  const when = nextCheckLabel(wake.at, now)
  return when ? `${WAKE_SOURCE_LABEL[wake.source]} ${when}` : 'Unknown'
}

/** The followed-task counts worth a row, in the order they block: nothing at zero. */
export function followedCountRows(followed: ManagerIdleStatus['followed']): Array<{ label: string; count: number }> {
  return ([
    ['Waiting for a human', followed.waitingForHuman],
    ['Monitoring an external event', followed.monitoring],
    ['Queued or held', followed.queued],
    ['Running', followed.running],
    ['Unknown', followed.unknown],
  ] as const).flatMap(([label, count]) => (count > 0 ? [{ label, count }] : []))
}

/** "write", "read-only" or "mixed" across the projects a manager reaches. */
export function accessSummary(access: readonly ManagerAccess[]): string {
  if (access.length === 0) return ''
  const read = access.filter((entry) => entry === 'read').length
  if (read === 0) return 'write'
  return read === access.length ? 'read-only' : 'mixed'
}

/** The header's sub line: "Watching Alpha, Beta · write · every 15 min · next check in 9 min". */
export function watchingLine(input: {
  names: readonly string[]
  access: readonly ManagerAccess[]
  cronMinutes: number
  nextCheckAt?: string | undefined
  now: Date
}): string {
  const { names, cronMinutes } = input
  const watching = names.length === 0 ? 'Watching nothing yet' : names.length <= 3 ? `Watching ${names.join(', ')}` : `Watching ${names.length} projects`
  const parts = [watching, accessSummary(input.access)]
  if (cronMinutes === 0) parts.push('checks off')
  else {
    parts.push(`every ${cronLabel(cronMinutes)}`)
    const next = nextCheckLabel(input.nextCheckAt, input.now)
    if (next) parts.push(`next check ${next}`)
  }
  return parts.filter(Boolean).join(' · ')
}

/** The rail's footer: "3 managers · 7 projects watched". The summary carries lifetime spend only,
 *  so no "today" figure is claimed. */
export function managerRailSummary(managers: readonly Pick<ManagerSummary, 'connectedProjectIds'>[]): string {
  const projects = new Set(managers.flatMap((manager) => manager.connectedProjectIds)).size
  return `${managers.length} ${managers.length === 1 ? 'manager' : 'managers'} · ${projects} ${projects === 1 ? 'project' : 'projects'} watched`
}

/** "every 15 min", "every 2 hours", "daily": a job's own cadence. */
export function everyLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'daily' : `every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'hourly' : `every ${minutes / 60} hours`
  return `every ${minutes} min`
}

/** A job's cadence: its schedule's sentence when it has one (spec 2026-12-15-cron-schedules), else its interval. */
export function jobCadenceLabel(job: { everyMinutes: number; schedules?: AutomationSchedule[] | undefined; timeZone?: string | undefined }): string {
  if (!job.schedules?.length) return everyLabel(job.everyMinutes)
  const sentence = scheduleSentence({ schedules: job.schedules })
  return job.timeZone ? `${sentence} (${job.timeZone})` : sentence
}

/** Every task the loaded replies carded, newest reply first, once each (the Watching panel's
 *  "Tasks it started"). Only the chat knows: a run record carries no manager origin. */
export function cardedTasks(messages: readonly ManagerMessage[]): Array<{ projectId: string; runId: string }> {
  const seen = new Set<string>()
  const tasks: Array<{ projectId: string; runId: string }> = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    if (message.kind !== 'assistant') continue
    for (const segment of parseChatMessage(message.text, message.commands)) {
      if (segment.kind !== 'task' || seen.has(`${segment.projectId}/${segment.runId}`)) continue
      seen.add(`${segment.projectId}/${segment.runId}`)
      tasks.push({ projectId: segment.projectId, runId: segment.runId })
    }
  }
  return tasks
}

export type LastCheckResult = 'reported' | 'quiet' | 'failed'

/** A minute of slack: the check is stamped before the reply it writes. */
const CHECK_SLACK_MS = 60_000

/**
 * What the last check left behind, from the transcript alone: a watch reply at or after it
 * reported (or failed); none, in a transcript that reaches back past it, means it was quiet
 * (spec, Watching: a quiet turn leaves no message). Unknown while older pages could still hold it.
 */
export function lastCheckResult(
  messages: readonly ManagerMessage[],
  lastCheckAt: string | undefined,
  loadedAll: boolean,
): LastCheckResult | undefined {
  if (!lastCheckAt) return undefined
  const since = Date.parse(lastCheckAt) - CHECK_SLACK_MS
  if (Number.isNaN(since)) return undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    const at = Date.parse(message.at)
    if (Number.isNaN(at) || at < since) break
    if (message.kind === 'assistant' && message.turn === 'watch' && !message.streaming) return message.error ? 'failed' : 'reported'
  }
  const oldest = messages[0] ? Date.parse(messages[0].at) : Number.NaN
  return loadedAll || oldest < since ? 'quiet' : undefined
}
