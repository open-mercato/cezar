import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { GoalDetailResponse, ManagerMemoryResponse } from '@open-mercato/cezar-api-client'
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
const managerPath = '/api/v1/workspace/managers/delivery'
const sharedPath = `${managerPath}/memory`
const goalMemoryPath = (goalId: string) => `${managerPath}/goals/${goalId}/memory`
const updatedAt = '2026-12-03T00:00:00Z'

function memory(text?: string): ManagerMemoryResponse {
  return {
    entries: text ? [{ key: 'note', kind: 'preference', text, source: 'user', updatedAt }] : [],
    limits: { entries: 40, bytes: 6144 },
    usedBytes: 0,
  }
}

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

it.each([false, true])('loads scoped memories once per open (phone=%s)', async (phone) => {
  let shared = 'Current workspace fact'
  const fetchMemory = vi.fn(async (url: string) => {
    if (url === sharedPath) return Response.json(memory(shared))
    if (url === goalMemoryPath('alpha')) return Response.json(memory('Alpha fact'))
    if (url === goalMemoryPath('beta')) return Response.json(memory('Beta fact'))
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMemory)
  const showSettings = renderSettings(phone)
  expect(fetchMemory).not.toHaveBeenCalled()

  showSettings(true)
  await screen.findByText('Alpha fact')
  await screen.findByText('Current workspace fact')
  const section = within(document.getElementById('memory')!)
  expect(section.getByRole('heading', { name: 'This goal only' })).toBeTruthy()
  expect(section.getByRole('heading', { name: 'Shared with Delivery' })).toBeTruthy()
  expect(section.getByRole('button', { name: 'Forget Alpha fact' })).toBeTruthy()
  expect(section.queryByRole('button', { name: 'Forget Current workspace fact' })).toBeNull()
  expect(section.getByRole('link', { name: 'Manage shared memory' }).getAttribute('href'))
    .toBe('/ws/delivery/settings#memory')
  expect(fetchMemory.mock.calls.map(([url]) => url).sort())
    .toEqual([goalMemoryPath('alpha'), sharedPath].sort())

  showSettings(false)
  shared = 'Refreshed workspace fact'
  showSettings(true, 'beta')
  await screen.findByText('Beta fact')
  await screen.findByText('Refreshed workspace fact')
  expect(screen.queryByText('Alpha fact')).toBeNull()
  expect(fetchMemory.mock.calls.slice(2).map(([url]) => url).sort())
    .toEqual([goalMemoryPath('beta'), sharedPath].sort())
})

it('distinguishes a memory load failure from a successfully loaded empty scope', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === goalMemoryPath('alpha')) return Response.json(memory())
    return Response.json({ error: 'Shared memory is unavailable' }, { status: 403 })
  }))
  const showSettings = renderSettings(false)
  showSettings(true)

  expect(screen.getAllByRole('status')).toHaveLength(2)
  expect(await screen.findByText('Nothing remembered for this goal yet.')).toBeTruthy()
  expect((await screen.findByRole('alert')).textContent).toContain('Shared memory is unavailable')
  expect(screen.queryByText('Nothing shared in this workspace yet.')).toBeNull()
})
