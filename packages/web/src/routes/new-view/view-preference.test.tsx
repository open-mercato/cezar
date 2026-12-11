import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'

import { storedView, useSwitchView, useViewPreferenceSync } from './view-preference'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  // Only the switch's PUT answers; a GET stays pending so the seeded cache is what the hooks read.
  fetchMock = vi.fn((_url: unknown, init?: RequestInit) =>
    init?.method === 'PUT'
      ? Promise.resolve(new Response(JSON.stringify({ view: 'new' }), { status: 200, headers: { 'content-type': 'application/json' } }))
      : new Promise<never>(() => {}),
  )
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function wrapper(client = createQueryClient(), entry = '/p/boot/git') {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>
      </QueryClientProvider>
    )
  }
}

describe('storedView', () => {
  it('is classic unless the mirror says new', () => {
    expect(storedView()).toBe('classic')
    localStorage.setItem('cez-view', 'bogus')
    expect(storedView()).toBe('classic')
    localStorage.setItem('cez-view', 'new')
    expect(storedView()).toBe('new')
  })

  it('is classic when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('private mode')
    })
    expect(storedView()).toBe('classic')
  })
})

describe('useViewPreferenceSync', () => {
  it('mirrors the served view, and reads anything else as classic', async () => {
    const client = createQueryClient()
    client.setQueryData(workspaceQueryKeys.uiState, { view: 'new' })
    renderHook(() => useViewPreferenceSync(), { wrapper: wrapper(client) })
    expect(localStorage.getItem('cez-view')).toBe('new')
    act(() => {
      client.setQueryData(workspaceQueryKeys.uiState, {})
    })
    // TanStack Query notifies observers on a later tick.
    await waitFor(() => expect(localStorage.getItem('cez-view')).toBe('classic'))
  })
})

describe('useViewPreferenceSync with managers off', () => {
  it('reads a stored new view as classic, so links stay in Classic (CEZ_MANAGERS=0)', async () => {
    const client = createQueryClient()
    client.setQueryData(workspaceQueryKeys.uiState, { view: 'new' })
    client.setQueryData(queryKeys.health, { capabilities: { managers: false } })
    const { result } = renderHook(() => useViewPreferenceSync(), { wrapper: wrapper(client) })
    expect(result.current).toBe('classic')
    expect(localStorage.getItem('cez-view')).toBe('classic')
  })
})

describe('useSwitchView', () => {
  it('stores the choice locally and on the server, then opens the new view', async () => {
    const client = createQueryClient()
    const { result } = renderHook(() => ({ switchView: useSwitchView(), location: useLocation() }), { wrapper: wrapper(client) })
    await act(async () => {
      result.current.switchView('new')
    })
    expect(localStorage.getItem('cez-view')).toBe('new')
    expect(result.current.location.pathname).toBe('/w')
    const [url, init] = fetchMock.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === 'PUT') as [string, RequestInit]
    expect(String(url)).toContain('/api/v1/workspace/ui-state')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(String(init.body))).toEqual({ view: 'new' })
    expect(client.getQueryData(workspaceQueryKeys.uiState)).toEqual({ view: 'new' })
  })

  it('leaves the new view for Classic', async () => {
    const { result } = renderHook(() => ({ switchView: useSwitchView(), location: useLocation() }), { wrapper: wrapper(undefined, '/w/more') })
    await act(async () => {
      result.current.switchView('classic')
    })
    expect(localStorage.getItem('cez-view')).toBe('classic')
    expect(result.current.location.pathname.startsWith('/w')).toBe(false)
  })
})
