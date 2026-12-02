import { describe, expect, it } from 'vitest'

import { TASK_STATES, deriveTaskState, idleClosedPeriod, isClosedAfterInactivity, taskState, taskStateMeta, taskStateText } from './task-state'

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

describe('closed after inactivity', () => {
  const at = (minutes: number) => new Date(Date.UTC(2026, 10, 1) + minutes * 60_000).toISOString()

  it('measures the idle period from the wait start, else the last move', () => {
    expect(idleClosedPeriod({ waitingSince: at(0), idleClosedAt: at(15) })).toBe('15 min')
    expect(idleClosedPeriod({ lastActivityAt: at(0), idleClosedAt: at(60) })).toBe('1 hour')
    expect(idleClosedPeriod({ waitingSince: at(0), idleClosedAt: at(7 * 24 * 60) })).toBe('7 days')
  })

  it('says nothing about the period when the record cannot tell', () => {
    expect(idleClosedPeriod({ idleClosedAt: at(15) })).toBeUndefined()
    // A legacy close's last move is the close itself.
    expect(idleClosedPeriod({ lastActivityAt: at(15), idleClosedAt: at(15) })).toBeUndefined()
    expect(idleClosedPeriod({ waitingSince: at(0) })).toBeUndefined()
  })

  it('reads quietly with the reopen hint, never as a failure', () => {
    expect(taskStateText('closed_after_inactivity', { waitingSince: at(0), idleClosedAt: at(15) })).toBe('Closed after 15 min · write to reopen it')
    expect(taskStateText('closed_after_inactivity')).toBe('Closed after inactivity · write to reopen it')
    expect(taskStateText('failed')).toBe('Failed')
    expect(taskStateMeta('closed_after_inactivity').description).not.toMatch(/fail(ed)?\b(?!ure)/i)
  })

  it('covers the idle park and the legacy failed close, but not an open question', () => {
    expect(isClosedAfterInactivity({ status: 'waiting', idleClosedAt: at(15) })).toBe(true)
    expect(isClosedAfterInactivity({ status: 'failed', idleClosedAt: at(15) })).toBe(true)
    expect(isClosedAfterInactivity({ status: 'failed', idleClosedAt: at(15), awaitingAnswerSince: at(0) })).toBe(false)
    expect(isClosedAfterInactivity({ status: 'failed' })).toBe(false)
  })
})
