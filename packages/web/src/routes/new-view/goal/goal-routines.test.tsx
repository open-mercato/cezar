import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import type { Routine, RoutineRun } from '../routines-source'
import { GoalRoutines } from './goal-routines'

const state = vi.hoisted(() => ({
  routines: [] as Routine[],
  pending: [] as ManagerMessage[],
  decide: vi.fn(async () => ({})),
  setOn: vi.fn(async () => {}),
  runNow: vi.fn(async () => ({})),
}))
vi.mock('../routines-source', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../routines-source')>()),
  useWorkspaceRoutines: () => ({ routines: state.routines, loading: false, automationsOff: false, projects: [] }),
  useRoutineActions: () => ({ busy: false, setOn: state.setOn, runNow: state.runNow, remove: vi.fn(async () => {}), edit: vi.fn(async () => {}) }),
}))
vi.mock('@/api/managers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/managers')>()),
  getPendingManagerActions: async () => state.pending,
  decideManagerAction: state.decide,
}))

const workspace = { id: 'm1', name: 'Synthetic', jobs: [], pendingActions: 1 } as unknown as ManagerSummary
const run = (runState: RoutineRun['state'], text: string): RoutineRun => ({ id: `${runState}-${text}`, at: '2026-12-11T08:00:00.000Z', state: runState, text, dest: { label: 'task', to: '/w/tasks/shop/r1' } })
const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'job:j1', title: 'Dependency updates', source: { kind: 'job', managerId: 'm1', job: { id: 'j1', name: 'Dependency updates', prompt: 'p', everyMinutes: 60, enabled: true } },
  goalId: 'deps', on: true, pausedWithGoal: false, pending: false, when: 'Every hour', what: { kind: 'ask', prompt: 'p' }, report: 'every',
  whenValue: { k: 'every', minutes: 60 }, raw: 'every 60m', triggerKind: 'schedule', runs7d: 1, runs: [], canRunNow: true, ...over,
})
const renderSection = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><GoalRoutines manager={workspace} goalId="deps" /></MemoryRouter>
  </QueryClientProvider>,
)

describe('GoalRoutines (variant C)', () => {
  beforeEach(() => { state.routines = []; state.pending = []; vi.clearAllMocks() })
  afterEach(cleanup)

  it('renders nothing for a goal without routines or proposals', () => {
    state.routines = [routine({ goalId: 'other' })]
    renderSection()
    expect(document.querySelector('[data-slot="goal-panel-routines"]')).toBeNull()
  })

  it('shows schedule, last result linked to its task, state, Run now and the rest under ⋯', () => {
    state.routines = [routine({ runs: [run('done', 'Opened 2 PRs')] })]
    renderSection()
    expect(screen.getByText('Routine')).toBeTruthy()
    expect(screen.getByText('Active')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-routine-schedule"]')?.textContent).toBe('Every hour')
    expect(screen.getByText('Opened 2 PRs')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open task →' }).getAttribute('href')).toBe('/w/tasks/shop/r1')
    expect(screen.getByRole('button', { name: /Run now/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(screen.getByRole('button', { name: 'More for “Dependency updates”' })).toBeTruthy()
  })

  it('a failed last run says so and offers Run again', () => {
    state.routines = [routine({ runs: [{ ...run('failed', 'Run failed'), why: 'Registry timed out' }] })]
    renderSection()
    expect(screen.getByText('Last run failed')).toBeTruthy()
    expect(screen.getByText('Registry timed out')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open failed run →' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Run again/ })).toBeTruthy()
  })

  it('a paused routine offers Resume and says it is not scheduled', () => {
    state.routines = [routine({ on: false })]
    renderSection()
    expect(screen.getByText('Paused')).toBeTruthy()
    expect(screen.getByText('Every hour · not scheduled')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(state.setOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }), true)
  })

  it('a job proposed for this goal waits here, and Approve and Not now answer its card', async () => {
    state.pending = [{
      id: 'card-1', seq: 3, at: '2026-12-11T08:00:00.000Z', kind: 'action', status: 'pending',
      action: { type: 'add-job', name: 'Nightly digest', prompt: 'Summarize the day', everyMinutes: 1440, goalId: 'deps' },
    } as ManagerMessage]
    renderSection()
    expect(await screen.findByText('Nightly digest')).toBeTruthy()
    expect(screen.getByText('Waiting for your approval')).toBeTruthy()
    expect(screen.getByText('Every day · after approval')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(state.decide).toHaveBeenCalledWith('m1', 'card-1', 'approve'))
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(state.decide).toHaveBeenCalledWith('m1', 'card-1', 'reject'))
  })
})
