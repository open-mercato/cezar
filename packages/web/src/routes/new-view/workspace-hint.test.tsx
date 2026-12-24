import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { BriefHintRun, ManagerSummary } from '@open-mercato/cezar-api-client'

const api = vi.hoisted(() => ({ updateManager: vi.fn(), createGoal: vi.fn(), deleteGoal: vi.fn(), linkTaskToGoal: vi.fn() }))
vi.mock('@/api/goals', () => ({
  createGoal: api.createGoal,
  deleteGoal: api.deleteGoal,
  linkTaskToGoal: api.linkTaskToGoal,
  goalQueryKeys: { list: (id: string) => ['goals', id], detail: (id: string, goal: string) => ['goals', id, goal] },
}))
// The real hook calls its module's own `updateManager`, which a module mock cannot reach.
vi.mock('@/api/managers', () => ({
  useUpdateManager: (id: string) => useMutation({ mutationFn: (patch: unknown) => api.updateManager(id, patch) }),
}))
vi.mock('@/api/queries', () => ({
  useProjects: () => ({ data: { projects: [{ id: 'p', name: 'Shop' }] } }),
}))
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({ workspaces: [], goals: new Map(), routines: new Map(), loading: false }),
  placeTasks: () => new Map(),
  placeOf: () => ({ workspace: { id: 'ws' } }),
}))

import { WorkspaceHint, useWorkspaceHints } from './workspace-hint'

const LEGACY = 'cez-new-view-hints-dismissed:ws'
const keys = ['p/r0', 'p/r1', 'p/r2']
const runs: BriefHintRun[] = ['Search box', 'Search ranking', 'Search results'].map((title, i) => ({
  id: `r${i}`, projectId: 'p', title, createdAt: '2026-12-01T00:00:00.000Z',
  taskState: 'done',
}))
const workspace = (hints?: ManagerSummary['hints']) => ({ id: 'ws', name: 'Shop', ...(hints ? { hints } : {}) }) as ManagerSummary

function setup(ws: ManagerSummary) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useWorkspaceHints(ws, runs), { wrapper })
}

describe('hint dismissals on the workspace record', () => {
  afterEach(() => {
    localStorage.clear()
    api.updateManager.mockReset()
  })

  it('hides a hint the record dismissed, with nothing written', () => {
    const { result } = setup(workspace({ dismissed: [keys] }))
    expect(result.current.hints).toEqual([])
    expect(api.updateManager).not.toHaveBeenCalled()
  })

  it('writes a dismissal to the record, not to this browser', async () => {
    api.updateManager.mockResolvedValue(workspace({ dismissed: [keys] }))
    const { result } = setup(workspace())
    expect(result.current.hints).toHaveLength(1)
    act(() => result.current.dismiss(result.current.hints[0]!))
    expect(result.current.hints).toEqual([])
    await waitFor(() => expect(api.updateManager).toHaveBeenCalledWith('ws', { hints: { dismissed: [keys] } }))
    expect(localStorage.getItem(LEGACY)).toBeNull()
  })

  it('moves an older browser copy to the record once, then removes it', async () => {
    localStorage.setItem(LEGACY, JSON.stringify([keys]))
    api.updateManager.mockResolvedValue(workspace({ dismissed: [['p/x'], keys] }))
    const { result } = setup(workspace({ dismissed: [['p/x']] }))
    expect(result.current.hints).toEqual([])
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull())
    expect(api.updateManager).toHaveBeenCalledOnce()
    expect(api.updateManager).toHaveBeenCalledWith('ws', { hints: { dismissed: [['p/x'], keys] } })
  })

  it('keeps the browser copy when the move fails, to try again next visit', async () => {
    localStorage.setItem(LEGACY, JSON.stringify([keys]))
    api.updateManager.mockRejectedValue(new Error('offline'))
    setup(workspace())
    await waitFor(() => expect(api.updateManager).toHaveBeenCalledOnce())
    expect(localStorage.getItem(LEGACY)).not.toBeNull()
  })
})

describe('Make it a goal', () => {
  afterEach(() => {
    cleanup()
    for (const fn of Object.values(api)) fn.mockReset()
  })

  function renderHint() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WorkspaceHint workspace={workspace()} runs={runs} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('links every task into the new goal and settles the hint', async () => {
    api.createGoal.mockResolvedValue({ goal: { id: 'g1', title: 'Search' } })
    api.linkTaskToGoal.mockResolvedValue({})
    renderHint()
    fireEvent.click(screen.getByRole('button', { name: 'Make it a goal' }))
    await waitFor(() => expect(document.querySelector('[data-slot="ws-hint"]')).toBeNull())
    expect(api.linkTaskToGoal).toHaveBeenCalledTimes(3)
    expect(api.deleteGoal).not.toHaveBeenCalled()
  })

  it('deletes the new goal when a link fails part way, so a retry does not make a second one', async () => {
    api.createGoal.mockResolvedValue({ goal: { id: 'g1', title: 'Search' } })
    api.linkTaskToGoal.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('link failed'))
    api.deleteGoal.mockResolvedValue({ ok: true })
    renderHint()
    fireEvent.click(screen.getByRole('button', { name: 'Make it a goal' }))
    await waitFor(() => expect(api.deleteGoal).toHaveBeenCalledWith('ws', 'g1'))
    // The hint stays, ready for a clean retry.
    await waitFor(() => expect((screen.getByRole('button', { name: 'Make it a goal' }) as HTMLButtonElement).disabled).toBe(false))
    expect(api.linkTaskToGoal).toHaveBeenCalledTimes(2)
  })
})
