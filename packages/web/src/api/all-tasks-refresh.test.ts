import { QueryClient, QueryObserver, InfiniteQueryObserver } from '@tanstack/react-query'
import type { RunsIndexResponse } from '@open-mercato/cezar-api-client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getRunsIndexPage: vi.fn() }))
vi.mock('./client', async (original) => ({ ...(await original<typeof import('./client')>()), getRunsIndexPage: mocks.getRunsIndexPage }))

import { createAllTasksRefresher, refreshAllTasks, workspaceQueryKeys } from './queries'

const page = (id: string): RunsIndexResponse => ({
  runs: [{ projectId: 'shop', id, title: id, status: 'done', taskState: 'done', archived: false, workflow: 'quick-task', createdAt: '2026-12-11T09:00:00Z', lastActivityAt: '2026-12-11T09:00:00Z' }],
  referenceStatuses: {}, perProjectLimit: 0, truncated: [], nextCursor: null, hasMore: false,
})

afterEach(() => {
  mocks.getRunsIndexPage.mockReset()
  vi.useRealTimers()
})

describe('refreshAllTasks', () => {
  it('refetches only the first page of an open list and leaves older pages alone', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const key = [...workspaceQueryKeys.allTasks, 'pages', { state: 'all', limit: '40' }]
    client.setQueryData(key, { pages: [page('old-first'), page('second')], pageParams: [undefined, 'c1'] })
    const observer = new InfiniteQueryObserver(client, { queryKey: key, queryFn: () => page('never'), initialPageParam: undefined, getNextPageParam: () => undefined, staleTime: Infinity })
    const stop = observer.subscribe(() => {})
    mocks.getRunsIndexPage.mockResolvedValue(page('new-first'))

    await refreshAllTasks(client)

    expect(mocks.getRunsIndexPage).toHaveBeenCalledTimes(1)
    expect(mocks.getRunsIndexPage).toHaveBeenCalledWith({ state: 'all', limit: '40' })
    const data = client.getQueryData<{ pages: RunsIndexResponse[] }>(key)!
    expect(data.pages.map((entry) => entry.runs[0]!.id)).toEqual(['new-first', 'second'])
    stop()
  })

  it('never touches the ⌘K index key, and marks the counts stale', async () => {
    const client = new QueryClient()
    client.setQueryData(workspaceQueryKeys.runsIndex, page('palette'))
    client.setQueryData([...workspaceQueryKeys.allTasks, 'counts'], page('counts'))
    const counts = new QueryObserver(client, { queryKey: [...workspaceQueryKeys.allTasks, 'counts'], queryFn: () => page('counts'), staleTime: Infinity, enabled: false })
    const stop = counts.subscribe(() => {})
    await refreshAllTasks(client)
    expect(client.getQueryState(workspaceQueryKeys.runsIndex)!.isInvalidated).toBe(false)
    expect(client.getQueryState([...workspaceQueryKeys.allTasks, 'counts'])!.isInvalidated).toBe(true)
    stop()
  })
})

describe('createAllTasksRefresher', () => {
  it('refreshes at most once per interval, the last poke trailing', async () => {
    vi.useFakeTimers()
    let now = 0
    const client = new QueryClient()
    const spy = vi.spyOn(client, 'invalidateQueries')
    const refresher = createAllTasksRefresher(client, 10_000, () => now)
    const countsCalls = () => spy.mock.calls.filter(([filters]) => JSON.stringify(filters?.queryKey).includes('counts')).length

    refresher.poke()
    expect(countsCalls()).toBe(1)
    now = 1_000
    refresher.poke()
    refresher.poke()
    expect(countsCalls()).toBe(1)
    now = 10_000
    await vi.advanceTimersByTimeAsync(9_000)
    expect(countsCalls()).toBe(2)
    refresher.cancel()
  })
})
