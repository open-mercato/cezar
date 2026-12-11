import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getReviewThreads } from '@/api/client'
import { useReviewThreads } from './review-threads'

vi.mock('@/api/client', () => ({ getReviewThreads: vi.fn() }))

const preview = { kind: 'review' as const, report: 'project/run', prUrl: 'https://github.com/acme/widget/pull/42' }
const headSha = 'a'.repeat(40)

const clients: QueryClient[] = []

function harness() {
  const client = new QueryClient()
  clients.push(client)
  return ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

describe('earlier review thread queries', () => {
  beforeEach(() => vi.mocked(getReviewThreads).mockReset())
  // Unmount and drop the queries before jsdom goes: a fetch settling later renders into a torn-down window.
  afterEach(() => {
    cleanup()
    for (const client of clients.splice(0)) client.clear()
  })

  it('surfaces the open PR’s read failure and disables thread selection', async () => {
    const reason = 'GitHub refused access for this repository.'
    vi.mocked(getReviewThreads).mockResolvedValue({ available: false, reason })
    const { result } = renderHook(() => useReviewThreads(preview), { wrapper: harness() })
    await waitFor(() => expect(result.current.reason).toBe(reason))
    expect(result.current.threads).toEqual([])
    expect(result.current.selection).toBeUndefined()
    expect(getReviewThreads).toHaveBeenCalledWith('project', 'run', preview.prUrl, { signal: expect.any(AbortSignal) })
  })

  it('shares an exact PR query across URL spelling variants and keeps report scope in the key', async () => {
    vi.mocked(getReviewThreads).mockResolvedValue({ available: true, prUrl: preview.prUrl, headSha, threads: [] })
    const wrapper = harness()
    const { result, rerender } = renderHook(({ prUrl, report }) => useReviewThreads({ ...preview, prUrl, report }), {
      initialProps: preview, wrapper,
    })
    await waitFor(() => expect(result.current.headSha).toBe(headSha))
    rerender({ ...preview, prUrl: preview.prUrl.replace('/acme/', '/Acme/') + '/' })
    expect(getReviewThreads).toHaveBeenCalledTimes(1)
    rerender({ ...preview, report: 'other/run' })
    await waitFor(() => expect(getReviewThreads).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(result.current.headSha).toBe(headSha))
  })
})
