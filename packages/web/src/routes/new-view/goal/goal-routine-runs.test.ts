import { describe, expect, it } from 'vitest'

import type { RoutineRun } from '../routines-source'
import { dayLabel, placeRuns, runDuration, runEntries, runLine, threadPlan, threadRuns, type ThreadRun } from './goal-routine-runs'

const at = (day: number, hhmm: string) => new Date(2026, 4, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5))).toISOString()
const run = (id: string, when: string, over: Partial<RoutineRun> = {}): RoutineRun => ({ id, at: when, state: 'done', text: 'Reviewed', dest: { label: 'Task' }, ...over })
const review = { id: 'job:review', title: 'Self-review PRs' }
const merge = { id: 'job:merge', title: 'Merge when green' }
const item = (routine: ThreadRun['routine'], r: RoutineRun): ThreadRun => ({ routine, run: r })

describe('goal routine run rows', () => {
  it('lists every routine run oldest first', () => {
    const list = threadRuns([
      { ...review, runs: [run('b', at(10, '10:05')), run('a', at(10, '09:00'))] },
      { ...merge, runs: [run('c', at(10, '09:30'))] },
    ])
    expect(list.map((entry) => entry.run.id)).toEqual(['a', 'c', 'b'])
  })

  it('places runs between thread rows by time', () => {
    const runs = [item(review, run('a', at(10, '09:00'))), item(review, run('b', at(10, '13:00')))]
    const slots = placeRuns([at(10, '12:40'), at(10, '12:41')], runs)
    expect(slots.map((slot) => slot.map((entry) => entry.run.id))).toEqual([['a'], [], ['b']])
  })

  it('folds back-to-back nothing-to-do runs into one line and keeps a lone one as a row', () => {
    const nothing = (id: string, hhmm: string) => item(review, run(id, at(10, hhmm), { state: 'nothing', text: 'Nothing to do' }))
    const entries = runEntries([nothing('a', '09:00'), nothing('b', '09:15'), nothing('c', '09:30'), item(review, run('d', at(10, '10:05'))), nothing('e', '13:15')])
    expect(entries.map((entry) => [entry.kind, entry.kind === 'run' ? 1 : entry.items.length])).toEqual([['idle', 3], ['run', 1], ['run', 1]])
  })

  it('groups the items one fire touched under one header', () => {
    const pr = (n: number) => ({ dest: { label: `PR #${n}`, reference: { kind: 'PR' as const, number: n } } })
    const entries = runEntries([
      item(review, run('a', at(10, '10:05'), pr(41))),
      item(review, { ...run('b', at(10, '10:05'), pr(42)), at: new Date(new Date(at(10, '10:05')).getTime() + 20_000).toISOString() }),
      item(merge, run('c', at(10, '10:05'), pr(41))),
      item(review, run('d', at(10, '11:20'), pr(43))),
    ])
    expect(entries.map((entry) => entry.kind)).toEqual(['fire', 'run', 'run'])
    expect(entries[0]!.kind === 'fire' && entries[0]!.items.map((entry) => entry.run.id)).toEqual(['a', 'b'])
  })

  it('says what a live run is doing and how long a finished one took', () => {
    expect(runLine(run('a', at(10, '13:20'), { state: 'running', text: 'Running' }))).toBe('Working…')
    expect(runLine(run('a', at(10, '13:20'), { state: 'running', text: 'Reviewing', said: 'Reviewing' }))).toBe('Reviewing…')
    expect(runLine(run('a', at(10, '13:20'), { state: 'queued', text: 'Queued' }))).toBe('Queued…')
    expect(runDuration(run('a', at(10, '10:05'), { finishedAt: at(10, '10:11') }))).toBe('6m')
    expect(runDuration(run('a', at(10, '10:05')))).toBeUndefined()
  })

  it('marks the days only when the thread spans more than one', () => {
    const now = new Date(2026, 4, 10, 14, 0)
    expect(dayLabel(at(10, '09:00'), now)).toBe('Today')
    expect(dayLabel(at(9, '18:33'), now)).toBe('Yesterday')
    const oneDay = threadPlan([at(10, '12:40')], [item(review, run('a', at(10, '09:00')))], now)
    expect(oneDay.map((step) => step.kind)).toEqual(['runs', 'row'])
    const twoDays = threadPlan([at(9, '18:33'), at(10, '12:40')], [item(review, run('a', at(10, '09:00')))], now)
    expect(twoDays.map((step) => (step.kind === 'divider' ? step.label : step.kind))).toEqual(['Yesterday', 'row', 'Today', 'runs', 'row'])
  })

  it('marks the days of a goal with no routine runs the same way', () => {
    expect(threadPlan([at(9, '18:33'), at(10, '12:40')], []).map((step) => step.kind)).toEqual(['divider', 'row', 'divider', 'row'])
    expect(threadPlan([at(10, '12:40')], []).map((step) => step.kind)).toEqual(['row'])
  })
})
