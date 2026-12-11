import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { RunsIndexResponse } from '@open-mercato/cezar-api-client'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getRunsIndexPage: vi.fn() }))
vi.mock('./client', async (original) => ({ ...(await original<typeof import('./client')>()), getRunsIndexPage: mocks.getRunsIndexPage }))

import { refreshAllTasks, useRunsIndexPages } from './queries'

/** Three one-row pages, newest first, paged by a `before` cursor. */
const answer = async (query: { before?: string }): Promise<RunsIndexResponse> => {
  const ids = ['t3', 't2', 't1']
  const start = query.before ? ids.indexOf(query.before) + 1 : 0
  const id = ids[start]!
  return {
    runs: [{ projectId: 'shop', id, title: id, status: 'done', taskState: 'done', archived: false, workflow: 'quick-task', createdAt: '2026-12-11T09:00:00Z', lastActivityAt: '2026-12-11T09:00:00Z' }],
    referenceStatuses: {}, perProjectLimit: 0, truncated: [], nextCursor: start < 2 ? id : null, hasMore: start < 2,
  }
}

afterEach(() => mocks.getRunsIndexPage.mockReset())

describe('refreshAllTasks snapshot', () => {
  it('asks for every loaded page of every open list under one snapshot id, so the server scans once', async () => {
    mocks.getRunsIndexPage.mockImplementation(answer)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const list = renderHook(() => useRunsIndexPages({ state: 'all', limit: '1' }), { wrapper })
    const strip = renderHook(() => useRunsIndexPages({ state: 'needs', limit: '8' }), { wrapper })
    await waitFor(() => expect(list.result.current.data?.pages).toHaveLength(1))
    await waitFor(() => expect(strip.result.current.data?.pages).toHaveLength(1))
    await list.result.current.fetchNextPage()
    await waitFor(() => expect(list.result.current.data?.pages).toHaveLength(2))
    await list.result.current.fetchNextPage()
    await waitFor(() => expect(list.result.current.data?.pages).toHaveLength(3))
    // Ordinary loads never name a snapshot.
    expect(mocks.getRunsIndexPage.mock.calls.every(([query]) => query.snapshot === undefined)).toBe(true)

    mocks.getRunsIndexPage.mockClear()
    await refreshAllTasks(client)
    const pageCalls = mocks.getRunsIndexPage.mock.calls.map(([query]) => query).filter((query) => query.view !== 'counts')
    // Three list pages and the strip's one page, all one refresh.
    expect(pageCalls).toHaveLength(4)
    const ids = new Set(pageCalls.map((query) => query.snapshot))
    expect(ids.size).toBe(1)
    expect([...ids][0]).toMatch(/^[A-Za-z0-9_-]{1,64}$/)

    // The next refresh is a new scan.
    mocks.getRunsIndexPage.mockClear()
    await refreshAllTasks(client)
    const next = mocks.getRunsIndexPage.mock.calls.map(([query]) => query.snapshot).filter(Boolean)
    expect(next.every((id) => id !== [...ids][0])).toBe(true)
    list.unmount()
    strip.unmount()
  })
})
