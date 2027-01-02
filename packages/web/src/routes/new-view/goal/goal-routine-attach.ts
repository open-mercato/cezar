import { ROUTINE_GOAL_FIT_MIN, routineGoalFitScore } from '@open-mercato/cezar-api-client'

import type { Routine } from '../routines-source'

/** Attach and Combine in the goal panel (spec 2026-12-16-multi-project-automations § 3, § 6). */

const promptOf = (routine: Routine) => routine.what.prompt

/** Same work: the same script, or the same prompt when neither runs one. */
function sameWork(a: Routine, b: Routine): boolean {
  if (a.prepareRun || b.prepareRun) return Boolean(a.prepareRun) && a.prepareRun?.trim() === b.prepareRun?.trim()
  return promptOf(a).trim() !== '' && promptOf(a).trim() === promptOf(b).trim()
}

/** Routines in no goal, newest work first; a routine Combine replaced is history, not a candidate. */
export function unlinkedRoutines(routines: readonly Routine[]): Routine[] {
  return routines.filter((routine) => routine.goalId === null && !routine.replacedBy)
}

/**
 * Routines in no goal that look like this goal's work: their words fit the goal's, or they do
 * what one of its routines already does (the per-project copy of a routine filed here).
 */
export function attachSuggestions(routines: readonly Routine[], goal: { id: string; title: string; purpose?: string | undefined }, dismissed: ReadonlySet<string> = new Set()): Routine[] {
  const own = routines.filter((routine) => routine.goalId === goal.id)
  return unlinkedRoutines(routines).filter((routine) => !dismissed.has(routine.id) && (
    routineGoalFitScore(goal, routine.title, promptOf(routine)) >= ROUTINE_GOAL_FIT_MIN
    || own.some((mine) => sameWork(mine, routine))
  ))
}

/** A scheduled project routine that runs a script and starts tasks, in one project. */
function combinable(routine: Routine): boolean {
  return routine.source.kind === 'automation' && routine.source.automationKind === 'schedule'
    && routine.what.kind === 'task' && routine.what.prepareMode === 'script-agent'
    && !routine.replacedBy && !(routine.projectIds && routine.projectIds.length > 1)
}

/** The first set of this goal's routines that do the same work in different projects, or none. */
export function combineCandidates(goalRoutines: readonly Routine[]): Routine[] {
  const pool = goalRoutines.filter(combinable)
  for (const first of pool) {
    const projects = new Set<string>()
    const group: Routine[] = []
    for (const other of pool) {
      if (other.source.kind !== 'automation' || projects.has(other.source.projectId) || !sameWork(first, other)) continue
      projects.add(other.source.projectId)
      group.push(other)
    }
    if (group.length >= 2) return group.slice(0, 10)
  }
  return []
}

const DISMISS_KEY = (goalId: string) => `cez:goal-attach-dismissed:${goalId}`

export function readDismissed(goalId: string): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISS_KEY(goalId))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [])
  } catch { return new Set() }
}

export function writeDismissed(goalId: string, ids: ReadonlySet<string>): void {
  try { localStorage.setItem(DISMISS_KEY(goalId), JSON.stringify([...ids].slice(-200))) } catch { /* private mode: it comes back */ }
}
