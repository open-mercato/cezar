import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { resetToasts, Toaster } from '@/components/ui/toaster'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import {
  formatWorkspaceMergeSummary,
  isWorkspaceReadOnly,
  missingProjectsForGoal,
  WorkspaceMoreMenu,
} from './workspace-merge-menu'

const mocks = vi.hoisted(() => ({
  mergeWorkspace: vi.fn(),
  undoMergeWorkspace: vi.fn(),
  goals: [
    { id: 'g1', title: 'Update quickstart', status: 'active' },
    { id: 'g2', title: 'Launch v1 docs', status: 'done' },
  ],
  routines: undefined as { routines: unknown[] } | undefined,
}))

vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGoals: () => ({ data: { goals: mocks.goals } }),
  useWorkspaceRoutines: (managerId: string | undefined) => ({ data: managerId ? mocks.routines : undefined }),
}))

// Radix Select scrolls its item into view; jsdom has none.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })

vi.mock('@/api/managers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mergeWorkspace: mocks.mergeWorkspace,
  undoMergeWorkspace: mocks.undoMergeWorkspace,
}))

afterEach(async () => {
  cleanup()
  // Unmounting an open Radix dialog/select queues a setTimeout(0) FocusScope event; let it fire
  // while jsdom is live, or a slow worker tears the env down first and it throws unhandled.
  await new Promise((resolve) => setTimeout(resolve, 0))
  resetToasts()
  vi.clearAllMocks()
  mocks.routines = undefined
})

describe('workspace-merge-menu helpers', () => {
  it('computes read-only state and missing projects accurately', () => {
    expect(isWorkspaceReadOnly({ access: 'read', projects: ['a'] })).toBe(true)
    expect(isWorkspaceReadOnly({ projects: ['a'], projectAccess: { a: 'read' } })).toBe(true)
    expect(isWorkspaceReadOnly({ projects: ['a'], projectAccess: { a: 'write' } })).toBe(false)
    expect(
      missingProjectsForGoal(
        { projects: ['mobile'] },
        [{ projectId: 'api' }],
        { projects: ['shop'], connectedProjectIds: ['shop'] },
      ),
    ).toEqual(['mobile', 'api'])
    expect(
      missingProjectsForGoal(
        { projects: ['mobile'] },
        [{ projectId: 'api' }],
        { projects: 'all', connectedProjectIds: ['shop'] },
      ),
    ).toEqual([])
  })

  it('formats the workspace merge summary line clearly for active and all-done workspaces', () => {
    expect(
      formatWorkspaceMergeSummary({
        sourceName: 'Docs site',
        targetName: 'Delivery',
        totalGoals: 2,
        activeGoals: 1,
        routines: 1,
      }),
    ).toContain('Its 2 goals (1 active, 1 done), 1 routine, chat, rules, memory and projects move to Delivery')
    expect(
      formatWorkspaceMergeSummary({
        sourceName: 'Admin console',
        targetName: 'All projects',
        totalGoals: 2,
        activeGoals: 0,
        routines: 0,
      }),
    ).toContain('Its 2 goals (all done), chat, rules, memory and projects move to All projects')
    expect(
      formatWorkspaceMergeSummary({
        sourceName: 'Empty',
        targetName: 'Delivery',
        totalGoals: 0,
        activeGoals: 0,
        routines: 0,
      }),
    ).toContain('Its chat, rules, memory and projects move to Delivery')
  })
})

describe('WorkspaceMoreMenu', () => {
  it('merges a closed workspace into an active one and offers an Undo toast', async () => {
    mocks.mergeWorkspace.mockResolvedValue({
      sourceManagerId: 'dk',
      targetManagerId: 'dl',
      movedGoals: 2,
      movedActiveGoals: 1,
      movedRoutines: 1,
      addedProjects: ['docs'],
      undoToken: 'tok-merge-1',
    })
    mocks.undoMergeWorkspace.mockResolvedValue({
      manager: managerFixture({ id: 'dk', name: 'Docs site' }),
      targetManagerId: 'dl',
    })

    const docs = managerFixture({
      id: 'dk',
      name: 'Docs site',
      closed: { reason: 'No activity', closedAt: '2026-12-01T00:00:00Z' },
      jobs: [{ id: 'j1', name: 'Link check', prompt: 'check', everyMinutes: 60, enabled: true }],
    })
    const delivery = managerFixture({ id: 'dl', name: 'Delivery' })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/ws/dk']}>
          <WorkspaceMoreMenu workspace={docs} workspaces={[delivery, docs]} />
          <Toaster />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for Docs site' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('Merge into another workspace…'))

    fireEvent.click(await screen.findByLabelText('Target workspace'))
    fireEvent.click(await screen.findByRole('option', { name: 'Delivery' }))

    expect(screen.getByText(/Its 2 goals \(1 active, 1 done\), 1 routine/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }))

    await waitFor(() => expect(mocks.mergeWorkspace).toHaveBeenCalledWith('dk', 'dl'))
    const undoBtn = await screen.findByRole('button', { name: 'Undo' })
    fireEvent.click(undoBtn)
    await waitFor(() => expect(mocks.undoMergeWorkspace).toHaveBeenCalledWith('tok-merge-1'))
  })

  it('counts the automations reporting here with its jobs as routines that move', async () => {
    mocks.routines = { routines: [{ id: 'job:j1' }, { id: 'automation:docs:a1' }] }
    const docs = managerFixture({ id: 'dk', name: 'Docs site', jobs: [{ id: 'j1', name: 'Link check', prompt: 'check', everyMinutes: 60, enabled: true }] })
    const delivery = managerFixture({ id: 'dl', name: 'Delivery' })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/ws/dk']}>
          <WorkspaceMoreMenu workspace={docs} workspaces={[delivery, docs]} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for Docs site' }), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText('Merge into another workspace…'))
    fireEvent.click(await screen.findByLabelText('Target workspace'))
    fireEvent.click(await screen.findByRole('option', { name: 'Delivery' }))
    expect(screen.getByText(/2 routines/)).toBeTruthy()
  })
})
