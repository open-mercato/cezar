import type { GoalSummary, GoalTaskEntry, ManagerMessage } from '@open-mercato/cezar-api-client'

/**
 * Say something shortcuts (spec 2026-11-26-manager-workspace/workspace-home, DECISIONS.md Round 2):
 * only concrete, timely actions backed by real state — failing CI, requested changes, an evidenced
 * follow-up of a fresh landing. Never waiting items, goal rows, habits or echoes; often none at all.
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

/** At most this many rows: the composer stays one calm place to look. */
export const MAX_PREDICTIONS = 3

const PREFILL_DETAIL = 'Prefills the request; you press Send'

const HOUR = 60 * 60 * 1_000
const DAY = 24 * HOUR
/** A PR whose task has been quiet longer than this is not a "next" action any more. */
const PR_WINDOW = 14 * DAY
const FOLLOW_UP_WINDOW = 2 * DAY
/** A checklist item naming one of these is the evidenced follow-up of a landing in its goal. */
const FOLLOW_UP = /\b(release|snapshot|publish|deploy|backport)\b/i
const RELEASE = /\b(release|snapshot|publish)\b/i

export type PredictionGoal = Pick<GoalSummary, 'id' | 'title' | 'status' | 'updatedAt' | 'activeTaskCount' | 'checklist'>
export type PredictionTask = Pick<
  GoalTaskEntry,
  'projectId' | 'runId' | 'title' | 'taskState' | 'prNumber' | 'prStatus' | 'landed' | 'landedAt' | 'lastActivityAt' | 'finishedAt'
>
export interface PredictionMessage {
  text: string
  at: string
}

export interface PredictionInput {
  workspaceId: string
  goals: readonly PredictionGoal[]
  /** Per goal id, its checklist's tasks (the goal list's `checklistTasks`). */
  tasks: Readonly<Record<string, readonly PredictionTask[]>>
  /** Texts no row may echo: the composer's draft and the last request sent in the workspace chat. */
  exclude?: readonly (string | undefined)[]
}

/** Ranked tiers (lower first). */
const TIER = { ci: 0, changes: 1, followUp: 2 } as const

interface Candidate {
  tier: number
  /** One row per subject: a PR, a checklist item. */
  subject: string
  at: number
  row: WorkspacePrediction
}

const time = (iso: string | undefined) => {
  const ms = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(ms) ? ms : 0
}

const busy = (task: Pick<PredictionTask, 'taskState'>) => task.taskState === 'in_progress' || task.taskState === 'queued'

/** Lowercase words and numbers only, so "Fix the failing CI on PR 7!" and "fix the failing ci on pr 7" match. */
export function echoKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()
}

/** A row echoes a text when either holds the other; a fragment of a few words only counts when the row holds it. */
function echoes(row: WorkspacePrediction, exclude: readonly string[]): boolean {
  const texts = [row.title, `${row.label} ${row.title}`, row.action.kind === 'prefill' ? row.action.text : ''].map(echoKey).filter(Boolean)
  // Whole words only, so "PR 50" never hides the row for PR 5.
  const holds = (outer: string, inner: string) => ` ${outer} `.includes(` ${inner} `)
  return exclude.some((ex) => texts.some((text) => holds(ex, text) || (ex.split(' ').length >= 3 && holds(text, ex))))
}

const sentence = (text: string) => {
  const t = text.trim().replace(/[.!]+$/, '')
  return t.charAt(0).toUpperCase() + t.slice(1)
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

/** When a task of the goal finished (landed, or done) — 0 when none did. */
function finishedAt(task: PredictionTask): number {
  if (task.landed) return time(task.landedAt ?? task.finishedAt)
  return task.taskState === 'done' ? time(task.finishedAt) : 0
}

/**
 * A goal whose task just finished, with an open checklist item naming a release-style follow-up:
 * both halves are real state, so the row is the item itself, not a guess.
 */
function followUpCandidates(input: PredictionInput, now: number): Candidate[] {
  const out: Candidate[] = []
  for (const goal of input.goals) {
    if (goal.status !== 'active') continue
    const tasks = input.tasks[goal.id] ?? []
    // A task of the goal still working may be that follow-up already.
    if (tasks.some(busy)) continue
    const at = Math.max(0, ...tasks.map(finishedAt))
    if (!at || now - at > FOLLOW_UP_WINDOW) continue
    const checklist = goal.checklist
    const dismissed = checklist?.dismissed ?? {}
    const ticked = checklist?.ticked ?? {}
    const open = [
      // An item with a task linked has been started; it is not the next thing to ask for.
      ...(checklist?.mine ?? []).filter((item) => !item.done && !item.task),
      ...(checklist?.gaps ?? []).filter((gap) => !ticked[gap.id] && !gap.taskRef),
    ].filter((item) => !dismissed[item.id] && FOLLOW_UP.test(item.title))
    for (const item of open) {
      const text = sentence(item.title)
      out.push({
        tier: TIER.followUp, subject: `item:${goal.id}/${item.id}`, at,
        row: {
          id: `follow-up:${goal.id}/${item.id}`, icon: RELEASE.test(item.title) ? 'release' : 'start', label: 'Next', title: text,
          detail: PREFILL_DETAIL, action: { kind: 'prefill', text },
        },
      })
    }
  }
  return out
}

/**
 * The composer's shortcuts, best first (DECISIONS.md Round 2): failing checks, requested changes,
 * then evidenced follow-ups of a fresh landing. Nothing qualifying means `[]` — no section at all.
 */
export function predictWorkspaceActions(input: PredictionInput, now: number): WorkspacePrediction[] {
  const exclude = (input.exclude ?? []).flatMap((text) => (text ? [echoKey(text)] : [])).filter(Boolean)
  const candidates = [...prCandidates(input, now), ...followUpCandidates(input, now)]
  candidates.sort((a, b) => a.tier - b.tier || b.at - a.at || a.row.id.localeCompare(b.row.id))
  const seen = new Set<string>()
  const out: WorkspacePrediction[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.subject) || echoes(candidate.row, exclude)) continue
    seen.add(candidate.subject)
    out.push(candidate.row)
    if (out.length === MAX_PREDICTIONS) break
  }
  return out
}

/** The newest request the user typed in the workspace chat (card answers left out), if any. */
export function lastUserRequest(messages: readonly ManagerMessage[] | undefined): string | undefined {
  let last: Extract<ManagerMessage, { kind: 'user' }> | undefined
  for (const message of messages ?? []) {
    if (message.kind !== 'user' || message.reviewReceiptAnswer || message.checklistRemoval) continue
    if (!last || message.at >= last.at) last = message
  }
  return last?.text
}
