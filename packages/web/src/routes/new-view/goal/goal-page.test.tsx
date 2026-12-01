import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { actionMessage, managerFixture } from '@/routes/manager/manager-fixtures'

import type { GoalSummary, GoalTask } from './goal-data'
import type { Decision } from './goal-reply'

const goal = { id: 'g1', title: 'Ship it', status: 'active', kind: 'one-off', routineRefs: [], effectiveMergeProposals: 'card' } as unknown as GoalSummary
const tasks: GoalTask[] = [{
  projectId: 'alpha', runId: 'r1', linkedAt: 't', title: 'Fix the thing', status: 'done', taskState: 'done', workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z',
}]

vi.mock('../new-view-shell', () => ({
  useNewViewPhone: () => true,
  NewViewPage: ({ actions, children }: { actions?: ReactNode; children?: ReactNode }) => <div>{actions}{children}</div>,
}))
vi.mock('./goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useGoalDetail: () => ({ isPending: false, isError: false, data: { goal, tasks } }),
  useGoalMessages: () => ({ data: [] }),
  useSendGoalMessage: () => ({ mutateAsync: vi.fn() }),
  useGoalDecide: () => vi.fn(),
  useMarkGoalDone: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('./goal-reply', () => ({ GoalReplyBox: () => null, useGoalDecisions: () => [] }))
vi.mock('./goal-task-view', () => ({ GoalTaskView: () => <p>The task view</p> }))
vi.mock('@/routes/manager/manager-activity', () => ({ useManagerActivityActions: () => ({ reactivate: vi.fn(), dialog: null }) }))

import { GoalPage, useAnswered } from './goal-page'

afterEach(cleanup)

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
  })
})
