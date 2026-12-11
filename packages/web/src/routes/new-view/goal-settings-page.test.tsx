import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { GoalDetailResponse } from '@open-mercato/cezar-api-client'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import { GoalSettingsPopover } from './goal-settings-page'
import { NewViewPhoneProvider } from './new-view-shell'

vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({ data: { projects: [] } }),
}))

const workspace = managerFixture({ id: 'delivery', name: 'Delivery' })
const updatedAt = '2026-12-03T00:00:00Z'

function seedGoal(
  client: QueryClient,
  goal: { id: string; title?: string; kind?: GoalDetailResponse['goal']['kind'] },
) {
  client.setQueryData<GoalDetailResponse>(goalQueryKeys.detail(workspace.id, goal.id), {
    goal: {
      id: goal.id, managerId: workspace.id, title: goal.title ?? goal.id, kind: goal.kind ?? 'once', status: 'active',
      taskRefs: [], routineRefs: [], createdAt: updatedAt, updatedAt,
      taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
      effectiveMergeProposals: 'card',
    },
    tasks: [], routines: [], checklistPriorities: [],
  })
}

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function renderSettings(phone: boolean, extra: Array<{ id: string; title?: string; kind?: GoalDetailResponse['goal']['kind'] }> = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  for (const id of ['alpha', 'beta']) seedGoal(client, { id })
  for (const goal of extra) seedGoal(client, goal)
  const settings = (open: boolean, goalId: string) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NewViewPhoneProvider value={phone}>
          <Where />
          <GoalSettingsPopover
            workspace={workspace}
            goalId={goalId}
            open={open}
            onOpenChange={vi.fn()}
            trigger={<button type="button">Goal settings</button>}
          />
        </NewViewPhoneProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const { rerender } = render(settings(false, 'alpha'))
  return (open: boolean, goalId = 'alpha') => rerender(settings(open, goalId))
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([false, true])('links to the combined memory without loading it (phone=%s)', async (phone) => {
  const fetchMemory = vi.fn(async () => { throw new Error('Memory must load in its own dialog') })
  vi.stubGlobal('fetch', fetchMemory)
  const showSettings = renderSettings(phone)
  showSettings(true)
  const memory = screen.getByRole('link', { name: 'Open goal memory' })
  expect(memory.getAttribute('href')).toBe('/ws/delivery/goals/alpha/settings?memory=edit')
  expect(memory.closest('section')?.id).toBe('memory')
  expect(screen.queryByRole('link', { name: 'Manage shared memory' })).toBeNull()
  expect(fetchMemory).not.toHaveBeenCalled()
})

it('hides Mark done and Delete on Quick tasks, by pinned id or by title (item-3ce5f2)', () => {
  for (const goal of [
    { id: 'quick-tasks', title: 'Quick tasks', kind: 'ongoing' as const },
    { id: 'quick-tasks-2', title: 'Quick tasks', kind: 'ongoing' as const },
  ]) {
    const showSettings = renderSettings(false, [goal])
    showSettings(true, goal.id)
    expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Mark done' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete…' })).toBeNull()
    cleanup()
  }
  const showSettings = renderSettings(false)
  showSettings(true)
  expect(screen.getByRole('button', { name: 'Mark done' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Delete…' })).toBeTruthy()
})

it.each([[false, '/ws/delivery/chat'], [true, '/ws/delivery/goals']])('lands on the workspace after deleting a goal (phone=%s)', async (phone, target) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })))
  const showSettings = renderSettings(phone)
  showSettings(true)
  fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(target))
})
