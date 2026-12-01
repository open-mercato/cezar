import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { managerKeys } from '@/api/managers'
import { queryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import { NewViewPage, NewViewPhoneProvider, useWorkspaceCrumb } from './new-view-shell'

beforeEach(() => {
  // Every query is seeded; a fetch would only mean the cache was missed.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function Page() {
  return <NewViewPage {...useWorkspaceCrumb('m1', 'Routines')} />
}

function renderPage(phone: boolean) {
  const client = createQueryClient()
  client.setQueryData(queryKeys.health, { capabilities: { managers: true } })
  client.setQueryData(managerKeys.list, { managers: [managerFixture({ id: 'm1', name: 'Shop' })] })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ws/m1/routines']}>
        <NewViewPhoneProvider value={phone}>
          <Page />
        </NewViewPhoneProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('useWorkspaceCrumb', () => {
  it('names the workspace and leads back to its overview on desktop', () => {
    const { container } = renderPage(false)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Shop')
    expect(container.querySelector('[data-slot="new-view-crumb-workspace"]')?.getAttribute('href')).toBe('/ws/m1')
    expect(container.querySelector('[data-slot="new-view-crumb"]')?.textContent).toBe('Overview · Routines')
  })

  it('is just the page name on a phone, whose top bar already leads back', () => {
    const { container } = renderPage(true)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Routines')
    expect(container.querySelector('[data-slot="new-view-crumb"]')).toBeNull()
    expect(container.querySelector('[data-slot="new-view-crumb-avatar"]')).toBeNull()
  })
})
