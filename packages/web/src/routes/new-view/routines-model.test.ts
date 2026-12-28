import { afterEach, describe, expect, it } from 'vitest'

import {
  answeredPause,
  answeredPauseText,
  ASK_EVERY,
  achievedLine,
  askEvery,
  attentionOf,
  distinctRuns,
  hasLiveRun,
  runNowView,
  findOverlaps,
  groupRoutines,
  readKeptApart,
  runLog,
  rowActions,
  scheduleOf,
  stateDot,
  taskEvery,
  weekLine,
  weekOf,
  whenOf,
  writeKeptApart,
} from './routines-model'
import type { Routine, RoutineRun, RoutineRunState } from './routines-source'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

function run(state: RoutineRunState, hours: number, extra: Partial<RoutineRun> = {}): RoutineRun {
  return { id: `${state}-${hours}`, at: hoursAgo(hours), state, text: state, dest: { label: 'here' }, ...extra }
}

function automation(id: string, extra: Partial<Routine> = {}): Routine {
  return {
    id: `automation:p1:${id}`,
    title: id,
    source: { kind: 'automation', projectId: 'p1', projectName: 'Shop', automationId: id, automationKind: 'schedule' },
    goalId: null,
    on: true,
    pausedWithGoal: false,
    pending: false,
    when: 'Every 6 hours',
    what: { kind: 'task', workflow: 'triage', project: 'Shop', prompt: 'look' },
    report: 'every',
    whenValue: { k: 'every', minutes: 360 },
    raw: 'every 6 hours',
    triggerKind: 'schedule' as Routine['triggerKind'],
    runs7d: 0,
    runs: [],
    canRunNow: true,
    ...extra,
  }
}

function job(id: string, prompt: string, extra: Partial<Routine> = {}): Routine {
  return automation(id, {
    id: `job:${id}`,
    source: { kind: 'job', managerId: 'm1', job: { id, name: id, prompt, everyMinutes: 60, enabled: true } },
    what: { kind: 'ask', prompt },
    canRunNow: false,
    ...extra,
  })
}

describe('routine schedules', () => {
  it('maps every manager interval to an hours schedule the server accepts', () => {
    const allowed = [1, 2, 3, 4, 6, 8, 12]
    for (const minutes of ASK_EVERY) {
      const schedule = scheduleOf({ k: 'every', minutes })
      expect(schedule.type).toBe('hours')
      expect(allowed).toContain(schedule.every)
    }
  })

  it('snaps "every day" to the longest automation interval instead of every: 24', () => {
    expect(taskEvery(1440)).toBe(720)
    expect(scheduleOf({ k: 'every', minutes: 1440 })).toEqual({ type: 'hours', every: 12 })
    expect(taskEvery(15)).toBe(60)
    expect(taskEvery(360)).toBe(360)
  })

  it('keeps a time of day', () => {
    expect(scheduleOf({ k: 'weekly', day: 3, at: '07:30' })).toEqual({ type: 'weekly', day: 3, hour: 7, minute: 30 })
    expect(scheduleOf({ k: 'weekdays', at: '18:05' })).toEqual({ type: 'weekdays', hour: 18, minute: 5 })
  })
})

describe('a week of runs', () => {
  it('counts only the last seven days, and trusts the read model for the total', () => {
    const routine = automation('a', { runs7d: 5, runs: [run('done', 1), run('failed', 2), run('done', 200)] })
    expect(weekOf(routine, NOW)).toEqual({ runs: 5, done: 1, nothing: 0, cancelled: 0, failed: 1 })
  })

  it('says what a week achieved', () => {
    const routine = automation('a', { runs: [run('done', 1), run('nothing', 2)] })
    expect(weekLine(routine, NOW)).toMatch(/^This week, 2 runs: 1 did something · 1 quiet check$/)
    expect(achievedLine(routine, NOW)).toBe('Did something 1 time')
    expect(achievedLine(automation('b'), NOW)).toBe('No runs yet')
  })
})

describe('the Runs log', () => {
  const handled = (hours: number) => run('nothing', hours, { id: `h-${hours}`, handled: true, text: 'Already handled · PR #16', dest: { label: 'PR #16', reference: { kind: 'PR', number: 16, projectId: 'p1' } } })
  const quiet = (hours: number) => run('nothing', hours, { id: `q-${hours}` })

  it('folds consecutive quiet checks into one line between runs that did something or failed', () => {
    const runs = [quiet(0.25), quiet(0.5), quiet(0.75), run('done', 1), quiet(1.25), run('failed', 2), quiet(3)]
    expect(runLog(runs, false)).toEqual([
      { kind: 'quiet', count: 3, lastAt: hoursAgo(0.25) },
      { kind: 'run', run: runs[3] },
      { kind: 'quiet', count: 1, lastAt: hoursAgo(1.25) },
      { kind: 'run', run: runs[5] },
      { kind: 'quiet', count: 1, lastAt: hoursAgo(3) },
    ])
    expect(runLog(runs, true).map((entry) => entry.kind === 'run' && entry.run.id)).toEqual(runs.map((r) => r.id))
  })

  it('treats an already-handled item as quiet and lists it once, at its newest read', () => {
    const runs = [quiet(0.25), handled(0.25), quiet(0.5), handled(0.5), run('done', 1)]
    expect(distinctRuns(runs).map((r) => r.id)).toEqual(['q-0.25', 'h-0.25', 'q-0.5', 'done-1'])
    expect(runLog(runs, false)).toEqual([{ kind: 'quiet', count: 3, lastAt: hoursAgo(0.25) }, { kind: 'run', run: runs[4] }])
  })

  it('keeps a quiet skipped round visible when its receipt can be retried', () => {
    const retryable = { ...quiet(0.25), retryReceiptId: 'sample-receipt' }
    expect(runLog([retryable, quiet(0.5)], false)).toEqual([
      { kind: 'run', run: retryable }, { kind: 'quiet', count: 1, lastAt: hoursAgo(0.5) },
    ])
  })

  it('caps the rows, never the fold lines', () => {
    const runs = Array.from({ length: 12 }, (_, index) => run('done', index + 1))
    expect(runLog([quiet(0.1), ...runs], false, 8).filter((entry) => entry.kind === 'run')).toHaveLength(8)
  })

  it('counts quiet checks as nothing to do, like the list and the strip', () => {
    const runs = [quiet(0.25), handled(0.5), run('done', 1)]
    const routine = automation('a', { runs })
    expect(weekOf(routine, NOW)).toMatchObject({ runs: 3, done: 1, nothing: 2 })
    expect(weekLine(routine, NOW)).toBe('This week, 3 runs: 1 did something · 2 quiet checks')
  })
})

describe('attention', () => {
  it('asks for a yes on a pending routine', () => {
    const routine = automation('a', { pending: true, on: false })
    expect(attentionOf(routine, [], NOW)).toMatchObject({ tone: 'ask', fix: { action: 'turn-on' } })
    expect(stateDot(routine, attentionOf(routine, [], NOW))).toBe('wait')
  })

  it('says nothing about a paused routine', () => {
    expect(attentionOf(automation('a', { on: false, runs: [run('failed', 1)] }), [], NOW)).toBeNull()
  })

  it('flags a run stuck for over six hours', () => {
    const routine = automation('a', { runs: [run('running', 7, { dest: { label: 'task', to: '/p/p1/tasks/r1' } })] })
    expect(attentionOf(routine, [], NOW)).toMatchObject({ tone: 'bad', short: 'Running for 7 hours', fix: { action: 'open-task' } })
  })

  it('leaves a run with its manager alone and asks the user only when a card waits on them, never calling it running', () => {
    const dest = { label: 'task', to: '/p/p1/tasks/r1' }
    const withManager = automation('a', { runs: [run('waiting', 7, { dest, waitingOn: 'manager' })] })
    expect(attentionOf(withManager, [], NOW)).toBeNull()
    expect(hasLiveRun(withManager)).toBe(false)
    expect(runNowView({ k: 'idle' }, hasLiveRun(withManager))).toEqual({ label: 'Run now', disabled: false })
    const asked = automation('a', { runs: [run('waiting', 7, { dest, waitingOn: 'you' })] })
    expect(attentionOf(asked, [], NOW)).toMatchObject({ tone: 'ask', short: 'Needs you', fix: { label: 'Open its task', action: 'open-task' } })
  })

  it('offers a rerun when the last finished run failed', () => {
    const routine = automation('a', { runs: [run('failed', 1, { why: 'boom' })] })
    expect(attentionOf(routine, [], NOW)).toMatchObject({ tone: 'bad', text: 'boom', fix: { action: 'run-now' } })
  })

  it.each(['queued', 'running'] as const)('drops the failure once a newer run is %s', (state) => {
    const routine = automation('a', { runs: [run(state, 0), run('failed', 1, { why: 'boom' })] })
    expect(attentionOf(routine, [], NOW)).toBeNull()
  })

  describe('a script-change pause', () => {
    const why = 'Paused: ~scripts/sample/gate.mts changed since this automation was enabled. Review the new script and enable it again.'
    const paused = run('failed', 1, { why })

    it('is over once the routine is on again (the script was approved)', () => {
      expect(attentionOf(automation('a', { on: true, runs: [paused] }), [], NOW)).toBeNull()
    })

    it('stays in the run history', () => {
      const routine = automation('a', { on: true, runs: [run('running', 0), paused] })
      expect(runLog(routine.runs, false).map((entry) => entry.kind === 'run' ? entry.run.id : null)).toContain(paused.id)
    })

    it('is answered once the routine is on or a newer run followed, not while it holds', () => {
      expect(answeredPause(automation('a', { on: true, runs: [paused] }), paused)).toBe(true)
      expect(answeredPause(automation('a', { on: false, runs: [run('done', 0), paused] }), paused)).toBe(true)
      expect(answeredPause(automation('a', { on: false, runs: [paused] }), paused)).toBe(false)
      expect(answeredPause(automation('a', { on: true, runs: [run('failed', 0, { why: 'boom' })] }), run('failed', 0, { why: 'boom' }))).toBe(false)
      expect(answeredPauseText(paused)).toBe('Paused: script changed · approved, resumed')
    })

    it('leaves any other failure flagged', () => {
      expect(attentionOf(automation('a', { runs: [run('failed', 0, { why: 'boom' }), paused] }), [], NOW)).toMatchObject({ text: 'boom' })
    })
  })

  it('warns when more than 35% of a week was cancelled', () => {
    const runs = [run('cancelled', 1), run('cancelled', 2), run('cancelled', 3), run('done', 4), run('done', 5), run('done', 6)]
    expect(attentionOf(automation('a', { runs }), [], NOW)).toMatchObject({ tone: 'warn', short: '50% cancelled' })
  })

  it('is quiet for a healthy routine', () => {
    const routine = automation('a', { runs: [run('done', 1)] })
    expect(attentionOf(routine, [], NOW)).toBeNull()
    expect(stateDot(routine, null)).toBe('done')
  })
})

describe('row actions', () => {
  it('offers Open failed run and Rerun after a failure, on a phone too', () => {
    const routine = automation('a', { runs: [run('failed', 1, { dest: { label: 'task', to: '/p/p1/tasks/r1' } })] })
    expect(rowActions(routine, false)).toEqual({ failed: true, openRun: { to: '/p/p1/tasks/r1' }, rerun: true })
    expect(rowActions(routine, true)).toEqual({ failed: true, openRun: { to: '/p/p1/tasks/r1' }, rerun: true })
  })

  it('falls back to the sheet when the failed run has nothing to open', () => {
    expect(rowActions(automation('a', { runs: [run('failed', 1)] }), false)).toMatchObject({ openRun: null })
  })

  it('offers Run again after a success on a desktop only', () => {
    const routine = automation('a', { runs: [run('done', 1)] })
    expect(rowActions(routine, false)).toEqual({ failed: false, rerun: true })
    expect(rowActions(routine, true)).toBeNull()
  })

  it('has no rerun for a routine that cannot run now or is already running', () => {
    expect(rowActions(job('j', 'hi', { runs: [run('done', 1)] }), false)).toBeNull()
    expect(rowActions(automation('a', { runs: [run('running', 0), run('failed', 1)] }), false)).toMatchObject({ failed: true, rerun: false })
  })

  it('treats an answered script-change pause as settled, not failed', () => {
    const why = 'Paused: ~scripts/sample/gate.mts changed since this automation was enabled. Review the new script and enable it again.'
    expect(rowActions(automation('a', { on: true, runs: [run('failed', 1, { why })] }), false)).toEqual({ failed: false, rerun: true })
    expect(rowActions(automation('a', { on: true, runs: [run('failed', 1, { why })] }), true)).toBeNull()
    expect(rowActions(automation('a', { on: false, runs: [run('failed', 1, { why })] }), false)).toMatchObject({ failed: true })
  })

  it('has nothing before the first finished run or while it waits for a yes', () => {
    expect(rowActions(automation('a'), false)).toBeNull()
    expect(rowActions(automation('a', { pending: true, runs: [run('failed', 1)] }), false)).toBeNull()
  })
})

describe('overlaps', () => {
  it('pairs timers that run the same workflow and keeps the busiest', () => {
    const a = automation('a', { runs7d: 2 })
    const b = automation('b', { runs7d: 9 })
    const [overlap] = findOverlaps([a, b], new Set())
    expect(overlap).toMatchObject({ ids: [a.id, b.id].sort(), into: b.id })
    expect(attentionOf(a, [overlap!], NOW)).toMatchObject({ short: 'Overlaps', overlap: true })
  })

  it('keeps script routines apart even when their workflow and prompt match', () => {
    for (const prepareMode of ['script', 'script-agent'] as const) {
      const what = { kind: 'task' as const, workflow: 'review', project: 'Samples', prompt: 'Review the samples', prepareMode }
      expect(findOverlaps([automation('a', { what }), automation('b', { what })], new Set())).toEqual([])
    }
  })

  it('needs the same prompt for quick-task, and ignores paused or pending routines', () => {
    const quick = (id: string, prompt: string, extra: Partial<Routine> = {}) => automation(id, { what: { kind: 'task', workflow: 'quick-task', project: 'Shop', prompt }, ...extra })
    expect(findOverlaps([quick('a', 'one'), quick('b', 'two')], new Set())).toEqual([])
    expect(findOverlaps([quick('a', 'Same'), quick('b', ' same ')], new Set())).toHaveLength(1)
    expect(findOverlaps([quick('a', 'x'), quick('b', 'x', { on: false })], new Set())).toEqual([])
  })

  it('pairs manager jobs on an identical prompt, unless kept apart', () => {
    const routines = [job('a', 'Check CI'), job('b', 'check ci')]
    const [overlap] = findOverlaps(routines, new Set())
    expect(overlap?.why).toBe('They ask the manager the same thing.')
    expect(findOverlaps(routines, new Set([overlap!.id]))).toEqual([])
  })
})

describe('kept-apart storage', () => {
  afterEach(() => localStorage.clear())

  it('round-trips and survives garbage', () => {
    writeKeptApart(new Set(['a+b']))
    expect([...readKeptApart()]).toEqual(['a+b'])
    localStorage.setItem('cez-new-view-routines-kept-apart', '{nope')
    expect(readKeptApart().size).toBe(0)
  })
})

describe('groups', () => {
  it('puts goals first in goal order, then the routines in no goal yet, then the workspace', () => {
    const groups = groupRoutines(
      [job('w', 'p'), automation('loose'), automation('g2', { goalId: 'g2' }), automation('g1', { goalId: 'g1' })],
      [{ id: 'g1', title: 'First', done: false }, { id: 'g2', title: 'Second', done: false }],
    )
    expect(groups.map((group) => group.key)).toEqual(['goal:g1', 'goal:g2', 'unlinked', 'workspace'])
    expect(groups[2]).toMatchObject({ title: 'Not in a goal yet', kind: 'unlinked' })
  })

  it('keeps one line per project while the workspace has no open goal', () => {
    const groups = groupRoutines([automation('loose')], [{ id: 'g1', title: 'Finished', done: true }])
    expect(groups.map((group) => group.key)).toEqual(['project:p1'])
  })

  it('treats a link to an unknown goal as unlinked', () => {
    const groups = groupRoutines([automation('a', { goalId: 'gone' })], [])
    expect(groups.map((group) => group.key)).toEqual(['project:p1'])
  })
})

describe('the read model week tallies', () => {
  it('counts the whole week, not just the newest runs loaded', () => {
    const busy = automation('a', { runs7d: 40, week: { done: 20, nothing: 5, cancelled: 15, failed: 0 }, runs: [run('done', 1)] })
    expect(weekOf(busy, NOW)).toEqual({ runs: 40, done: 20, nothing: 5, cancelled: 15, failed: 0 })
    expect(attentionOf(busy, [], NOW)?.short).toBe('38% cancelled')
  })
})

describe('askEvery', () => {
  it('snaps an automation interval to a manager-job interval', () => {
    expect(askEvery(180)).toBe(120)
    expect(askEvery(480)).toBe(360)
    expect(askEvery(240)).toBe(240)
    expect(ASK_EVERY).toContain(askEvery(700))
  })
})

describe('whenOf (the sheet’s schedule picker)', () => {
  it('reads each pickable schedule back, the inverse of scheduleOf', () => {
    for (const when of [
      { k: 'every', minutes: 180 },
      { k: 'daily', at: '07:45' },
      { k: 'weekdays', at: '09:05' },
      { k: 'weekly', day: 5, at: '18:00' },
    ] as const) expect(whenOf(scheduleOf(when))).toEqual(when)
  })

  it('fills the stored defaults and leaves a one-off to the automation editor', () => {
    expect(whenOf({ type: 'daily' })).toEqual({ k: 'daily', at: '04:00' })
    expect(whenOf({ type: 'once', date: '2099-01-01', hour: 9, minute: 0 })).toBeNull()
  })
})

describe('Run now', () => {
  it('reads each phase as one label, disabled while a run is live', () => {
    expect(runNowView({ k: 'idle' }, false)).toEqual({ label: 'Run now', disabled: false })
    expect(runNowView({ k: 'idle' }, true)).toEqual({ label: 'Running', disabled: true })
    expect(runNowView({ k: 'starting' }, false)).toMatchObject({ label: 'Running…', disabled: true })
    expect(runNowView({ k: 'started', at: 1 }, true)).toMatchObject({ label: 'Started', disabled: true })
    expect(runNowView({ k: 'busy', reason: 'Already running' }, true)).toEqual({ label: 'Running', disabled: true, note: { tone: 'muted', text: 'Already running' } })
    expect(runNowView({ k: 'failed', reason: 'boom' }, false)).toEqual({ label: 'Retry', disabled: false, note: { tone: 'bad', text: 'boom' } })
  })

  it('counts queued and running runs as live', () => {
    const run = (state: RoutineRun['state']) => ({ id: state, at: '2026-12-01T10:00:00Z', state, text: '', dest: { label: '' } })
    expect(hasLiveRun({ runs: [run('queued')] })).toBe(true)
    expect(hasLiveRun({ runs: [run('running')] })).toBe(true)
    expect(hasLiveRun({ runs: [run('done'), run('failed')] })).toBe(false)
  })
})
