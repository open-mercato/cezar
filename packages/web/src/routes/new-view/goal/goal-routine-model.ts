/**
 * What the goal panel's Routines section says about one routine (design goal-routine-design.html,
 * variant C): its state, the one action that state needs, its schedule and its last run.
 */
import type { ManagerActionRequest, ManagerMessage } from '@open-mercato/cezar-api-client'

import type { Routine, RoutineRun } from '../routines-source'

export type GoalRoutineState = 'pending' | 'running' | 'paused' | 'failed' | 'active'
export type GoalRoutinePrimary = 'approve' | 'resume' | 'run-again' | 'run-now' | null

export const STATE_WORDS: Record<GoalRoutineState, string> = {
  pending: 'Waiting for your approval',
  running: 'Running now',
  paused: 'Paused',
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

export function goalRoutineState(routine: Pick<Routine, 'pending' | 'on' | 'runs'>): GoalRoutineState {
  if (routine.pending) return 'pending'
  if (!routine.on) return 'paused'
  if (liveRun(routine)) return 'running'
  return lastFinishedRun(routine)?.state === 'failed' ? 'failed' : 'active'
}

/** The one visible button; Pause, Edit schedule, Remove and Open in Routines stay in the ⋯ menu. */
export function goalRoutinePrimary(routine: Pick<Routine, 'pending' | 'on' | 'runs' | 'canRunNow' | 'pausedWithGoal'>): GoalRoutinePrimary {
  const state = goalRoutineState(routine)
  if (state === 'pending') return 'approve'
  // Paused with its goal: reopening the goal resumes it, not this button.
  if (state === 'paused') return routine.pausedWithGoal ? null : 'resume'
  if (state === 'running' || !routine.canRunNow) return null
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
  return `${at.toLocaleDateString([], { weekday: 'short' })} ${time}`
}

/** "Every hour · next 14:00", "Every hour · not scheduled" while paused. */
export function scheduleLine(routine: Pick<Routine, 'when' | 'nextRunAt' | 'pending' | 'on'>, now: Date = new Date()): string {
  if (routine.pending) return `${routine.when} · after approval`
  if (!routine.on) return `${routine.when} · not scheduled`
  return routine.nextRunAt ? `${routine.when} · next ${shortTime(routine.nextRunAt, now)}` : routine.when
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
export function goalRoutineStatus(routines: ReadonlyArray<Pick<Routine, 'pending' | 'on' | 'runs'>>, proposals: readonly unknown[]): GoalRoutineState | null {
  if (proposals.length || routines.some((routine) => routine.pending)) return 'pending'
  const states = routines.map(goalRoutineState)
  if (states.includes('failed')) return 'failed'
  if (states.length && states.every((state) => state === 'paused')) return 'paused'
  return states.length ? 'active' : null
}
