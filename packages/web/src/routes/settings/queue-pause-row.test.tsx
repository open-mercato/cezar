import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { QueuePauseRow } from './queue-pause-row'

const json = (payload: unknown) =>
  new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })

describe('QueuePauseRow (#2542)', () => {
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('pauses the queue and shows how many are waiting', async () => {
    let paused = false
    const puts: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('/api/v1/workspace/queue')
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { paused: boolean }
        puts.push(body)
        paused = body.paused
      }
      return json({ paused, queued: 3 })
    }))
    render(<QueryClientProvider client={createQueryClient()}><QueuePauseRow /></QueryClientProvider>)

    const toggle = await screen.findByRole('switch', { name: 'Pause queue' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await waitFor(() => expect(puts).toEqual([{ paused: true }]))
    await screen.findByText(/Queue paused — 3 waiting/)
    expect(screen.getByRole('switch', { name: 'Pause queue' }).getAttribute('aria-checked')).toBe('true')
  })
})
