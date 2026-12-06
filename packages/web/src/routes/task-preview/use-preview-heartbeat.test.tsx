import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sendPreviewHeartbeat = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true as const })))
vi.mock('@/api/client', () => ({ sendPreviewHeartbeat }))

const { PREVIEW_HEARTBEAT_MS, usePreviewHeartbeat } = await import('./use-preview-heartbeat')

/** Plain Preview's heartbeat keeps the idle process stop off the framed dev server (PR #2657). */
function Probe({ url, runId }: { url: string | null; runId?: string }) {
  usePreviewHeartbeat(url, runId)
  return null
}

const flush = () => act(async () => {})
const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('usePreviewHeartbeat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    sendPreviewHeartbeat.mockClear()
    setVisibility('visible')
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('beats on open, on a new address and every minute, and stops on unmount', async () => {
    const { rerender, unmount } = render(<Probe url="http://localhost:5173/" />)
    await flush()
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(1)
    expect(sendPreviewHeartbeat).toHaveBeenLastCalledWith({ url: 'http://localhost:5173/' })

    await act(async () => vi.advanceTimersByTime(PREVIEW_HEARTBEAT_MS))
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(2)

    rerender(<Probe url="http://localhost:5173/about" />)
    await flush()
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(3)
    expect(sendPreviewHeartbeat).toHaveBeenLastCalledWith({ url: 'http://localhost:5173/about' })

    unmount()
    await act(async () => vi.advanceTimersByTime(PREVIEW_HEARTBEAT_MS * 3))
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(3)
  })

  it("names the task whose Preview it is", async () => {
    render(<Probe url="http://localhost:5173/" runId="run-a" />)
    await flush()
    expect(sendPreviewHeartbeat).toHaveBeenLastCalledWith({ url: 'http://localhost:5173/', runId: 'run-a' })
  })

  it('skips beats while the tab is hidden and beats again when it shows', async () => {
    render(<Probe url="http://127.0.0.1:3000/" />)
    await flush()
    setVisibility('hidden')
    await act(async () => vi.advanceTimersByTime(PREVIEW_HEARTBEAT_MS * 2))
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    await flush()
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(2)
  })

  it('sends nothing without an http:// address, and ignores a failing request', async () => {
    const { rerender } = render(<Probe url={null} />)
    rerender(<Probe url="https://localhost:5173/" />)
    await flush()
    expect(sendPreviewHeartbeat).not.toHaveBeenCalled()

    sendPreviewHeartbeat.mockImplementationOnce(() => Promise.reject(new Error('offline')))
    rerender(<Probe url="http://localhost:5173/" />)
    await flush()
    expect(sendPreviewHeartbeat).toHaveBeenCalledTimes(1)
  })
})
