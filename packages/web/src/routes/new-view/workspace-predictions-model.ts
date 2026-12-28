import type { GoalSummary, GoalTaskEntry, ManagerMessage } from '@open-mercato/cezar-api-client'

/**
 * Do something shortcuts (spec 2026-11-26-manager-workspace/workspace-home, DECISIONS.md Round 2):
 * only concrete, timely actions backed by real state — failing CI, requested changes. Never waiting
 * items, goal rows, habits or echoes; often none at all.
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

export type PredictionGoal = Pick<GoalSummary, 'id' | 'title' | 'status' | 'updatedAt' | 'activeTaskCount'>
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
  /** Per goal id, its tasks (the goal list's `checklistTasks`). */
  tasks: Readonly<Record<string, readonly PredictionTask[]>>
  /** Texts no row may echo: the composer's draft and the last request sent in the workspace chat. */
  exclude?: readonly (string | undefined)[]
}

/** Ranked tiers (lower first). */
const TIER = { ci: 0, changes: 1 } as const

interface Candidate {
  tier: number
  /** One row per subject: a PR. */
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

/**
 * The composer's shortcuts, best first (DECISIONS.md Round 2): failing checks, then requested
 * changes. Nothing qualifying means `[]` — no section at all.
 */
export function predictWorkspaceActions(input: PredictionInput, now: number): WorkspacePrediction[] {
  const exclude = (input.exclude ?? []).flatMap((text) => (text ? [echoKey(text)] : [])).filter(Boolean)
  const candidates = prCandidates(input, now)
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
    if (message.kind !== 'user' || message.reviewReceiptAnswer) continue
    if (!last || message.at >= last.at) last = message
  }
  return last?.text
}
