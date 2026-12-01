import { describe, expect, it } from 'vitest'

import { TASK_STATES, deriveTaskState, taskState, taskStateMeta } from './task-state'

describe('taskState', () => {
  it('reads a missing run (still loading) as queued rather than throwing', () => {
    expect(taskState(null)).toBe('queued')
    expect(taskState(undefined)).toBe('queued')
  })

  it('delegates every record to the contract rule, so the web and the server never disagree', () => {
    const runs = [
      { status: 'running' as const },
      { status: 'review' as const },
      { status: 'failed' as const, idleClosedAt: '2026-11-01T00:00:00Z' },
      { status: 'failed' as const, autoResumeAt: '2026-11-01T00:00:00Z' },
      { status: 'done' as const },
    ]
    for (const run of runs) expect(taskState(run)).toBe(deriveTaskState(run))
    expect(taskState({ status: 'done' }, { hasOpenQuestion: true })).toBe('waiting_on_you')
  })

  it('names every state', () => {
    for (const state of TASK_STATES) expect(taskStateMeta(state).label).toMatch(/^[A-Z]/)
  })
})
