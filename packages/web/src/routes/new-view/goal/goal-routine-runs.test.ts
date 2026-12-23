import { describe, expect, it } from 'vitest'

import type { ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { routineFromReadModel, type RoutineRun } from '../routines-source'
import { dayLabel, foldedReports, msUntilTomorrow, runReport, placeRuns, runDuration, runEntries, runLine, threadPlan, threadRuns, trailingRunIds, type ThreadRun } from './goal-routine-runs'

const at = (day: number, hhmm: string) => new Date(2026, 4, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5))).toISOString()
const run = (id: string, when: string, over: Partial<RoutineRun> = {}): RoutineRun => ({ id, at: when, state: 'done', text: 'Reviewed', dest: { label: 'Task' }, ...over })
const review = { id: 'automation:p1:review', title: 'Self-review PRs' }
const merge = { id: 'automation:p1:merge', title: 'Merge when green' }
const automation = { kind: 'automation' as const }
const item = (routine: ThreadRun['routine'], r: RoutineRun): ThreadRun => ({ routine, run: r })

describe('goal routine run rows', () => {
  it('lists every routine run oldest first', () => {
    const list = threadRuns([
      { ...review, source: automation, runs: [run('b', at(10, '10:05')), run('a', at(10, '09:00'))] },
      { ...merge, source: automation, runs: [run('c', at(10, '09:30'))] },
    ])
    expect(list.map((entry) => entry.run.id)).toEqual(['a', 'c', 'b'])
  })

  it('keeps the runs of a routine that left the goal beside the live ones', () => {
    // A past routine (deleted, or moved to another project) carries no source: its runs stay rows.
    const removed = { id: 'automation:p0:review', title: 'Self-review PRs', goalId: 'g1', projectId: 'p0', projectName: 'sample-project', runs: [run('old', at(9, '09:00'))] }
    const list = threadRuns([{ ...review, source: automation, runs: [run('new', at(10, '09:00'))] }, removed])
    expect(list.map((entry) => [entry.routine.id, entry.run.id])).toEqual([['automation:p0:review', 'old'], ['automation:p1:review', 'new']])
  })

  it('leaves out a run the thread already shows as a message: a job reply or an automation report', () => {
    const list = threadRuns([
      { id: 'job:sweep', title: 'Nightly sweep', source: { kind: 'job' }, runs: [run('job-msg', at(10, '09:00'), { state: 'running', dest: { label: 'Posted', messageId: 'job-msg' } })] },
      { ...review, source: automation, runs: [
        run('reported', at(10, '10:00'), { dest: { label: 'Task', extra: [{ label: 'Posted in chat', messageId: 'report-1' }] } }),
        run('elsewhere', at(10, '10:30'), { dest: { label: 'Task', extra: [{ label: 'Posted in chat', messageId: 'report-2' }] } }),
        // Its report landed before the read model saw it finish: the live row stays until it does.
        run('still-live', at(10, '11:00'), { state: 'running', dest: { label: 'Task', extra: [{ label: 'Posted in chat', messageId: 'report-3' }] } }),
      ] },
    ], new Set(['report-1', 'report-3']))
    expect(list.map((entry) => entry.run.id)).toEqual(['elsewhere', 'still-live'])
  })

  describe('folded reports', () => {
    const posted = (id: string, messageId: string, over: Partial<RoutineRun> = {}) => run(id, at(10, '10:00'), { dest: { label: 'Task', extra: [{ label: 'Posted in chat', messageId }] }, ...over })
    // Shaped as `reportGoalRoutineRun` posts it: the bold name line, the condensed summary, the task card.
    const report = (id: string, runId: string, summary = 'Reviewed two PRs.', over: Record<string, unknown> = {}) => ({
      id, kind: 'assistant', at: at(10, '10:01'), jobName: review.title, text: `**${review.title}**\n${summary}\n\n[[task:p1/${runId}]]`,
      automationReport: { projectId: 'p1', automationId: 'review', runId, outcome: 'success' }, ...over,
    })
    const routines = [
      { id: 'job:sweep', title: 'Nightly sweep', source: { kind: 'job' as const }, runs: [run('job-msg', at(10, '09:00'), { dest: { label: 'Posted', messageId: 'job-msg' } })] },
      { ...review, source: automation, runs: [posted('plain', 'r-plain'), posted('failed', 'r-failed', { state: 'failed' }), posted('asks', 'r-asks'), posted('live', 'r-live', { state: 'running' })] },
    ]

    it('folds a plain report into its row; a failed, asking or live one stays a message', () => {
      const messages = [
        { id: 'job-msg', kind: 'assistant', at: at(10, '09:00'), text: 'Swept' },
        report('r-plain', 't-plain'),
        report('r-failed', 't-failed', 'Failed.', { automationReport: { projectId: 'p1', automationId: 'review', runId: 't-failed', outcome: 'failure' }, important: true }),
        // A success whose last message asks the user something: the server marks it `asks`.
        report('r-asks', 't-asks', 'Two PRs need a decision. Please review them.', { automationReport: { projectId: 'p1', automationId: 'review', runId: 't-asks', outcome: 'success', asks: true } }),
        report('r-live', 't-live'),
      ]
      const folded = foldedReports(routines, messages)
      expect([...folded.texts.keys()]).toEqual(['r-plain'])
      expect(folded.runs).toEqual([])
      const shown = new Set(messages.map((message) => message.id).filter((id) => !folded.texts.has(id)))
      expect(threadRuns(routines, shown, folded.runs).map((entry) => entry.run.id)).toEqual(['plain', 'live'])
      expect(runReport(posted('plain', 'r-plain'), folded.texts)).toBe('Reviewed two PRs.')
    })

    it('folds a report whose run its routine no longer lists into a row of its own', () => {
      const folded = foldedReports(routines, [report('r-old', 't-old', 'Reviewed one PR.'), { ...report('r-gone', 't-gone'), automationReport: { projectId: 'p1', automationId: 'removed', runId: 't-gone', outcome: 'success' } }])
      expect([...folded.texts.keys()]).toEqual(['r-old'])
      const rows = threadRuns(routines, new Set(), folded.runs).filter((entry) => entry.run.id === 'r-old')
      expect(rows.map((entry) => [entry.routine.id, runLine(entry.run), entry.run.dest.task])).toEqual([[review.id, 'Reviewed one PR.', { projectId: 'p1', runId: 't-old' }]])
      expect(runReport(rows[0]!.run, folded.texts)).toBe('Reviewed one PR.')
    })

    it('strips the name line by the routine\'s own name, asterisks included', () => {
      const name = 'Check *all* PRs'
      const texts = new Map([['m', { name, text: `**${name}**\nAll green.\n\n[[task:p1/t]]` }], ['n', { name, text: '**Heading**\nAgent words.' }]])
      expect(runReport(posted('a', 'm'), texts)).toBe('All green.')
      expect(runReport(posted('b', 'n'), texts)).toBe('**Heading**\nAgent words.')
    })
  })

  it('places runs between thread rows by time', () => {
    const runs = [item(review, run('a', at(10, '09:00'))), item(review, run('b', at(10, '13:00')))]
    const slots = placeRuns([at(10, '12:40'), at(10, '12:41')], runs)
    expect(slots.map((slot) => slot.map((entry) => entry.run.id))).toEqual([['a'], [], ['b']])
  })

  it('folds nothing-to-do runs only within one routine, so a folded line has one routine', () => {
    const nothing = (routine: ThreadRun['routine'], id: string, hhmm: string) => item(routine, run(id, at(10, hhmm), { state: 'nothing', text: 'Nothing to do' }))
    const entries = runEntries([nothing(review, 'a', '09:00'), nothing(review, 'b', '09:15'), nothing(merge, 'c', '09:20'), nothing(merge, 'd', '09:30')])
    expect(entries.map((entry) => [entry.kind, entry.kind === 'run' ? entry.item.routine.id : entry.items.map((one) => one.run.id).join()])).toEqual([['idle', 'a,b'], ['idle', 'c,d']])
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
    // The fire keeps the key its first run had, so the row does not remount when the second arrives.
    expect(entries[0]!.key).toBe(runEntries([item(review, run('a', at(10, '10:05'), pr(41)))])[0]!.key)
  })

  it('groups by the recorded fire, and never a Run now with a scheduled run', () => {
    const fired = (id: string, fire: string) => item(review, run(id, at(10, '10:05'), { fire }))
    expect(runEntries([fired('a', 'schedule:1'), fired('b', 'manual:2')]).map((entry) => entry.kind)).toEqual(['run', 'run'])
    expect(runEntries([fired('a', 'schedule:1'), item(review, run('b', at(10, '11:00'), { fire: 'schedule:1' }))]).map((entry) => entry.kind)).toEqual(['fire'])
    expect(runEntries([item(review, run('a', at(10, '10:05'))), item(review, run('b', at(10, '10:05'), { manual: true }))]).map((entry) => entry.kind)).toEqual(['run', 'run'])
  })

  it('says what a live run is doing and how long a finished one took', () => {
    const task = { dest: { label: 'Task', task: { projectId: 'p1', runId: 't1' } } }
    expect(runLine(run('a', at(10, '13:20'), { state: 'running', text: 'Review PR #45: sample title', ...task }))).toBe('Working…')
    expect(runLine(run('a', at(10, '13:20'), { state: 'queued', text: 'Queued' }))).toBe('Queued…')
    expect(runLine(run('a', at(10, '09:34'), { state: 'waiting', waitingOn: 'manager', text: 'Review PR #46: sample title', result: 'Sample question', ...task }))).toBe('With manager')
    expect(runLine(run('a', at(10, '09:34'), { state: 'waiting', waitingOn: 'you', text: 'Review PR #46: sample title', ...task }))).toBe('Needs you')
    // A task run's text is its title: the line is its result, else a word for its state.
    expect(runLine(run('a', at(10, '10:05'), { text: 'Review PR #41: sample title', result: 'PR merged', ...task }))).toBe('PR merged')
    expect(runLine(run('a', at(10, '10:05'), { text: 'Review PR #41: sample title', ...task }))).toBe('Finished')
    expect(runLine(run('a', at(10, '10:05'), { state: 'failed', text: 'Review failed: sample' }))).toBe('Review failed: sample')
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

  it('names the runs after the last message, which the chat tail follows', () => {
    const steps = threadPlan([at(10, '12:40')], [item(review, run('a', at(10, '09:00'))), item(review, run('b', at(10, '13:00'))), item(merge, run('c', at(10, '13:05')))])
    expect(trailingRunIds(steps)).toEqual(['b', 'c'])
    expect(trailingRunIds(threadPlan([at(10, '12:40')], [item(review, run('a', at(10, '09:00')))]))).toEqual([])
    // Nothing-to-do polls, folded or alone, are no news at the tail.
    const nothing = (id: string, hhmm: string) => item(review, run(id, at(10, hhmm), { state: 'nothing', text: 'Nothing to do' }))
    expect(trailingRunIds(threadPlan([at(10, '12:40')], [nothing('n1', '13:00'), nothing('n2', '13:15')]))).toEqual([])
    expect(trailingRunIds(threadPlan([at(10, '12:40')], [nothing('n1', '13:00'), item(merge, run('m', at(10, '13:05')))]))).toEqual(['m'])
  })

  it('counts down to the next midnight for the day dividers', () => {
    expect(msUntilTomorrow(new Date(2026, 4, 10, 23, 59, 0))).toBe(60_000)
  })

  it('marks the days of a goal with no routine runs the same way', () => {
    expect(threadPlan([at(9, '18:33'), at(10, '12:40')], []).map((step) => step.kind)).toEqual(['divider', 'row', 'divider', 'row'])
    expect(threadPlan([at(10, '12:40')], []).map((step) => step.kind)).toEqual(['row'])
  })

  it('reads a real task run from the read model: the title stays in the details, the row says the result', () => {
    const task = { kind: 'task' as const, label: 'Task · Review PR #41: sample title', projectId: 'p1', runId: 't41',
      refs: [{ kind: 'pr' as const, label: '#41', projectId: 'p1', number: 41, url: 'https://example.test/pull/41' }] }
    const routine = routineFromReadModel({
      id: 'automation:p1:review', source: { kind: 'automation', projectId: 'p1', automationId: 'review', automationKind: 'schedule' },
      managerId: 'ws', goalId: 'g1', name: 'Self-review PRs', enabled: true, pausedWithGoal: false,
      trigger: { kind: 'interval', everyMinutes: 15, label: 'every 15 minutes' },
      target: { kind: 'run-task', projectId: 'p1', workflow: 'quick-task', prompt: 'Review ready PRs.' }, reportMode: 'silent',
      runs: [
        { id: 'run:t41', at: at(10, '10:05'), outcome: 'done', summary: 'Review PR #41: sample title', destination: task, finishedAt: at(10, '10:11'), result: 'Review posted', fire: 'schedule:1' },
        { id: 'run:t45', at: at(10, '13:20'), outcome: 'running', summary: 'Review PR #45: sample title', destination: { ...task, runId: 't45' } },
      ],
      week: { runs: 2, done: 1, nothing: 0, cancelled: 0, failed: 0, running: 1, queued: 0, waiting: 0 },
    } as ReadModelRoutine, { id: 'ws', name: 'Sample', jobs: [], connectedProjectIds: ['p1'] } as unknown as ManagerSummary, new Map())
    const [done, live] = threadRuns([routine])
    expect(done!.run.text).toBe('Review PR #41: sample title')
    expect(runLine(done!.run)).toBe('Review posted')
    expect(done!.run.fire).toBe('schedule:1')
    expect(runLine(live!.run)).toBe('Working…')
  })
})
