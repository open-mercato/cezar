import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SetupPlanResponse, SetupSuggestion, SetupWorkspace } from '@open-mercato/cezar-api-client'

import { goalsOf, NewViewFirstVisit, undoNoteFor } from './first-visit'

const api = vi.hoisted(() => ({
  plan: { isPending: true, data: undefined, error: null, refetch: () => undefined } as Record<string, unknown>,
  availability: 'on' as 'on' | 'off' | 'unknown',
  createManager: vi.fn(),
  apply: vi.fn(),
  skip: vi.fn(),
  undo: vi.fn(),
}))

vi.mock('@/api/new-view-setup', () => ({
  useSetupPlan: () => api.plan,
  useSetupAvailability: () => api.availability,
  useApplySetup: () => ({ mutateAsync: api.apply, isPending: false }),
  useSkipSetup: () => ({ mutateAsync: api.skip, isPending: false }),
  useUndoSetup: () => ({ mutateAsync: api.undo, isPending: false }),
}))
vi.mock('@/api/managers', () => ({ useCreateManager: () => ({ mutateAsync: api.createManager, isPending: false }) }))
vi.mock('@/api/queries', () => ({ useWorkspaceConfig: () => ({ data: undefined }) }))
vi.mock('./new-view-shell', () => ({ useNewViewPhone: () => false, useNewViewSidebarMode: () => undefined }))

function suggestion(over: Partial<SetupSuggestion> = {}): SetupSuggestion {
  return {
    key: 'tag:frontend',
    title: 'Frontend',
    kind: 'once',
    reason: 'tag',
    why: 'Tagged frontend',
    tasks: [
      { projectId: 'shop', runId: 'r1', title: 'Fix cart', taskState: 'in_progress' },
      { projectId: 'shop', runId: 'r2', title: 'Fix footer', taskState: 'queued' },
    ],
    routines: [],
    ...over,
  }
}

function workspace(over: Partial<SetupWorkspace> = {}): SetupWorkspace {
  return { managerId: null, name: 'All projects', projects: 'all', memoryCount: 0, goalCount: 0, suggestions: [suggestion()], workspaceRoutines: [], ...over }
}

function plan(over: Partial<SetupPlanResponse> = {}): SetupPlanResponse {
  return {
    status: 'pending',
    found: { projects: [{ id: 'shop', name: 'shop', tasks: 3 }], tasks: 3, openTasks: 2, automations: 0, managers: 0, jobs: 0 },
    workspaces: [workspace()],
    created: [],
    ...over,
  }
}

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>
}

function renderVisit() {
  render(
    <MemoryRouter initialEntries={['/w/setup']}>
      <NewViewFirstVisit />
      <LocationProbe />
    </MemoryRouter>,
  )
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLButtonElement

beforeEach(() => {
  api.plan = { isPending: false, data: plan(), error: null, refetch: () => undefined }
  api.availability = 'on'
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('goalsOf', () => {
  const ws = workspace({
    suggestions: [
      suggestion(),
      suggestion({ key: 'pr:shop/2', title: 'Checkout PR', tasks: [{ projectId: 'shop', runId: 'r3', title: 'PR', taskState: 'waiting_on_you' }] }),
      suggestion({
        key: 'routine:nightly',
        title: 'Nightly',
        kind: 'ongoing',
        reason: 'routine',
        tasks: [],
        routines: [{ routineId: 'job:n', name: 'Nightly', when: 'Every day', link: { kind: 'manager-job', jobId: 'n' } }],
      }),
    ],
  })

  it('drops unticked goals and items, and goals left with nothing', () => {
    const goals = goalsOf(ws, new Set(['__new|pr:shop/2']), new Set(['shop/r2', 'job:n']), {})
    expect(goals).toEqual([{ key: 'tag:frontend', title: 'Frontend', kind: 'once', tasks: [{ projectId: 'shop', runId: 'r1' }], routines: [] }])
  })

  it('trims an edited title and falls back to the suggestion when it is blank', () => {
    expect(goalsOf(ws, new Set(), new Set(), { '__new|tag:frontend': '  Storefront  ', '__new|pr:shop/2': '   ' }).map((g) => g.title))
      .toEqual(['Storefront', 'Checkout PR', 'Nightly'])
  })
})

describe('undoNoteFor', () => {
  it('says what was removed and kept', () => {
    expect(undoNoteFor({ status: 'pending', removed: 2, kept: 1 })).toBe('Removed 2 goals; kept 1 you had worked in. The review shows again.')
    expect(undoNoteFor({ status: 'nothing', removed: 1, kept: 0 })).toBe('Removed 1 goal.')
    expect(undoNoteFor({ status: 'pending', removed: 0, kept: 0 })).toBe('The review shows again.')
  })
})

describe('NewViewFirstVisit', () => {
  it('makes the "All projects" workspace once across a failed and a retried apply', async () => {
    api.createManager.mockResolvedValue({ id: 'm-new', name: 'All projects' })
    api.apply.mockRejectedValueOnce(new Error('Apply refused')).mockResolvedValueOnce({ status: 'applied', removed: 0, kept: 0, skipped: 0 })
    renderVisit()

    fireEvent.click(slot('ob-accept'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Apply refused'))

    fireEvent.click(slot('ob-accept'))
    await waitFor(() => expect(document.querySelector('[data-slot="new-view-first-visit-done"]')).toBeTruthy())
    expect(api.createManager).toHaveBeenCalledTimes(1)
    expect(api.apply).toHaveBeenCalledTimes(2)
    expect(api.apply.mock.calls[1]?.[0]).toMatchObject({ workspaces: [{ managerId: 'm-new' }] })
  })

  it('keeps the user\'s unticks when a refetch after a failed apply lists the new workspace', async () => {
    const two = [suggestion(), suggestion({ key: 'pr:shop/2', title: 'Checkout PR', tasks: [{ projectId: 'shop', runId: 'r3', title: 'PR', taskState: 'waiting_on_you' }] })]
    api.plan = { isPending: false, data: plan({ workspaces: [workspace({ suggestions: two })] }), error: null, refetch: () => undefined }
    api.createManager.mockResolvedValue({ id: 'm-new', name: 'All projects' })
    api.apply.mockRejectedValueOnce(new Error('Apply refused')).mockResolvedValueOnce({ status: 'applied', removed: 0, kept: 0, skipped: 0 })
    const view = render(<MemoryRouter initialEntries={['/w/setup']}><NewViewFirstVisit /></MemoryRouter>)

    fireEvent.click(slot('ob-adjust-ws-new'))
    fireEvent.click(slot('ob-goal-pr:shop/2'))
    fireEvent.click(slot('ob-accept'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Apply refused'))
    // The plan refetches and now names the workspace the failed attempt made.
    api.plan = { isPending: false, data: plan({ workspaces: [workspace({ managerId: 'm-new', suggestions: two })] }), error: null, refetch: () => undefined }
    view.rerender(<MemoryRouter initialEntries={['/w/setup']}><NewViewFirstVisit /></MemoryRouter>)

    fireEvent.click(slot('ob-accept'))
    await waitFor(() => expect(api.apply).toHaveBeenCalledTimes(2))
    const goals = (api.apply.mock.calls[1]?.[0] as { workspaces: Array<{ goals: Array<{ key: string }> }> }).workspaces[0]!.goals
    expect(goals.map((g) => g.key)).toEqual(['tag:frontend'])
    expect(api.createManager).toHaveBeenCalledTimes(1)
  })

  it('shows a skip failure instead of dropping it', async () => {
    api.skip.mockRejectedValueOnce(new Error('Skip refused'))
    renderVisit()
    fireEvent.click(slot('ob-manual'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Skip refused'))
    expect(screen.getByTestId('location').textContent).toBe('/w/setup')
  })

  it('a successful skip leaves for the first run', async () => {
    api.skip.mockResolvedValueOnce({ status: 'skipped', removed: 0, kept: 0, skipped: 0 })
    renderVisit()
    fireEvent.click(slot('ob-manual'))
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/w/welcome'))
  })

  it('says managers are off instead of spinning on a query that never runs', () => {
    api.availability = 'off'
    api.plan = { isPending: true, fetchStatus: 'idle', data: undefined, error: null, refetch: () => undefined }
    renderVisit()
    expect(document.querySelector('[data-slot="new-view-first-visit-off"]')?.textContent).toContain('Managers are off')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows an undo failure on the finished screen', async () => {
    api.plan = { isPending: false, data: plan({ status: 'applied', created: [] }), error: null, refetch: () => undefined }
    api.undo.mockRejectedValueOnce(new Error('Undo refused'))
    renderVisit()
    fireEvent.click(slot('setup-undo'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Undo refused'))
  })

  it('a fresh user gets the first-run copy, not "already belongs to a goal"', () => {
    api.plan = { isPending: false, data: plan({ status: 'new', workspaces: [] }), error: null, refetch: () => undefined }
    renderVisit()
    const text = document.querySelector('[data-slot="new-view-setup-done"]')?.textContent ?? ''
    expect(text).toContain('Start your first workspace')
    expect(text).not.toContain('already belongs to a goal')
  })
})
