import type { ApiRun } from '@open-mercato/cezar-api-client'
import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

import { RunModeControl } from './run-mode-control'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const run = { id: 'run-1', autonomous: true } as ApiRun

describe('RunModeControl', () => {
  it('shows the mode and patches the run when the other one is picked', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ...run, autonomous: false }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    render(
      <QueryClientProvider client={createQueryClient()}>
        <RunModeControl run={run} />
      </QueryClientProvider>,
    )
    fireEvent.keyDown(screen.getByRole('button', { name: 'Mode: autonomous' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /supervised/ }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const [, init] = fetchMock.mock.calls[0] as unknown as [unknown, RequestInit]
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(String(init.body))).toEqual({ autonomous: false })
  })
})
