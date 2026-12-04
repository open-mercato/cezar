import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  PENDING_ACCEPTED_TTL_MS,
  addPendingMessage,
  landedPendingIds,
  noteThreadSeq,
  resetPendingMessages,
  trackPendingSend,
  usePendingMessages,
  type PendingMessage,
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
      await trackPendingSend('r1', 'held', 1, () => Promise.resolve({ deferred: true }))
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
