import { describe, expect, it } from 'vitest'

import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import type { Routine, RoutineRun } from '../routines-source'
import { goalJobProposals, goalRoutinePrimary, goalRoutineState, goalRoutineStatus, nextRunDue, nextRunStatus, scheduleLine, shortTime } from './goal-routine-model'

const run = (state: RoutineRun['state'], at = '2026-12-11T08:00:00.000Z'): RoutineRun => ({ id: `${state}-${at}`, at, state, text: state, dest: { label: 'task', to: '/w/tasks/shop/r1' } })
const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'job:j1', title: 'Dependency updates', source: { kind: 'job', managerId: 'm1', job: { id: 'j1', name: 'Dependency updates', prompt: 'p', everyMinutes: 60, enabled: true } },
  goalId: 'deps', on: true, pausedWithGoal: false, pending: false, when: 'Every hour', what: { kind: 'ask', prompt: 'p' }, report: 'every',
  whenValue: { k: 'every', minutes: 60 }, raw: 'every 60m', triggerKind: 'schedule', runs7d: 0, runs: [], canRunNow: true, ...over,
})

describe('goal routine state and its one action', () => {
  it.each([
    ['waiting for approval', routine({ pending: true, on: false }), 'pending', 'approve'],
    ['active, never run', routine(), 'active', 'run-now'],
    ['active with history', routine({ runs: [run('done')] }), 'active', 'run-now'],
    ['running', routine({ runs: [run('running'), run('done')] }), 'running', null],
    ['queued', routine({ runs: [run('queued'), run('done')] }), 'queued', null],
    ['paused', routine({ on: false, runs: [run('done')] }), 'paused', 'resume'],
    ['paused with its goal', routine({ on: false, pausedWithGoal: true }), 'paused', null],
    ['last run failed', routine({ runs: [run('failed'), run('done')] }), 'failed', 'run-again'],
    ['its task waits with its manager', routine({ runs: [{ ...run('waiting'), waitingOn: 'manager' }, run('done')] }), 'with-manager', 'run-now'],
    ['its task waits on the user', routine({ runs: [{ ...run('waiting'), waitingOn: 'you' }, run('done')] }), 'needs-you', 'run-now'],
    ['approved script-change pause', routine({ runs: [{ ...run('failed'), why: 'Paused: scripts/gate.sh changed since this automation was enabled. Review the new script and enable it again.' }] }), 'active', 'run-now'],
  ] as const)('%s', (_name, input, state, primary) => {
    expect(goalRoutineState(input)).toBe(state)
    expect(goalRoutinePrimary(input)).toBe(primary)
  })

  it('an enabled job in an inactive workspace reads inactive, offers nothing and says why it does not run', () => {
    const off = routine({ on: false, runs: [run('done')] })
    expect(goalRoutineState(off, true)).toBe('inactive')
    expect(goalRoutinePrimary(off, true)).toBeNull()
    expect(scheduleLine(off, new Date('2026-12-11T10:00:00'), true)).toBe('Every hour · not while the workspace is inactive')
    expect(goalRoutineStatus([off], [], true)).toBe('inactive')
    // A job the user paused stays paused, inactive or not.
    const paused = routine({ on: false, source: { kind: 'job', managerId: 'm1', job: { id: 'j1', name: 'Dependency updates', prompt: 'p', everyMinutes: 60, enabled: false } } })
    expect(goalRoutineState(paused, true)).toBe('paused')
  })

  it('a routine that cannot run now shows no run button', () => {
    expect(goalRoutinePrimary(routine({ canRunNow: false, runs: [run('failed')] }))).toBeNull()
  })

  it('says when it runs next, or why it does not', () => {
    const now = new Date('2026-12-11T10:00:00')
    const next = new Date('2026-12-11T14:00:00')
    expect(scheduleLine(routine({ nextRunAt: next.toISOString() }), now)).toBe(`Every hour · next ${next.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
    expect(scheduleLine(routine({ on: false }), now)).toBe('Every hour · not scheduled')
    expect(scheduleLine(routine({ pending: true }), now)).toBe('Every hour · after approval')
  })

  it('never shows a slot that already came due as "next"', () => {
    const now = new Date('2026-12-11T12:30:00')
    expect(scheduleLine(routine({ nextRunAt: new Date('2026-12-11T12:00:00').toISOString() }), now)).toBe('Every hour · due now')
    expect(scheduleLine(routine({ nextRunAt: now.toISOString() }), now)).toBe('Every hour · due now')
  })

  it('the sheet’s status line shares the due rule, and a malformed date is not due', () => {
    const now = new Date('2026-12-11T12:30:00')
    const next = new Date('2026-12-11T14:00:00')
    expect(nextRunDue('not-a-date', now)).toBe(false)
    expect(nextRunStatus('not-a-date', now)).toBe('On')
    expect(nextRunStatus(new Date('2026-12-11T12:00:00').toISOString(), now)).toBe('Next run: due now')
    expect(nextRunStatus(next.toISOString(), now)).toBe(`Next run: ${next.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`)
  })
})

describe('shortTime', () => {
  const now = new Date(2026, 11, 11, 10, 0)
  const at = (days: number) => new Date(2026, 11, 11 + days, 14, 30)
  const time = (date: Date) => date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  it('names today, tomorrow and yesterday by time', () => {
    expect(shortTime(at(0).toISOString(), now)).toBe(time(at(0)))
    expect(shortTime(at(1).toISOString(), now)).toBe(`tomorrow ${time(at(1))}`)
    expect(shortTime(at(-1).toISOString(), now)).toBe(`yesterday ${time(at(-1))}`)
  })

  it('uses a weekday within six days and a date past them', () => {
    expect(shortTime(at(-6).toISOString(), now)).toBe(`${at(-6).toLocaleDateString([], { weekday: 'short' })} ${time(at(-6))}`)
    expect(shortTime(at(-7).toISOString(), now)).toBe(`${at(-7).toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time(at(-7))}`)
    expect(shortTime(at(9).toISOString(), now)).toBe(`${at(9).toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time(at(9))}`)
  })

  it('keeps a weekday six days back across a DST change', () => {
    // Europe's 2026 autumn change is 25 Oct; in any zone without DST the span is plain.
    const after = new Date(2026, 9, 28, 10, 0)
    const sixBack = new Date(2026, 9, 22, 14, 30)
    expect(shortTime(sixBack.toISOString(), after)).toBe(`${sixBack.toLocaleDateString([], { weekday: 'short' })} ${time(sixBack)}`)
  })

  it('is empty for a bad timestamp', () => {
    expect(shortTime('not a date', now)).toBe('')
  })
})

describe('goalJobProposals', () => {
  const card = (id: string, goalId: string | undefined, status = 'pending'): ManagerMessage => ({
    id, seq: 1, at: '2026-12-11T08:00:00.000Z', kind: 'action', status,
    action: { type: 'add-job', name: 'Dependency updates', prompt: 'p', everyMinutes: 60, ...(goalId ? { goalId } : {}) },
  } as ManagerMessage)

  it('keeps only pending add-job cards filed under this goal, once each', () => {
    const mine = card('a1', 'deps')
    const list = [mine, mine, card('a2', 'other'), card('a3', undefined), card('a4', 'deps', 'done')]
    expect(goalJobProposals(list, 'deps').map((message) => message.id)).toEqual(['a1'])
  })
})

describe('goalRoutineStatus (the header word)', () => {
  it('puts approval first, then a failure, then all paused', () => {
    expect(goalRoutineStatus([], [{}])).toBe('pending')
    expect(goalRoutineStatus([routine({ pending: true, on: false })], [])).toBe('pending')
    expect(goalRoutineStatus([routine({ runs: [run('failed')] }), routine({ on: false })], [])).toBe('failed')
    expect(goalRoutineStatus([routine({ on: false }), routine({ on: false })], [])).toBe('paused')
    expect(goalRoutineStatus([routine({ on: false }), routine()], [])).toBe('active')
    expect(goalRoutineStatus([], [])).toBeNull()
  })
})
