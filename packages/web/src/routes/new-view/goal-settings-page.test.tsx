import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import type { GoalDetailResponse } from '@open-mercato/cezar-api-client'
import { MemoryRouter } from 'react-router'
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

function renderSettings(phone: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  for (const id of ['alpha', 'beta']) {
    client.setQueryData<GoalDetailResponse>(goalQueryKeys.detail(workspace.id, id), {
      goal: {
        id, managerId: workspace.id, title: id, kind: 'once', status: 'active',
        taskRefs: [], routineRefs: [], createdAt: updatedAt, updatedAt,
        taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
        effectiveMergeProposals: 'card',
      },
      tasks: [], routines: [], checklistPriorities: [],
    })
  }
  const settings = (open: boolean, goalId: string) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NewViewPhoneProvider value={phone}>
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
