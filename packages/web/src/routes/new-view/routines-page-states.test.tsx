import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { RoutinesPage } from './routines-page'
import type { Routine, WorkspaceRoutines } from './routines-source'

const page = vi.hoisted(() => ({
  data: null as unknown as WorkspaceRoutines,
  goals: [] as Array<{ id: string; title: string; done: boolean }>,
}))
vi.mock('./routines-source', () => ({
  useWorkspaceRoutines: () => page.data,
  useRoutineActions: () => ({ busy: false, setReport: async () => {}, runNow: async () => {} }),
}))
vi.mock('./goals-source', () => ({ useWorkspaceGoals: () => ({ goals: page.goals }) }))
vi.mock('./new-view-shell', () => ({ useNewViewPhone: () => false }))
vi.mock('./routine-detail', () => ({ RoutineSheet: () => null }))

const workspace = { id: 'm1', name: 'Personal', jobs: [], connectedProjectIds: ['notes'] } as unknown as ManagerSummary
const routine: Routine = {
  id: 'automation:notes:a1',
  title: 'Daily notes brief',
  source: { kind: 'automation', projectId: 'notes', projectName: 'notes', automationId: 'a1', automationKind: 'schedule' },
  goalId: null,
  on: true,
  pausedWithGoal: false,
  pending: false,
  when: 'Every day at 07:45',
  what: { kind: 'task', workflow: 'quick-task', project: 'notes', prompt: 'brief' },
  report: 'every',
  whenValue: { k: 'daily', at: '07:45' },
  raw: 'Every day at 07:45',
  triggerKind: 'schedule',
  runs7d: 0,
  runs: [],
  canRunNow: true,
}
const base: WorkspaceRoutines = { routines: [], loading: false, automationsOff: false, projects: [] }
const renderPage = () => render(<MemoryRouter><RoutinesPage workspace={workspace} /></MemoryRouter>)

describe('routines page states', () => {
  beforeEach(() => { page.data = base; page.goals = [] })
  afterEach(cleanup)

  it('says the routines did not load, not that there are none, and retries', () => {
    const refetch = vi.fn()
    page.data = { ...base, error: new Error('Server said no'), refetch }
    renderPage()
    expect(screen.getByText('Routines did not load')).toBeTruthy()
    expect(screen.getByText('Server said no')).toBeTruthy()
    expect(screen.queryByText(/Nothing runs on its own here yet/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it('keeps the empty state for a workspace that really has none', () => {
    renderPage()
    expect(screen.getByText(/Nothing runs on its own here yet/)).toBeTruthy()
  })

  it('opens a row from its own button, the report picker a sibling and not nested inside it', () => {
    page.data = { ...base, routines: [routine] }
    renderPage()
    const row = document.querySelector('[data-slot="routine-row"]')!
    expect(row.getAttribute('role')).toBeNull()
    const open = screen.getByRole('button', { name: 'Open “Daily notes brief”' })
    const picker = screen.getByRole('combobox', { name: 'How “Daily notes brief” reports' })
    expect(open.contains(picker)).toBe(false)
    expect(picker.closest('[role="button"]')).toBeNull()
  })

  it('clears the previous action when opening a different routine sheet', () => {
    function Search() { return <output>{useLocation().search}</output> }
    page.data = { ...base, routines: [routine] }
    render(<MemoryRouter initialEntries={['/ws/m1/routines?routine=new&goal=sample&action=script&other=keep']}>
      <RoutinesPage workspace={workspace} /><Search />
    </MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Open “Daily notes brief”' }))
    const params = new URLSearchParams(screen.getByRole('status').textContent ?? '')
    expect([...params.entries()]).toEqual([['routine', routine.id], ['other', 'keep']])
  })

  it('summarizes results by goal and links each result once alongside the run and error totals', () => {
    const at = '2026-12-01T10:00:00.000Z'
    const merge = { kind: 'pr-merged', url: 'https://github.com/acme/notes/pull/42', at } as const
    const alert = { kind: 'alert-handled', url: 'https://github.com/acme/notes/security/dependabot/7', at } as const
    const job = {
      ...routine,
      id: 'job:j1',
      title: 'Handle alerts',
      goalId: 'green',
      source: { kind: 'job', managerId: 'm1', job: { id: 'j1', name: 'Handle alerts', enabled: true, prompt: 'Check alerts', everyMinutes: 60 } },
      runs7d: 2,
      week: { done: 2, nothing: 0, cancelled: 0, failed: 0 },
      results: [merge, alert],
    } satisfies Routine
    page.goals = [{ id: 'green', title: 'Keep main green', done: true }]
    page.data = { ...base, routines: [job,
      { ...routine, goalId: 'green', results: [merge], runs7d: 4, week: { done: 1, nothing: 2, cancelled: 0, failed: 1 } },
      { ...routine, id: 'automation:notes:a2', title: 'Morning check', runs7d: 3, week: { done: 0, nothing: 3, cancelled: 0, failed: 0 } },
    ] }
    renderPage()

    expect(screen.getByText('1 PR merged · 1 alert handled this week')).toBeTruthy()
    expect(screen.getByText(/9 runs across two lines of work · 1 failed · 1 PR merged · 1 alert handled/)).toBeTruthy()
    expect(screen.getByText('3 runs this week · 3 quiet')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Merged PR #42' })).toHaveLength(1)
    expect(screen.getByRole('link', { name: 'Handled alert #7' }).getAttribute('href')).toBe(alert.url)
    expect(screen.getByRole('link', { name: 'Open the goal' }).getAttribute('href')).toBe('/ws/m1/goals/green')
    fireEvent.click(screen.getByRole('button', { name: /Keep main green/ }))
    expect(screen.queryByRole('link', { name: 'Merged PR #42' })).toBeNull()
    expect(screen.getByText('1 PR merged · 1 alert handled this week')).toBeTruthy()
  })
})
