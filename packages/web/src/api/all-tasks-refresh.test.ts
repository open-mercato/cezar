import { InfiniteQueryObserver, QueryClient, QueryObserver } from '@tanstack/react-query'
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

/** A server with a newest-first list, paged by a `before` cursor like the real route. */
function fakeServer(ids: string[]) {
  return async (query: { limit?: string; before?: string }) => {
    const limit = Number(query.limit ?? '2')
    const start = query.before ? ids.indexOf(query.before) + 1 : 0
    const slice = ids.slice(start, start + limit)
    const hasMore = start + limit < ids.length
    return { ...page(slice[0] ?? 'none'), runs: slice.map((id) => page(id).runs[0]!), nextCursor: hasMore ? slice.at(-1)! : null, hasMore }
  }
}

describe('refreshAllTasks', () => {
  it('loses and repeats no row when new tasks arrive at the top while two pages are loaded', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const ids = ['t6', 't5', 't4', 't3']
    mocks.getRunsIndexPage.mockImplementation((query) => fakeServer(ids)(query))
    const key = [...workspaceQueryKeys.allTasks, 'pages', { state: 'all', limit: '2' }]
    const observer = new InfiniteQueryObserver(client, {
      queryKey: key,
      queryFn: ({ pageParam }: { pageParam: string | undefined }) => mocks.getRunsIndexPage({ state: 'all', limit: '2', ...(pageParam ? { before: pageParam } : {}) }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (last: RunsIndexResponse) => (last.hasMore && last.nextCursor ? last.nextCursor : undefined),
    })
    const stop = observer.subscribe(() => {})
    await vi.waitFor(() => expect(observer.getCurrentResult().data?.pages).toHaveLength(1))
    await observer.fetchNextPage()
    const shown = () => observer.getCurrentResult().data!.pages.flatMap((entry) => entry.runs.map((run) => run.id))
    expect(shown()).toEqual(['t6', 't5', 't4', 't3'])

    // Two new tasks land on top: t4 and t3 move to the second page's range.
    ids.unshift('t8', 't7')
    await refreshAllTasks(client)
    await vi.waitFor(() => expect(shown()[0]).toBe('t8'))
    expect(shown()).toEqual(['t8', 't7', 't6', 't5'])
    expect(new Set(shown()).size).toBe(shown().length)
    // The next page continues from the fresh cursor: t4 and t3 come back, nothing lost.
    await observer.fetchNextPage()
    expect(shown()).toEqual(['t8', 't7', 't6', 't5', 't4', 't3'])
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
