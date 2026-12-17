import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'

vi.mock('../task/chat-first-task', () => ({ ChatFirstTaskRoute: () => null }))

const { usePrefetchBranch } = await import('./prefetch-branch')

afterEach(() => vi.unstubAllGlobals())

describe('usePrefetchBranch', () => {
  it('warms the run record under the key the branch pane reads, for the boot project and another', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/runs/')) urls.push(String(input))
      if (String(input).endsWith('/projects')) return new Response(JSON.stringify({ bootProject: 'boot', projects: [] }), { headers: { 'content-type': 'application/json' } })
      const id = String(input).split('/').at(-1)
      return new Response(JSON.stringify({ id, title: 'Synthetic task', status: 'done' }), { headers: { 'content-type': 'application/json' } })
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(workspaceQueryKeys.projects, { bootProject: 'boot', projects: [] })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => usePrefetchBranch(), { wrapper })

    act(() => {
      result.current({ projectId: 'boot', runId: 'r1' })
      result.current({ projectId: 'alpha', runId: 'r2' })
    })
    await waitFor(() => expect(client.getQueryData(['alpha', 'runs', 'detail', 'r2'])).toMatchObject({ id: 'r2' }))
    expect(client.getQueryData(['default', 'runs', 'detail', 'r1'])).toMatchObject({ id: 'r1' })
    expect(urls).toEqual(['/api/v1/runs/r1', '/api/v1/p/alpha/runs/r2'])

    // A second hover reuses the cached record.
    act(() => result.current({ projectId: 'alpha', runId: 'r2' }))
    expect(urls).toHaveLength(2)
  })
})
