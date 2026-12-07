import type { ApiRun } from '@open-mercato/cezar-api-client'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  PENDING_ACCEPTED_TTL_MS,
  addPendingMessage,
  landedPendingIds,
  noteThreadSeq,
  resetPendingMessages,
  serverDeferredMessages,
  trackPendingSend,
  usePendingMessages,
  type PendingMessage,
  type ServerDeferredMessage,
} from './pending-messages'
import type { ThreadTurn } from './thread-state'

const userTurn = (seq: number, text: string): ThreadTurn => ({
  id: `turn-seq-${seq}`,
  userMessage: { text, imageCount: 0, images: [] },
  items: [],
})
const agentTurn = (seq: number): ThreadTurn => ({ id: `turn-seq-${seq}`, items: [] })
const pending = (id: string, text: string, baseline?: number): PendingMessage => ({
  id, text, attachmentCount: 0, accepted: false, ...(baseline !== undefined ? { baseline } : {}),
})

afterEach(() => {
  cleanup()
  resetPendingMessages()
  vi.useRealTimers()
})

describe('landedPendingIds', () => {
  it('a user turn above the baseline lands the message, whatever its text', () => {
    // The server may word it differently (a Continue's prompt), so seq — not text — decides.
    expect(landedPendingIds([pending('a', 'hello', 10)], [userTurn(4, 'hello'), userTurn(12, 'hello\n\nextra')])).toEqual(new Set(['a']))
  })

  it('an older user turn with the same text does not land it', () => {
    expect(landedPendingIds([pending('a', 'ok', 10)], [userTurn(4, 'ok'), agentTurn(11)])).toEqual(new Set())
  })

  it('claims user turns first-in first-out, one each', () => {
    const sent = [pending('a', 'one', 10), pending('b', 'two', 10)]
    expect(landedPendingIds(sent, [userTurn(12, 'one')])).toEqual(new Set(['a']))
    expect(landedPendingIds(sent, [userTurn(12, 'one'), userTurn(15, 'two')])).toEqual(new Set(['a', 'b']))
  })

  it('without a baseline, only an identical text lands it', () => {
    expect(landedPendingIds([pending('a', 'hi')], [userTurn(3, 'other')])).toEqual(new Set())
    expect(landedPendingIds([pending('a', ' hi ')], [userTurn(3, 'hi')])).toEqual(new Set(['a']))
  })
})

describe('trackPendingSend', () => {
  it('shows the message while the send is in flight and keeps it, accepted, until it lands', async () => {
    noteThreadSeq('r1', 5)
    let resolve!: (value: unknown) => void
    const { result, rerender } = renderHook(({ turns }) => usePendingMessages('r1', turns), {
      initialProps: { turns: [agentTurn(5)] as ThreadTurn[] },
    })
    let sent!: Promise<unknown>
    act(() => {
      sent = trackPendingSend('r1', 'fix the bug', 0, () => new Promise((r) => { resolve = r }))
    })
    expect(result.current).toMatchObject([{ text: 'fix the bug', accepted: false, baseline: 5 }])
    await act(async () => {
      resolve({ delivered: true })
      await sent
    })
    expect(result.current).toMatchObject([{ text: 'fix the bug', accepted: true }])
    rerender({ turns: [agentTurn(5), userTurn(9, 'fix the bug')] })
    expect(result.current).toEqual([])
  })

  it('removes it when the send fails, and rethrows', async () => {
    const { result } = renderHook(() => usePendingMessages('r1', []))
    await act(async () => {
      await expect(trackPendingSend('r1', 'x', 0, () => Promise.reject(new Error('session closed')))).rejects.toThrow('session closed')
    })
    expect(result.current).toEqual([])
  })

  it('removes it when the message was stacked on a queued run (the record renders that)', async () => {
    const { result } = renderHook(() => usePendingMessages('r1', []))
    await act(async () => {
      await trackPendingSend('r1', 'x', 0, () => Promise.resolve({ queued: true, message: { id: 'q1' } }))
    })
    expect(result.current).toEqual([])
  })

  it('shows nothing for the empty one-click Continue', async () => {
    const send = vi.fn(() => Promise.resolve(undefined))
    const { result } = renderHook(() => usePendingMessages('r1', []))
    await act(async () => {
      await trackPendingSend('r1', '  ', 0, send)
    })
    expect(send).toHaveBeenCalledOnce()
    expect(result.current).toEqual([])
  })

  it('drops an accepted message that never surfaces after the TTL', async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => usePendingMessages('r1', []))
    await act(async () => {
      await trackPendingSend('r1', 'sent', 1, () => Promise.resolve({ delivered: true }))
    })
    expect(result.current).toHaveLength(1)
    act(() => { vi.advanceTimersByTime(PENDING_ACCEPTED_TTL_MS) })
    expect(result.current).toEqual([])
  })

  it('keeps runs apart', () => {
    addPendingMessage('r2', 'elsewhere', 0)
    const { result } = renderHook(() => usePendingMessages('r1', []))
    expect(result.current).toEqual([])
  })
})

describe('deferred sends', () => {
  const send = (text: string) => act(async () => {
    await trackPendingSend('r1', text, 0, () => Promise.resolve({ deferred: true }))
  })
  type Props = { turns: ThreadTurn[]; status: ApiRun['status']; server?: ServerDeferredMessage[]; lastSeq?: number }
  const mount = (initial: Partial<Props> = {}) =>
    renderHook(({ turns, status, server, lastSeq }: Props) => usePendingMessages('r1', turns, { status, server, lastSeq }), {
      initialProps: { turns: [], status: 'running', ...initial } as Props,
    })
  const noteTurn = (seq: number, noteSeq: number, text: string): ThreadTurn => ({
    id: `turn-seq-${seq}`,
    items: [{ kind: 'note', id: `v1:${noteSeq}`, text, tone: 'dim' }],
  })
  const LOST = 'a message sent while the session was closing could not be delivered — the run was cancelled'

  it.each(['running', 'queued', 'waiting'] as const)('has no TTL while the run is %s', async (status) => {
    vi.useFakeTimers()
    const { result } = mount({ status })
    await send('held')
    act(() => { vi.advanceTimersByTime(PENDING_ACCEPTED_TTL_MS * 5) })
    expect(result.current).toMatchObject([{ text: 'held', accepted: true, deferred: true }])
  })

  it.each(['done', 'failed', 'cancelled', 'review'] as const)('is retired once the run is %s', async (status) => {
    const { result, rerender } = mount()
    await send('held')
    rerender({ turns: [], status })
    expect(result.current).toEqual([])
    expect(sessionStorage.length).toBe(0)
  })

  it('a finished run keeps a non-deferred send: that is a Continue preparing', async () => {
    const { result } = mount({ status: 'done' })
    await act(async () => {
      await trackPendingSend('r1', 'go on', 0, () => Promise.resolve({ continued: true }))
    })
    expect(result.current).toHaveLength(1)
  })

  it('is retired by a newer "could not be delivered" note, not by one already shown', async () => {
    const { result, rerender } = mount({ turns: [noteTurn(5, 6, LOST)], lastSeq: 6 })
    await send('held')
    expect(result.current).toHaveLength(1)
    rerender({ turns: [noteTurn(5, 6, LOST), noteTurn(8, 9, LOST)], status: 'running', lastSeq: 9 })
    expect(result.current).toEqual([])
  })

  it('anchors on the newest event when no turn carries a seq (a first turn still running)', async () => {
    const opening: ThreadTurn = { id: 'turn-fallback-1', items: [] }
    const { result, rerender } = renderHook(
      ({ turns, lastSeq }) => usePendingMessages('r1', turns, { lastSeq, status: 'running' }),
      { initialProps: { turns: [opening], lastSeq: 4 } },
    )
    await send('held')
    expect(result.current).toMatchObject([{ baseline: 4 }])
    rerender({ turns: [noteTurn(1, 5, LOST)], lastSeq: 5 })
    expect(result.current).toEqual([])
  })

  it('survives a reload through sessionStorage, and is deduplicated against the landed turn', async () => {
    noteThreadSeq('r1', 5)
    mount().unmount()
    await send('held')
    vi.resetModules()
    const fresh = await import('./pending-messages')
    const reloaded = renderHook(({ turns }) => fresh.usePendingMessages('r1', turns, { status: 'running' }), {
      initialProps: { turns: [] as ThreadTurn[] },
    })
    expect(reloaded.result.current).toMatchObject([{ text: 'held', deferred: true, baseline: 5 }])
    reloaded.rerender({ turns: [userTurn(9, 'held')] })
    expect(reloaded.result.current).toEqual([])
    expect(sessionStorage.length).toBe(0)
  })

  it('does not persist in-flight or delivered sends', async () => {
    addPendingMessage('r1', 'in flight', 0)
    await act(async () => {
      await trackPendingSend('r1', 'sent', 0, () => Promise.resolve({ delivered: true }))
    })
    expect(sessionStorage.length).toBe(0)
  })

  it('several deferred messages resumed as one joined turn all land', async () => {
    noteThreadSeq('r1', 5)
    const { result, rerender } = mount()
    await send('one')
    await send('two\n\nwith a paragraph')
    await send('three')
    rerender({ turns: [userTurn(9, 'one\n\ntwo\n\nwith a paragraph\n\nthree')], status: 'running' })
    expect(result.current).toEqual([])
  })

  it('hands a message the server records over to the server list, keeping the others', async () => {
    const { result, rerender } = mount()
    await send('held')
    await send('not recorded yet')
    rerender({ turns: [], status: 'running', server: [{ id: 'd1', text: 'held', imageCount: 0 }] })
    expect(result.current).toMatchObject([{ text: 'not recorded yet' }])
    // Gone for good: the server emptying its list must not bring the client copy back.
    rerender({ turns: [], status: 'running', server: [] })
    expect(result.current).toMatchObject([{ text: 'not recorded yet' }])
  })
})

describe('serverDeferredMessages', () => {
  it('reads a well-formed list and ignores an absent or malformed one', () => {
    expect(serverDeferredMessages({} as ApiRun)).toEqual([])
    expect(serverDeferredMessages({ deferredMessages: 'x' } as unknown as ApiRun)).toEqual([])
    expect(serverDeferredMessages({
      deferredMessages: [{ id: 'd1', text: 'held', imageCount: 2, createdAt: 'now' }, null, { id: 3 }],
    } as unknown as ApiRun)).toEqual([{ id: 'd1', text: 'held', imageCount: 2 }])
  })
})
