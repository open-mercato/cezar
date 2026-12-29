/**
 * What the goal panel's Routines section says about one routine (design goal-routine-design.html,
 * variant C): its state, the one action that state needs, its schedule and its last run.
 */
import type { ManagerActionRequest, ManagerMessage } from '@open-mercato/cezar-api-client'

import { needsYou, openFailure } from '../routines-model'
import type { Routine, RoutineRun } from '../routines-source'

export type GoalRoutineState = 'pending' | 'running' | 'queued' | 'with-manager' | 'needs-you' | 'paused' | 'inactive' | 'failed' | 'active'
export type GoalRoutinePrimary = 'approve' | 'resume' | 'run-again' | 'run-now' | null

export const STATE_WORDS: Record<GoalRoutineState, string> = {
  pending: 'Waiting for your approval',
  running: 'Running now',
  queued: 'Queued',
  'with-manager': 'With manager',
  'needs-you': 'Needs you',
  paused: 'Paused',
  inactive: 'Workspace inactive',
  failed: 'Last run failed',
  active: 'Active',
}

const finished = (run: RoutineRun) => run.state !== 'running' && run.state !== 'queued'

export function lastFinishedRun(routine: Pick<Routine, 'runs'>): RoutineRun | undefined {
  return routine.runs.find(finished)
}

export function liveRun(routine: Pick<Routine, 'runs'>): RoutineRun | undefined {
  return routine.runs.find((run) => !finished(run))
}

type StateInput = Pick<Routine, 'pending' | 'on' | 'runs'> & { source?: Routine['source'] }

/** A job whose own switch is on but whose workspace is inactive: off, and Resume would not change that. */
export function blockedByInactive(routine: { source?: Routine['source'] }, inactive: boolean): boolean {
  return inactive && routine.source?.kind === 'job' && routine.source.job.enabled
}

export function goalRoutineState(routine: StateInput, inactive = false): GoalRoutineState {
  if (routine.pending) return 'pending'
  if (blockedByInactive(routine, inactive)) return 'inactive'
  if (!routine.on) return 'paused'
  const live = liveRun(routine)
  if (live) return live.state === 'queued' ? 'queued' : 'running'
  // An approved script-change pause is answered, as in the routine sheet (#3087).
  if (openFailure(routine)) return 'failed'
  const last = lastFinishedRun(routine)
  // A parked task is its manager's until a card asks the user (#3090).
  if (last?.state === 'waiting') return needsYou(last) ? 'needs-you' : 'with-manager'
  return 'active'
}

/** The one visible button; Pause, Edit schedule, Remove and Open in Routines stay in the ⋯ menu. */
export function goalRoutinePrimary(routine: Pick<Routine, 'pending' | 'on' | 'runs' | 'canRunNow' | 'pausedWithGoal'> & { source?: Routine['source'] }, inactive = false): GoalRoutinePrimary {
  const state = goalRoutineState(routine, inactive)
  if (state === 'pending') return 'approve'
  // The workspace's own switch turns it back on, not this routine's.
  if (state === 'inactive') return null
  // Paused with its goal: reopening the goal resumes it, not this button.
  if (state === 'paused') return routine.pausedWithGoal ? null : 'resume'
  if (state === 'running' || state === 'queued' || !routine.canRunNow) return null
  return state === 'failed' ? 'run-again' : 'run-now'
}

export function shortTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return ''
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (at.toDateString() === now.toDateString()) return time
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`
  if (at.toDateString() === yesterday.toDateString()) return `yesterday ${time}`
  // A weekday alone is only unambiguous within the last six days (and the next six).
  // Rounded: a span across a DST change is a day ± one hour.
  const days = Math.round(Math.abs(new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000)
  if (days > 6) return `${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
  return `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

/** "Every hour · next 14:00", "Every hour · not scheduled" while paused. */
export function scheduleLine(routine: Pick<Routine, 'when' | 'nextRunAt' | 'pending' | 'on'> & { source?: Routine['source'] }, now: Date = new Date(), inactive = false): string {
  if (routine.pending) return `${routine.when} · after approval`
  if (blockedByInactive(routine, inactive)) return `${routine.when} · not while the workspace is inactive`
  if (!routine.on) return `${routine.when} · not scheduled`
  if (!routine.nextRunAt) return routine.when
  if (nextRunDue(routine.nextRunAt, now)) return `${routine.when} · due now`
  return `${routine.when} · next ${shortTime(routine.nextRunAt, now)}`
}

/** A slot that already came due is starting (or its refresh is on the way), never "next" in the past.
 *  A malformed date is not due. */
export function nextRunDue(nextRunAt: string, now: Date = new Date()): boolean {
  const due = Date.parse(nextRunAt)
  return Number.isFinite(due) && due <= now.getTime()
}

/** The routine sheet's status line: "Next run: Tue 14:00", "Next run: due now", or plain "On" for a malformed date. */
export function nextRunStatus(nextRunAt: string, now: Date = new Date()): string {
  if (nextRunDue(nextRunAt, now)) return 'Next run: due now'
  const at = new Date(nextRunAt)
  if (!Number.isFinite(at.getTime())) return 'On'
  return `Next run: ${at.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`
}

/** A pending `add-job` card filed under this goal (#2761 gave the card its goal). */
export type JobProposal = Extract<ManagerMessage, { kind: 'action' }> & { action: Extract<ManagerActionRequest, { type: 'add-job' }> }

export function goalJobProposals(messages: readonly ManagerMessage[], goalId: string): JobProposal[] {
  const seen = new Set<string>()
  return messages.filter((message): message is JobProposal => {
    if (message.kind !== 'action' || message.status !== 'pending' || message.action.type !== 'add-job' || message.action.goalId !== goalId) return false
    if (seen.has(message.id)) return false
    seen.add(message.id)
    return true
  })
}

/** One word for all of a goal's routines, for its header: what needs the user first. */
export function goalRoutineStatus(routines: ReadonlyArray<StateInput>, proposals: readonly unknown[], inactive = false): GoalRoutineState | null {
  if (proposals.length || routines.some((routine) => routine.pending)) return 'pending'
  const states = routines.map((routine) => goalRoutineState(routine, inactive))
  if (states.includes('inactive')) return 'inactive'
  if (states.includes('failed')) return 'failed'
  if (states.includes('needs-you')) return 'needs-you'
  if (states.length && states.every((state) => state === 'paused')) return 'paused'
  return states.length ? 'active' : null
}
