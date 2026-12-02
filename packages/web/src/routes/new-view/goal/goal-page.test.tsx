import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { actionMessage, managerFixture } from '@/routes/manager/manager-fixtures'

import type { GoalSummary, GoalTask } from './goal-data'
import type { Decision } from './goal-reply'

const mocks = vi.hoisted(() => ({
  phone: true,
  updateGoal: vi.fn(),
  mergeGoal: vi.fn(),
  moveTask: vi.fn(),
  moveToWorkspace: vi.fn(),
}))

const goal = { id: 'g1', title: 'Ship it', status: 'active', kind: 'one-off', routineRefs: [], effectiveMergeProposals: 'card' } as unknown as GoalSummary
const otherGoal = { id: 'g2', title: 'Checkout polish', status: 'active', kind: 'once', routineRefs: [], effectiveMergeProposals: 'card' } as unknown as GoalSummary
const tasks: GoalTask[] = [{
  projectId: 'alpha', runId: 'r1', linkedAt: 't', title: 'Fix the thing', status: 'done', taskState: 'done', workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z',
}]

vi.mock('../new-view-shell', () => ({
  useNewViewPhone: () => mocks.phone,
  NewViewPage: ({ actions, children }: { actions?: ReactNode; children?: ReactNode }) => <div>{actions}{children}</div>,
}))
vi.mock('./goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGoalList: () => ({ goals: [goal, otherGoal], available: true, loading: false, error: null }),
  useGoalDetail: () => ({ isPending: false, isError: false, data: { goal, tasks } }),
  useGoalMessages: () => ({ data: [] }),
  useSendGoalMessage: () => ({ mutateAsync: vi.fn() }),
  useGoalDecide: () => vi.fn(),
  useMarkGoalDone: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateGoal: () => ({ mutate: mocks.updateGoal, isPending: false }),
  useMergeGoal: () => ({ mutate: mocks.mergeGoal, isPending: false }),
  useMoveGoalTask: () => ({ mutate: mocks.moveTask, isPending: false }),
  useMoveGoalToWorkspace: () => ({ mutate: mocks.moveToWorkspace, isPending: false }),
  undoMoveGoal: vi.fn(),
}))
vi.mock('./goal-reply', () => ({ GoalReplyBox: () => null, isMergeDecision: () => false, useGoalDecisions: () => ({ decisions: [], merges: [] }) }))
vi.mock('./goal-task-view', () => ({
  GoalTaskView: ({ otherGoals, onMoveToGoal }: { otherGoals?: Array<{ id: string; title: string }>; onMoveToGoal?: (id: string) => void }) => (
    <div>
      <p>The task view</p>
      {otherGoals?.length ? (
        <select aria-label="Move to another goal" data-slot="goal-task-move" value="" onChange={(e) => e.target.value && onMoveToGoal?.(e.target.value)}>
          <option value="">Move to…</option>
          {otherGoals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
        </select>
      ) : null}
    </div>
  ),
}))
vi.mock('@/routes/manager/manager-activity', () => ({ useManagerActivityActions: () => ({ reactivate: vi.fn(), dialog: null }) }))

import { GoalPage, MergeWaitsNote, useAnswered } from './goal-page'

afterEach(() => {
  mocks.phone = true
  cleanup()
})

const decisions = (...ids: number[]): Decision[] => ids.map((id) => actionMessage(id))

describe('useAnswered', () => {
  it('counts decisions settled while the page is open, so "2 of 2" survives the first answer', () => {
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1'), { initialProps: { list: decisions(1, 2, 3) } })
    expect(result.current).toBe(0)
    rerender({ list: decisions(2, 3) })
    expect(result.current).toBe(1)
    rerender({ list: decisions(3, 4) })
    expect(result.current).toBe(2)
  })

  it('starts over when the queue empties', () => {
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1'), { initialProps: { list: decisions(1, 2) } })
    rerender({ list: decisions(2) })
    expect(result.current).toBe(1)
    rerender({ list: [] })
    expect(result.current).toBe(0)
    rerender({ list: decisions(5) })
    expect(result.current).toBe(0)
  })

  it('does not count a merge question withdrawn by switching merge proposals off', () => {
    const withdrawn = new Set([decisions(2)[0]!.id])
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1', withdrawn), { initialProps: { list: decisions(1, 2, 3) } })
    rerender({ list: decisions(1, 3) })
    expect(result.current).toBe(0)
  })
})

describe('GoalPage on a phone', () => {
  it('closes the task panel when a task opens, so the task is not hidden behind it', () => {
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: /Tasks/ }))
    expect(document.querySelector('[data-slot="goal-panel"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'Fix the thing' }))
    expect(screen.getByText('The task view')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-panel"]')).toBeNull()
    fireEvent.change(document.querySelector('[data-slot="goal-task-move"]')!, { target: { value: 'g2' } })
    expect(mocks.moveTask).toHaveBeenCalledWith({ targetGoalId: 'g2', projectId: 'alpha', runId: 'r1' }, expect.anything())
  })

  it('offers Rename and Merge into… from the goal more menu', async () => {
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!)
    const renameBtn = await screen.findByRole('menuitem', { name: /Rename/ })
    fireEvent.click(renameBtn)
    const input = await screen.findByLabelText('Goal name')
    fireEvent.change(input, { target: { value: 'Ship checkout cleanly' } })
    fireEvent.click(document.querySelector('[data-slot="goal-rename-save"]')!)
    expect(mocks.updateGoal).toHaveBeenCalledWith({ title: 'Ship checkout cleanly' }, expect.anything())

    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!)
    const mergeSelect = await screen.findByLabelText('Merge into another goal')
    fireEvent.change(mergeSelect, { target: { value: 'g2' } })
    const confirmBtn = await screen.findByRole('button', { name: 'Merge' })
    fireEvent.click(confirmBtn)
    expect(mocks.mergeGoal).toHaveBeenCalledWith('g2', expect.anything())
  })

  it('opens the full task list from See all tasks even while a task is open, and Back returns to the goal chat', () => {
    mocks.phone = false
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1/tasks/alpha/r1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // Task view is open initially; See all tasks must leave it and show AllTasksView.
    expect(screen.getByText('The task view')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()

    fireEvent.click(document.querySelector('[data-slot="goal-panel-all"]')!)
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
    expect(screen.queryByText('The task view')).toBeNull()

    // Back inside AllTasksView returns to the goal's chat.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the chat' }))
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()
  })

  it('moves a goal to another workspace at once when projects match, and confirms when missing projects must be added', async () => {
    mocks.phone = false
    const current = managerFixture({ id: 'ws', name: 'Delivery', projects: ['alpha'], connectedProjectIds: ['alpha'] })
    const sameProj = managerFixture({ id: 'ws-same', name: 'Mobile', projects: ['alpha'], connectedProjectIds: ['alpha'] })
    const diffProjRo = managerFixture({ id: 'ws-ro', name: 'Reviews', projects: ['beta'], connectedProjectIds: ['beta'], projectAccess: { beta: 'read' } })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <GoalPage manager={current} workspaces={[current, sameProj, diffProjRo]} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    // 1. Same project → moves immediately without confirmation dialog
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for this goal' }), { button: 0, ctrlKey: false })
    const moveSelect = await screen.findByLabelText('Move to another workspace')
    fireEvent.change(moveSelect, { target: { value: 'ws-same' } })
    expect(mocks.moveToWorkspace).toHaveBeenCalledWith('ws-same', expect.anything())
    expect(document.querySelector('[data-slot="goal-move-workspace-dialog"]')).toBeNull()

    // 2. Missing project on a read-only workspace → opens confirmation dialog first
    mocks.moveToWorkspace.mockClear()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for this goal' }), { button: 0, ctrlKey: false })
    const moveSelect2 = await screen.findByLabelText('Move to another workspace')
    fireEvent.change(moveSelect2, { target: { value: 'ws-ro' } })
    expect(mocks.moveToWorkspace).not.toHaveBeenCalled()
    const desc = await screen.findByText(/alpha isn’t in Reviews yet/)
    expect(desc.textContent).toContain('(read-only)')
    fireEvent.click(screen.getByRole('button', { name: /Move and add alpha/ }))
    expect(mocks.moveToWorkspace).toHaveBeenCalledWith('ws-ro', expect.anything())
  })
})

describe('MergeWaitsNote', () => {
  it('names the waiting pull request with cezar’s chip, not a bare “#212”', () => {
    const merge = { ...actionMessage(1), action: { type: 'merge-pr', projectId: 'alpha', number: 212, title: 'Fix the thing' } } as Parameters<typeof MergeWaitsNote>[0]['merge']
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><MergeWaitsNote merge={merge} task={{ ...tasks[0]!, prNumber: 212, prUrl: 'https://github.com/acme/alpha/pull/212' }} href="/x" /></MemoryRouter>
      </QueryClientProvider>,
    )
    const note = document.querySelector('[data-slot="goal-merge-note"]')!
    expect(note.querySelector('[data-slot="pr-chip"]')?.textContent).toBe('#212')
    expect(note.textContent).toContain('Propose merge')
    expect(note.textContent).toContain('waits in the chat.')
  })
})
