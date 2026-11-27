import type { CardPreviewStatusResponse } from '@open-mercato/cezar-api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cardRun } from '@/lib/card-fixtures'
import { LivePreviewRow } from './stage-artifacts'

/** Spec 2026-11-15-framework-board § Live mockup preview: the row's states. */

const fetchMock = vi.fn<typeof fetch>()
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let status: CardPreviewStatusResponse
let startAnswer: () => Promise<Response>
const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() }

beforeEach(() => {
  status = { running: false, launch: 'ready', command: 'yarn dev' }
  startAnswer = async () => json({ url: 'http://127.0.0.1:5199/backend/demo' })
  tab.location.href = ''
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    if (!url.includes('/cards/c1/preview')) return json({ error: 'unexpected' }, 404)
    if (method === 'POST') {
      const res = await startAnswer()
      if (res.ok) status = { running: true, launch: 'ready', command: 'yarn dev', url: 'http://127.0.0.1:5199/backend/demo' }
      return res
    }
    if (method === 'DELETE') {
      status = { running: false, launch: 'ready', command: 'yarn dev' }
      return json({ ok: true })
    }
    return json(status)
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ul>
        <LivePreviewRow run={cardRun({}, { stage: 'mockup' })} />
      </ul>
    </QueryClientProvider>,
  )

describe('LivePreviewRow', () => {
  it('Open → starting → opens the url in a new tab → Live · Open · Stop → Stop', async () => {
    let release: () => void = () => {}
    startAnswer = () => new Promise((resolve) => (release = () => resolve(json({ url: 'http://127.0.0.1:5199/backend/demo' }))))
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '▶ Open live mockup' }))
    expect(await screen.findByText('Starting the mockup…')).toBeTruthy()
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank')
    release()
    expect(await screen.findByText('127.0.0.1:5199')).toBeTruthy()
    expect(tab.location.href).toBe('http://127.0.0.1:5199/backend/demo')
    expect(tab.opener).toBeNull()
    expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(await screen.findByRole('button', { name: '▶ Open live mockup' })).toBeTruthy()
  })

  it('shows the start error and closes the blank tab', async () => {
    startAnswer = async () => json({ error: 'the mockup exited before it answered:\nCannot find module next' }, 422)
    mount()
    fireEvent.click(await screen.findByRole('button', { name: '▶ Open live mockup' }))
    expect(await screen.findByText(/Cannot find module next/)).toBeTruthy()
    expect(tab.close).toHaveBeenCalled()
  })

  it('no launch file: no button, a one-line hint', async () => {
    status = { running: false, launch: 'missing', error: 'no launch file' }
    mount()
    expect(await screen.findByText(/predates live previews/)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('an invalid launch file is reported, never offered', async () => {
    status = { running: false, launch: 'invalid', error: 'preview.json is invalid: command: Required' }
    mount()
    expect(await screen.findByText(/command: Required/)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('a preview that exited on its own shows its last lines under the button', async () => {
    status = { running: false, launch: 'ready', command: 'yarn dev', output: 'Error: port in use\n[exited with code 1]' }
    mount()
    await waitFor(() => expect(screen.getByText(/port in use/)).toBeTruthy())
    expect(screen.getByRole('button', { name: '▶ Open live mockup' })).toBeTruthy()
  })
})
