import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'

import { ViewSection } from './view-section'

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn((_url: unknown, init?: RequestInit) =>
    init?.method === 'PUT'
      ? Promise.resolve(new Response(init.body as string, { status: 200, headers: { 'content-type': 'application/json' } }))
      : new Promise<never>(() => {}),
  )
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

function Path() {
  return <span data-testid="path">{useLocation().pathname}</span>
}

function renderSection(view?: 'new' | 'classic') {
  const client = createQueryClient()
  if (view) client.setQueryData(workspaceQueryKeys.uiState, { view })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/settings/global/view']}>
        <ViewSection />
        <Path />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Settings › View', () => {
  it('shows the served view as the checked option', () => {
    renderSection('new')
    expect(screen.getByRole('radio', { name: 'New view' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: 'Classic' }).getAttribute('aria-checked')).toBe('false')
  })

  it('calls the new view experimental', () => {
    renderSection('new')
    expect(screen.getByText(/^The new view is experimental\./)).toBeTruthy()
  })

  it('falls back to the local mirror before the server answers', () => {
    localStorage.setItem('cez-view', 'new')
    renderSection()
    expect(screen.getByRole('radio', { name: 'New view' }).getAttribute('aria-checked')).toBe('true')
  })

  it('switching stores the choice and goes to that view', async () => {
    renderSection('classic')
    fireEvent.click(screen.getByRole('radio', { name: 'New view' }))
    expect(localStorage.getItem('cez-view')).toBe('new')
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/w'))
    const put = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')
    expect(JSON.parse((put![1] as RequestInit).body as string)).toEqual({ view: 'new' })
  })

  it('clicking the current view does nothing', () => {
    renderSection('classic')
    fireEvent.click(screen.getByRole('radio', { name: 'Classic' }))
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toBe(false)
  })
})
