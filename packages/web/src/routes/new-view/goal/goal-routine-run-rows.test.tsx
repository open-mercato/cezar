import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

import type { Routine, RoutineRun } from '../routines-source'
import { GoalRoutineRunRows, type RunRowsContext } from './goal-routine-run-rows'
import { runEntries, type ThreadRun } from './goal-routine-runs'

vi.mock('@/components/reference-chip', () => ({
  ReferenceChip: ({ reference }: { reference: { number: number } }) => <a href="#pr" data-slot="test-chip">#{reference.number}</a>,
}))
vi.mock('../run-now-button', () => ({ RunNowButton: ({ idleLabel }: { idleLabel: string }) => <button type="button">{idleLabel}</button> }))

const at = (hhmm: string, seconds = 0) => new Date(2026, 4, 10, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)), seconds).toISOString()
const routine = { id: 'job:review', title: 'Self-review PRs', canRunNow: true } as Routine
const context: RunRowsContext = { workspaceId: 'ws', routines: new Map([[routine.id, routine]]), actions: { runNow: vi.fn() } }
const pr = (number: number): Pick<RoutineRun, 'dest'> => ({ dest: { label: 'Task', to: '/task/t1', openLabel: 'Open its task', extra: [{ label: `#${number}`, reference: { kind: 'PR', number, url: `https://example.test/pull/${number}` } }] } })
const item = (run: Partial<RoutineRun> & Pick<RoutineRun, 'id' | 'at'>): ThreadRun => ({ routine, run: { state: 'done', text: 'Reviewed: approved, merge-queue label added', dest: { label: 'Task' }, ...run } })

const draw = (items: ThreadRun[]) => render(<MemoryRouter><GoalRoutineRunRows entries={runEntries(items)} context={context} /></MemoryRouter>)

afterEach(cleanup)

describe('GoalRoutineRunRows', () => {
  it('draws a finished run as one row with its time, PR chip and outcome, details one click away', () => {
    draw([item({ id: 'a', at: at('10:05'), finishedAt: at('10:11'), ...pr(41) })])
    const row = screen.getByText('Reviewed: approved, merge-queue label added').closest('[data-slot="goal-run-row"]') as HTMLElement
    expect(within(row).getByText(new Date(at('10:05')).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))).toBeTruthy()
    expect(within(row).getByText('#41')).toBeTruthy()
    expect(row.getAttribute('data-live')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: /Show details/ }))
    const details = screen.getByText(/Self-review PRs/).closest('[data-slot="goal-run-details"]') as HTMLElement
    expect(within(details).getByText(/for 6m/)).toBeTruthy()
    expect(within(details).getByRole('link', { name: 'Open its task →' }).getAttribute('href')).toBe('/task/t1')
    expect(within(details).getByRole('link', { name: /Open PR/ }).getAttribute('href')).toBe('https://example.test/pull/41')
    expect(within(details).getByRole('link', { name: 'Routine settings' })).toBeTruthy()
  })

  it('pulses a live run in place and offers Run again after a failure', () => {
    const { rerender } = draw([item({ id: 'a', at: at('13:20'), state: 'running', text: 'Reviewing', said: 'Reviewing', ...pr(45) })])
    expect(screen.getByText('Reviewing…').closest('[data-slot="goal-run-row"]')!.getAttribute('data-live')).toBe('true')
    rerender(<MemoryRouter><GoalRoutineRunRows entries={runEntries([item({ id: 'a', at: at('13:20'), state: 'failed', text: 'Review failed: CI timed out', ...pr(45) })])} context={context} /></MemoryRouter>)
    expect(screen.queryByText('Reviewing…')).toBeNull()
    expect(document.querySelectorAll('[data-slot="goal-run-row"]')).toHaveLength(1)
    fireEvent.click(screen.getByText('Review failed: CI timed out'))
    expect(screen.getByRole('button', { name: 'Run again' })).toBeTruthy()
  })

  it('folds nothing-to-do runs into one line and groups one fire under a header', () => {
    draw([
      item({ id: 'n1', at: at('09:00'), state: 'nothing', text: 'Nothing to do: no new ready PRs' }),
      item({ id: 'n2', at: at('09:15'), state: 'nothing', text: 'Nothing to do: no new ready PRs' }),
      item({ id: 'a', at: at('10:05'), ...pr(41) }),
      item({ id: 'b', at: at('10:05', 20), text: 'Reviewed: 2 findings fixed', ...pr(42) }),
    ])
    const idle = document.querySelector('[data-slot="goal-run-idle"]') as HTMLElement
    expect(idle.textContent).toMatch(/2 runs · nothing to do/)
    fireEvent.click(idle)
    expect(screen.getAllByText(/Nothing to do: no new ready PRs/)).toHaveLength(2)
    const fire = document.querySelector('[data-slot="goal-run-fire"]') as HTMLElement
    expect(within(fire).getByText('Self-review PRs · 2 PRs')).toBeTruthy()
    expect(within(fire).getAllByText(/#4[12]/)).toHaveLength(2)
  })
})
