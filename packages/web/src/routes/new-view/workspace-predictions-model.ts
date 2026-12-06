import type { BriefChange, GoalSummary, GoalTaskEntry, ManagerMessage } from '@open-mercato/cezar-api-client'

import { goalPath } from './paths'

/**
 * Workspace home V1 (spec 2026-11-26-manager-workspace/workspace-home, DECISIONS.md): the rows under
 * the input are predicted next actions, never waiting questions, decisions, merges or proposals —
 * those live in To-dos and the goal chats.
 */
export type WorkspacePredictionIcon = 'merge' | 'fix' | 'continue' | 'review' | 'release' | 'open' | 'start'

export type WorkspacePrediction = {
  /** Stable across refetches, so a row never re-mounts while the user reads it. */
  id: string
  icon: WorkspacePredictionIcon
  /** The bold lead word(s), e.g. "Fix", "Continue", "Open". */
  label: string
  /** The object of the action, e.g. "failing CI on PR 2616". */
  title: string
  /** What a click does, e.g. "Prefills the request; you press Send". */
  detail: string
  /** Prefill puts `text` in the home input (it then goes through the normal Say routing); open navigates. */
  action: { kind: 'prefill'; text: string } | { kind: 'open'; to: string }
}

/** At most this many rows: the home stays one calm place to look. */
export const MAX_PREDICTIONS = 3

/** The contract's `QUICK_TASKS_GOAL.id`; it reads undefined in the web unit tests (contract load order). */
const QUICK_TASKS_ID = 'quick-tasks'
const PREFILL_DETAIL = 'Prefills the request; you press Send'
const OPEN_DETAIL = 'Opens the goal'

const HOUR = 60 * 60 * 1_000
const DAY = 24 * HOUR
/** A PR whose task has been quiet longer than this is not a "next" action any more. */
const PR_WINDOW = 14 * DAY
const CONTINUE_WINDOW = 7 * DAY
const FOLLOW_UP_WINDOW = 2 * DAY
const PATTERN_WINDOW = 30 * DAY
const OPEN_WINDOW = 3 * DAY
/** A request counts as a habit once the user has sent it this many times. */
const PATTERN_MIN = 2
/** What a landed task is commonly followed by; only offered when the user asked for it before. */
const FOLLOW_UP = /\b(release|snapshot|publish|deploy|changelog|backport)\b/i
const RELEASE = /\b(release|snapshot|publish)\b/i

export type PredictionGoal = Pick<GoalSummary, 'id' | 'title' | 'status' | 'updatedAt' | 'activeTaskCount' | 'checklist'>
export type PredictionTask = Pick<
  GoalTaskEntry,
  'projectId' | 'runId' | 'title' | 'taskState' | 'prNumber' | 'prStatus' | 'landed' | 'landedAt' | 'lastActivityAt' | 'finishedAt'
>
export type PredictionChange = Pick<Extract<BriefChange, { kind: 'task' }>, 'kind' | 'projectId' | 'runId' | 'title' | 'at' | 'taskState'>
export interface PredictionMessage {
  text: string
  at: string
}

export interface PredictionInput {
  workspaceId: string
  goals: readonly PredictionGoal[]
  /** Per goal id, its checklist's tasks (the goal list's `checklistTasks`). */
  tasks: Readonly<Record<string, readonly PredictionTask[]>>
  /** The brief's task changes, for landings outside any goal. */
  changes?: readonly (PredictionChange | Pick<BriefChange, 'kind'>)[]
  /** What the user sent in the workspace chat; card answers already left out. */
  userMessages?: readonly PredictionMessage[]
}

/** Ranked tiers (lower first): problems, active goals, follow-ups, habits, recent goals. */
const TIER = { ci: 0, changes: 1, continue: 2, followUp: 3, pattern: 4, open: 5 } as const

interface Candidate {
  tier: number
  /** One row per subject: a PR, a goal, a request. */
  subject: string
  at: number
  row: WorkspacePrediction
}

const time = (iso: string | undefined) => {
  const ms = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(ms) ? ms : 0
}

const busy = (task: Pick<PredictionTask, 'taskState'>) => task.taskState === 'in_progress' || task.taskState === 'queued'

/** Lowercase words, numbers kept as `#`, so "Cut a release!" and "cut a  release" are one request. */
export function requestKey(text: string): string {
  return text.toLowerCase().replace(/\d+/g, '#').replace(/[^\p{L}\p{N}#\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

/** A short stable hash, so a row id stays small whatever the request's length. */
function hash(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i += 1) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0
  return h.toString(36)
}

const sentence = (text: string) => {
  const t = text.trim().replace(/[.!]+$/, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** A sentence worth offering again: a few words on one line, not a card answer or a one-word reply. */
function reusable(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 160 || /\n/.test(t)) return false
  const words = t.split(/\s+/).length
  return words >= 3 && words <= 20
}

function openItems(goal: PredictionGoal): number {
  const dismissed = goal.checklist?.dismissed ?? {}
  return (goal.checklist?.mine ?? []).filter((item) => !item.done && !dismissed[item.id]).length
}

function prCandidates(input: PredictionInput, now: number): Candidate[] {
  const all = Object.values(input.tasks).flat()
  const working = new Set(all.filter((task) => task.prNumber && busy(task)).map((task) => `${task.projectId}/${task.prNumber}`))
  const out: Candidate[] = []
  for (const task of all) {
    if (!task.prNumber || task.landed) continue
    const pr = `${task.projectId}/${task.prNumber}`
    // A task already on it is the fix underway, not a next action.
    if (working.has(pr)) continue
    const at = time(task.lastActivityAt)
    if (now - at > PR_WINDOW) continue
    if (task.prStatus === 'checks-failing') {
      out.push({
        tier: TIER.ci, subject: `pr:${pr}`, at,
        row: {
          id: `fix-ci:${pr}`, icon: 'fix', label: 'Fix', title: `failing CI on PR ${task.prNumber}`, detail: PREFILL_DETAIL,
          action: { kind: 'prefill', text: `Fix the failing CI on PR ${task.prNumber}` },
        },
      })
    } else if (task.prStatus === 'changes-requested') {
      out.push({
        tier: TIER.changes, subject: `pr:${pr}`, at,
        row: {
          id: `fix-review:${pr}`, icon: 'fix', label: 'Fix', title: `requested changes on PR ${task.prNumber}`, detail: PREFILL_DETAIL,
          action: { kind: 'prefill', text: `Fix the requested changes on PR ${task.prNumber}` },
        },
      })
    }
  }
  return out
}

function goalCandidates(input: PredictionInput, now: number): Candidate[] {
  const out: Candidate[] = []
  for (const goal of input.goals) {
    // Quick tasks is the catch-all, not a place the user "continues".
    if (goal.status !== 'active' || goal.id === QUICK_TASKS_ID) continue
    const tasks = input.tasks[goal.id] ?? []
    const at = Math.max(time(goal.updatedAt), ...tasks.map((task) => time(task.lastActivityAt)))
    const left = openItems(goal)
    const to = goalPath(input.workspaceId, goal.id)
    if (left > 0 && now - at <= CONTINUE_WINDOW) {
      out.push({
        tier: TIER.continue, subject: `goal:${goal.id}`, at,
        row: {
          id: `continue:${goal.id}`, icon: 'continue', label: 'Continue', title: `the ${goal.title} work`,
          detail: `${OPEN_DETAIL}; ${left} ${left === 1 ? 'item' : 'items'} left`, action: { kind: 'open', to },
        },
      })
    } else if (now - at <= OPEN_WINDOW) {
      out.push({
        tier: TIER.open, subject: `goal:${goal.id}`, at,
        row: { id: `open:${goal.id}`, icon: 'open', label: 'Open', title: `the ${goal.title} goal`, detail: OPEN_DETAIL, action: { kind: 'open', to } },
      })
    }
  }
  return out
}

function requestCandidates(input: PredictionInput, now: number): Candidate[] {
  const messages = (input.userMessages ?? []).filter((message) => reusable(message.text) && now - time(message.at) <= PATTERN_WINDOW)
  const groups = new Map<string, { latest: PredictionMessage; count: number }>()
  for (const message of messages) {
    const key = requestKey(message.text)
    const group = groups.get(key)
    if (!group) groups.set(key, { latest: message, count: 1 })
    else {
      group.count += 1
      if (time(message.at) >= time(group.latest.at)) group.latest = message
    }
  }
  const out: Candidate[] = []

  // A follow-up needs both: something just landed, and the user asked for that follow-up before.
  const goalLandings = Object.values(input.tasks).flat().filter((task) => task.landed).map((task) => time(task.landedAt ?? task.finishedAt))
  const briefLandings = (input.changes ?? []).flatMap((change) => ('taskState' in change && change.taskState === 'landed' ? [time(change.at)] : []))
  const landedAt = Math.max(0, ...goalLandings, ...briefLandings)
  const followUp = now - landedAt <= FOLLOW_UP_WINDOW
    ? [...groups.entries()].filter(([, group]) => FOLLOW_UP.test(group.latest.text)).sort((a, b) => time(b[1].latest.at) - time(a[1].latest.at))[0]
    : undefined
  if (followUp) {
    const [key, { latest }] = followUp
    out.push({
      tier: TIER.followUp, subject: `request:${key}`, at: landedAt,
      row: {
        id: `follow-up:${hash(key)}`, icon: RELEASE.test(latest.text) ? 'release' : 'start', label: 'Next', title: sentence(latest.text),
        detail: PREFILL_DETAIL, action: { kind: 'prefill', text: sentence(latest.text) },
      },
    })
  }

  for (const [key, { latest, count }] of groups) {
    // A request naming a PR or a number was about that one thing; repeating it would point at the old one.
    if (count < PATTERN_MIN || key.includes('#')) continue
    out.push({
      // The most-sent request first; recency breaks a tie.
      tier: TIER.pattern, subject: `request:${key}`, at: count * 1e15 + time(latest.at),
      row: {
        id: `again:${hash(key)}`, icon: RELEASE.test(latest.text) ? 'release' : 'start', label: 'Again', title: sentence(latest.text),
        detail: PREFILL_DETAIL, action: { kind: 'prefill', text: sentence(latest.text) },
      },
    })
  }
  return out
}

/**
 * The home's predicted next actions, best first (DECISIONS.md): failing checks, then active goals
 * with open checklist items, then follow-ups, then frequent requests, then recently active goals.
 * Waiting questions, decisions, approvals and review cards never enter: nothing here reads them.
 */
export function predictWorkspaceActions(input: PredictionInput, now: number): WorkspacePrediction[] {
  const candidates = [...prCandidates(input, now), ...goalCandidates(input, now), ...requestCandidates(input, now)]
  candidates.sort((a, b) => a.tier - b.tier || b.at - a.at || a.row.id.localeCompare(b.row.id))
  const seen = new Set<string>()
  const out: WorkspacePrediction[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.subject)) continue
    seen.add(candidate.subject)
    out.push(candidate.row)
    if (out.length === MAX_PREDICTIONS) break
  }
  return out
}

/** Messages the user typed, not answers recorded on a card. */
export function userRequests(messages: readonly ManagerMessage[] | undefined): PredictionMessage[] {
  return (messages ?? []).flatMap((message) =>
    message.kind === 'user' && !message.reviewReceiptAnswer && !message.checklistRemoval ? [{ text: message.text, at: message.at }] : [],
  )
}
