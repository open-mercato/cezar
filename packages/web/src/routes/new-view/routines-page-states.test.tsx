import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { RoutinesPage } from './routines-page'
import type { Routine, WorkspaceRoutines } from './routines-source'

const page = vi.hoisted(() => ({ data: null as unknown as WorkspaceRoutines }))
vi.mock('./routines-source', () => ({
  useWorkspaceRoutines: () => page.data,
  useRoutineActions: () => ({ busy: false, setReport: async () => {}, runNow: async () => {} }),
}))
vi.mock('./goals-source', () => ({ useWorkspaceGoals: () => ({ goals: [] }) }))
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
  beforeEach(() => { page.data = base })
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
})
