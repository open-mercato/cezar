import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PastRoutine, Routine, RoutineRun } from '../routines-source'
import { GoalRoutineRunRows, useOpenRuns, type RunRowsContext } from './goal-routine-run-rows'
import { runEntries, type ThreadRun } from './goal-routine-runs'
import type { TaskActivityStore } from './goal-working-line'

vi.mock('@/components/reference-chip', () => ({
  ReferenceChip: ({ reference }: { reference: { number: number } }) => <a href="#pr" data-slot="test-chip">#{reference.number}</a>,
}))
vi.mock('../run-now-button', () => ({ RunNowButton: ({ idleLabel }: { idleLabel: string }) => <button type="button">{idleLabel}</button> }))

const at = (hhmm: string, seconds = 0) => new Date(2026, 4, 10, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)), seconds).toISOString()
const routine = { id: 'automation:p1:review', title: 'Self-review PRs', canRunNow: true } as Routine
/** A task run on a PR: its text is the task's title, its line the result. */
const pr = (number: number): Pick<RoutineRun, 'dest' | 'text'> => ({
  text: `Review PR #${number}: sample title`,
  dest: { label: 'Task', to: '/task/t1', openLabel: 'Open its task', task: { projectId: 'p1', runId: `t${number}` }, extra: [{ label: `#${number}`, reference: { kind: 'PR', number, url: `https://example.test/pull/${number}` } }] },
})
const item = (run: Partial<RoutineRun> & Pick<RoutineRun, 'id' | 'at'>): ThreadRun => ({ routine, run: { state: 'done', text: 'Sample', dest: { label: 'Task' }, ...run } })
const activity: TaskActivityStore = { subscribe: () => () => {}, get: () => ({ 'p1/t45': { recent: [{ text: 'Run npm test -- sample.test.ts', at: 0 }] } }) }

function Rows({ items, past }: { items: ThreadRun[]; past?: PastRoutine[] }) {
  const open = useOpenRuns()
  const context: RunRowsContext = { workspaceId: 'ws', routines: new Map([[routine.id, routine]]), ...(past ? { past: new Map(past.map((entry) => [entry.id, entry])) } : {}), actions: { runNow: vi.fn() }, activity, ...open }
  return <MemoryRouter><GoalRoutineRunRows entries={runEntries(items)} context={context} /></MemoryRouter>
}
const draw = (items: ThreadRun[]) => render(<Rows items={items} />)

afterEach(cleanup)

describe('GoalRoutineRunRows', () => {
  it('draws a finished run as one row with its time, PR chip and outcome, details one click away', () => {
    draw([item({ id: 'a', at: at('10:05'), finishedAt: at('10:11'), result: 'Reviewed: approved, merge-queue label added', ...pr(41) })])
    const row = screen.getByText('Reviewed: approved, merge-queue label added').closest('[data-slot="goal-run-row"]') as HTMLElement
    expect(within(row).getByText(new Date(at('10:05')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))).toBeTruthy()
    expect(within(row).getByText('#41')).toBeTruthy()
    expect(within(row).queryByText(/sample title/)).toBeNull()
    expect(row.getAttribute('data-live')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: /Show details/ }))
    const details = document.querySelector('[data-slot="goal-run-details"]') as HTMLElement
    expect(within(details).getByText(/for 6m/)).toBeTruthy()
    expect(within(details).getByText('Review PR #41: sample title')).toBeTruthy()
    expect(within(details).getByRole('link', { name: 'Open its task →' }).getAttribute('href')).toBe('/task/t1')
    expect(within(details).getByRole('link', { name: /Open PR/ }).getAttribute('href')).toBe('https://example.test/pull/41')
    expect(within(details).getByRole('link', { name: 'Routine settings' })).toBeTruthy()
  })

  it('keeps a removed routine’s row, saying which project it ran in, with no settings link', () => {
    const removed: PastRoutine = { id: 'automation:p0:old', title: 'Sample old routine', goalId: 'g1', projectId: 'p0', projectName: 'sample-project', runs: [] }
    render(<Rows past={[removed]} items={[{ routine: { id: removed.id, title: removed.title }, run: { id: 'a', at: at('09:00'), state: 'done', text: 'Sample', result: 'Sample result', dest: { label: 'Task' } } }]} />)
    fireEvent.click(screen.getByText('Sample result'))
    const details = document.querySelector('[data-slot="goal-run-details"]') as HTMLElement
    expect(within(details).getByText(/Ran in sample-project/)).toBeTruthy()
    expect(within(details).queryByRole('link', { name: 'Routine settings' })).toBeNull()
  })

  it('pulses a live run in place, says what its task is doing, and offers Run routine again after a failure', () => {
    const { rerender } = draw([item({ id: 'a', at: at('13:20'), state: 'running', ...pr(45) })])
    const live = screen.getByText('Working…').closest('[data-slot="goal-run-row"]') as HTMLElement
    expect(live.getAttribute('data-live')).toBe('true')
    fireEvent.click(within(live).getByRole('button', { name: /Show details/ }))
    expect(screen.getByText(/still working/)).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-run-activity"]')!.textContent).toBe('Run npm test -- sample.test.ts')
    rerender(<Rows items={[item({ id: 'a', at: at('13:20'), state: 'failed', result: 'Sample failure: CI timed out', ...pr(45) })]} />)
    expect(screen.queryByText('Working…')).toBeNull()
    expect(document.querySelectorAll('[data-slot="goal-run-row"]')).toHaveLength(1)
    // The details stayed open through the update.
    expect(screen.getByRole('button', { name: 'Run routine again' })).toBeTruthy()
  })

  it('shows a parked run as with its manager, not working, with its task one click away (#3090)', () => {
    draw([item({ id: 'a', at: at('09:34'), state: 'waiting', waitingOn: 'manager', ...pr(46) })])
    expect(screen.queryByText('Working…')).toBeNull()
    const row = screen.getByText('With manager').closest('[data-slot="goal-run-row"]') as HTMLElement
    expect(row.getAttribute('data-live')).toBeNull()
    expect(row.querySelector('.animate-spin')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: /Show details/ }))
    const details = document.querySelector('[data-slot="goal-run-details"]') as HTMLElement
    expect(within(details).queryByText(/still working/)).toBeNull()
    expect(within(details).getByText(/started .*, with the manager/)).toBeTruthy()
    expect(within(details).getByRole('link', { name: 'Open its task →' }).getAttribute('href')).toBe('/task/t1')
  })

  it('says a parked run needs the user only when a card asks them', () => {
    draw([item({ id: 'a', at: at('09:34'), state: 'waiting', waitingOn: 'you', ...pr(46) })])
    expect(screen.queryByText('With manager')).toBeNull()
    fireEvent.click(screen.getByText('Needs you'))
    expect(screen.getByText(/started .*, needs your answer/)).toBeTruthy()
  })

  describe('a script-change pause row', () => {
    const why = 'Paused: scripts/sample-gate.sh changed since this automation was enabled. Review the new script and enable it again.'
    const paused = item({ id: 'p', at: at('08:00'), state: 'failed', text: why, why, dest: { label: 'Nothing posted' } })
    const drawWith = (on: boolean, newer: RoutineRun[] = []) => {
      const owner = { ...routine, on, runs: [...newer, paused.run] } as Routine
      function Wrap() {
        const open = useOpenRuns()
        const context: RunRowsContext = { workspaceId: 'ws', routines: new Map([[owner.id, owner]]), actions: { runNow: vi.fn() }, activity, ...open }
        return <MemoryRouter><GoalRoutineRunRows entries={runEntries([{ routine: owner, run: paused.run }])} context={context} /></MemoryRouter>
      }
      render(<Wrap />)
      return document.querySelector('[data-slot="goal-run-row"]') as HTMLElement
    }

    it('reads as resolved once the routine is on again, and stays in the log', () => {
      const row = drawWith(true)
      expect(within(row).getByText('Paused: script changed · approved, resumed')).toBeTruthy()
      expect(row.querySelector('.text-danger')).toBeNull()
      fireEvent.click(within(row).getByRole('button', { name: /Show details/ }))
      expect(screen.queryByRole('button', { name: 'Run routine again' })).toBeNull()
    })

    it('reads as resolved once a newer run followed', () => {
      const row = drawWith(false, [{ id: 'n', at: at('09:00'), state: 'running', text: 'Sample', dest: { label: 'Task' } }])
      expect(within(row).getByText('Paused: script changed · approved, resumed')).toBeTruthy()
    })

    it('stays a failure while the pause holds', () => {
      const row = drawWith(false)
      expect(within(row).getByText(why)).toBeTruthy()
      expect(row.querySelector('.text-danger')).not.toBeNull()
    })
  })

  it('keeps a run’s details open when a second run of its fire arrives', () => {
    const first = item({ id: 'a', at: at('10:05'), fire: 'schedule:1', result: 'Reviewed: approved', ...pr(41) })
    const { rerender } = draw([first])
    fireEvent.click(screen.getByText('Reviewed: approved'))
    expect(document.querySelector('[data-slot="goal-run-details"]')).not.toBeNull()
    rerender(<Rows items={[first, item({ id: 'b', at: at('10:05', 30), fire: 'schedule:1', result: 'Reviewed: 2 findings fixed', ...pr(42) })]} />)
    expect(document.querySelector('[data-slot="goal-run-fire"]')).not.toBeNull()
    expect(within(document.querySelector('[data-slot="goal-run-details"]') as HTMLElement).getByText('Review PR #41: sample title')).toBeTruthy()
  })

  it('folds nothing-to-do runs into one line and groups one fire under a header', () => {
    draw([
      item({ id: 'n1', at: at('09:00'), state: 'nothing', text: 'Nothing to do: no new ready PRs' }),
      item({ id: 'n2', at: at('09:15'), state: 'nothing', text: 'Nothing to do: no new ready PRs' }),
      item({ id: 'a', at: at('10:05'), result: 'Reviewed: approved', ...pr(41) }),
      item({ id: 'b', at: at('10:05', 20), result: 'Reviewed: 2 findings fixed', ...pr(42) }),
    ])
    const idle = document.querySelector('[data-slot="goal-run-idle"]') as HTMLElement
    expect(idle.textContent).toMatch(/2 runs · nothing to do/)
    fireEvent.click(idle)
    expect(screen.getAllByText(/Nothing to do: no new ready PRs/)).toHaveLength(2)
    const fire = document.querySelector('[data-slot="goal-run-fire"]') as HTMLElement
    expect(within(fire).getByText('Self-review PRs · 2 PRs')).toBeTruthy()
    expect(within(fire).getAllByText(/#4[12]/)).toHaveLength(2)
  })

  it('draws the merge icon only for a merged outcome, never for "Not merged"', () => {
    draw([
      item({ id: 'm', at: at('11:20'), result: 'PR merged', ...pr(41) }),
      item({ id: 'n', at: at('12:20'), result: 'Not merged: sample check failing', ...pr(42) }),
    ])
    const icon = (text: string) => screen.getByText(text).closest('[data-slot="goal-run-row"]')!.querySelector('svg.lucide-git-merge')
    expect(icon('PR merged')).not.toBeNull()
    expect(icon('Not merged: sample check failing')).toBeNull()
  })
})
