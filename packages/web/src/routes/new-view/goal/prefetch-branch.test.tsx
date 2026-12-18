import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'

vi.mock('../task/chat-first-task', () => ({ ChatFirstTaskRoute: () => null }))

const { CHANGES_DWELL_MS, cancelBranchPrefetch, usePrefetchBranch } = await import('./prefetch-branch')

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
    // The tool it opens on (Changes) and the Assets list warm under the pane's own keys once the
    // pointer rests: r1 was passed over on the way to r2, so only r2's are asked for.
    await waitFor(() => expect(client.getQueryData(['alpha', 'runs', 'changes', 'r2'])).toBeDefined())
    expect(client.getQueryData(['alpha', 'runs', 'artifacts', 'r2'])).toBeDefined()
    expect(urls.sort()).toEqual([
      '/api/v1/p/alpha/runs/r2', '/api/v1/p/alpha/runs/r2/artifacts', '/api/v1/p/alpha/runs/r2/changes',
      '/api/v1/runs/r1',
    ])

    // A second hover reuses what it fetched.
    act(() => result.current({ projectId: 'alpha', runId: 'r2' }))
    await new Promise((resolve) => setTimeout(resolve, CHANGES_DWELL_MS + 50))
    expect(urls).toHaveLength(4)
  })

  it('asks once for an Assets list the server refuses, even with retries on by default', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/artifacts')) {
        urls.push(String(input))
        return new Response(JSON.stringify({ error: 'no worktree' }), { status: 409, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ id: 'r4' }), { headers: { 'content-type': 'application/json' } })
    }))
    localStorage.setItem('cez-branch-pane:r4', 'assets')
    const client = new QueryClient({ defaultOptions: { queries: { retry: 3, retryDelay: 0 } } })
    client.setQueryData(workspaceQueryKeys.projects, { bootProject: 'boot', projects: [] })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => usePrefetchBranch(), { wrapper })
    act(() => result.current({ projectId: 'alpha', runId: 'r4' }))
    await waitFor(() => expect(client.getQueryState(['alpha', 'runs', 'artifacts', 'r4'])?.status).toBe('error'))
    expect(urls).toHaveLength(1)
    localStorage.removeItem('cez-branch-pane:r4')
  })

  it('skips Changes for a branch left on another tool', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/runs/')) urls.push(String(input))
      return new Response(JSON.stringify({ id: 'r3' }), { headers: { 'content-type': 'application/json' } })
    }))
    localStorage.setItem('cez-branch-pane:r3', 'assets')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(workspaceQueryKeys.projects, { bootProject: 'boot', projects: [] })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => usePrefetchBranch(), { wrapper })
    act(() => result.current({ projectId: 'alpha', runId: 'r3' }))
    await waitFor(() => expect(urls).toHaveLength(2))
    expect(urls.some((url) => url.endsWith('/changes'))).toBe(false)
    localStorage.removeItem('cez-branch-pane:r3')
  })

  it.each([
    ['the pointer leaves the row', (_: { unmount: () => void }) => cancelBranchPrefetch('r5')],
    ['the list unmounts', (hook: { unmount: () => void }) => hook.unmount()],
  ])('never asks for the diff when %s before the dwell ends', async (_label, leave) => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/runs/')) urls.push(String(input))
      return new Response(JSON.stringify({ id: 'r5' }), { headers: { 'content-type': 'application/json' } })
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(workspaceQueryKeys.projects, { bootProject: 'boot', projects: [] })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const hook = renderHook(() => usePrefetchBranch(), { wrapper })
    act(() => hook.result.current({ projectId: 'alpha', runId: 'r5' }))
    leave(hook)
    await new Promise((resolve) => setTimeout(resolve, CHANGES_DWELL_MS + 100))
    expect(urls).toEqual(['/api/v1/p/alpha/runs/r5'])
  })

  it("keeps a row's pending prefetch when another row loses focus", async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/runs/')) urls.push(String(input))
      return new Response(JSON.stringify({ id: 'r6' }), { headers: { 'content-type': 'application/json' } })
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(workspaceQueryKeys.projects, { bootProject: 'boot', projects: [] })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const hook = renderHook(() => usePrefetchBranch(), { wrapper })
    act(() => hook.result.current({ projectId: 'alpha', runId: 'r6' }))
    cancelBranchPrefetch('r7')
    await waitFor(() => expect(urls).toContain('/api/v1/p/alpha/runs/r6/changes'))
  })
})
