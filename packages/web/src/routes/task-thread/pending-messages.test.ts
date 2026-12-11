import type { ApiRun, RunUserMessage } from '@open-mercato/cezar-api-client'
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
  useHasSendingMessage,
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

const landed = (...args: Parameters<typeof landedPendingIds>) => new Set(landedPendingIds(...args).keys())

afterEach(() => {
  cleanup()
  resetPendingMessages()
  vi.useRealTimers()
})

describe('landedPendingIds', () => {
  it('a user turn above the baseline lands the message, whatever its text', () => {
    // The server may word it differently (a Continue's prompt), so seq — not text — decides.
    expect(landed([pending('a', 'hello', 10)], [userTurn(4, 'hello'), userTurn(12, 'hello\n\nextra')])).toEqual(new Set(['a']))
  })

  it('an older user turn with the same text does not land it', () => {
    expect(landed([pending('a', 'ok', 10)], [userTurn(4, 'ok'), agentTurn(11)])).toEqual(new Set())
  })

  it('claims user turns first-in first-out, one each', () => {
    const sent = [pending('a', 'one', 10), pending('b', 'two', 10)]
    expect(landed(sent, [userTurn(12, 'one')])).toEqual(new Set(['a']))
    expect(landed(sent, [userTurn(12, 'one'), userTurn(15, 'two')])).toEqual(new Set(['a', 'b']))
  })

  it('without a baseline, only an identical text lands it', () => {
    expect(landed([pending('a', 'hi')], [userTurn(3, 'other')])).toEqual(new Set())
    expect(landed([pending('a', ' hi ')], [userTurn(3, 'hi')])).toEqual(new Set(['a']))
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
  type Props = {
    turns: ThreadTurn[]; status: ApiRun['status']; server?: ServerDeferredMessage[]; lastSeq?: number
    indexed?: RunUserMessage[]; indexPending?: boolean
  }
  const mount = (initial: Partial<Props> = {}) =>
    renderHook(({ turns, status, server, lastSeq, indexed, indexPending }: Props) =>
      usePendingMessages('r1', turns, { status, server, lastSeq, indexed, indexPending }), {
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

  it('is retired at once when the run is cancelled', async () => {
    const { result, rerender } = mount()
    await send('held')
    rerender({ turns: [], status: 'cancelled' })
    expect(result.current).toEqual([])
    expect(sessionStorage.length).toBe(0)
  })

  it.each(['done', 'failed', 'review'] as const)('outlives a %s settle, which re-sends it, then expires', async (status) => {
    vi.useFakeTimers()
    const { result, rerender } = mount()
    await send('held')
    rerender({ turns: [], status })
    act(() => { vi.advanceTimersByTime(PENDING_ACCEPTED_TTL_MS - 1) })
    expect(result.current).toHaveLength(1)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current).toEqual([])
    expect(sessionStorage.length).toBe(0)
  })

  it('stops that expiry when the run is picked up again', async () => {
    vi.useFakeTimers()
    const { result, rerender } = mount()
    await send('held')
    rerender({ turns: [], status: 'done' })
    rerender({ turns: [], status: 'running' })
    act(() => { vi.advanceTimersByTime(PENDING_ACCEPTED_TTL_MS * 2) })
    expect(result.current).toHaveLength(1)
  })

  it('one user turn retires one bubble, however often the thread renders', async () => {
    noteThreadSeq('r1', 5)
    const { result, rerender } = mount()
    await send('one')
    await send('two')
    rerender({ turns: [userTurn(9, 'one')], status: 'running' })
    rerender({ turns: [userTurn(9, 'one'), agentTurn(10)], status: 'running' })
    expect(result.current).toMatchObject([{ text: 'two', baseline: 9 }])
    rerender({ turns: [userTurn(9, 'one'), userTurn(12, 'two')], status: 'running' })
    expect(result.current).toEqual([])
  })

  it('one single-message loss notice retires one bubble', async () => {
    noteThreadSeq('r1', 5)
    const { result, rerender } = mount()
    await send('one')
    await send('two')
    rerender({ turns: [noteTurn(5, 9, LOST)], status: 'running', lastSeq: 9 })
    rerender({ turns: [noteTurn(5, 9, LOST)], status: 'running', lastSeq: 10 })
    expect(result.current).toMatchObject([{ text: 'two' }])
  })

  it('ignores a different "could not be delivered" note', async () => {
    noteThreadSeq('r1', 5)
    const { result, rerender } = mount()
    await send('held')
    rerender({ turns: [noteTurn(5, 9, 'a message could not be delivered after preparing its context')], status: 'running' })
    expect(result.current).toHaveLength(1)
  })

  it('sent before any thread was seen: an older identical turn does not answer it', async () => {
    await send('continue')
    const old = userTurn(3, 'continue')
    old.userMessage!.ts = new Date(Date.now() - 3_600_000).toISOString()
    const { result, rerender } = mount({ turns: [old], lastSeq: 20 })
    expect(result.current).toMatchObject([{ text: 'continue', baseline: 20 }])
    rerender({ turns: [old, noteTurn(5, 21, LOST)], status: 'running', lastSeq: 21 })
    expect(result.current).toEqual([])
  })

  it('lands from the whole-run index when its turn is older than the loaded page', async () => {
    noteThreadSeq('r1', 5)
    const { result, rerender } = mount()
    await send('one')
    await send('two')
    rerender({ turns: [agentTurn(300)], status: 'running', lastSeq: 400, indexed: [
      { seq: 9, text: 'one\n\ntwo', images: 0, files: 0 },
    ] })
    expect(result.current).toEqual([])
  })

  it('a cut-off index preview still lands every message joined into that turn', async () => {
    noteThreadSeq('r1', 5)
    const long = 'x'.repeat(500)
    const { result, rerender } = mount()
    await send(long)
    await send('two')
    rerender({ turns: [], status: 'running', lastSeq: 40, indexed: [{ seq: 9, text: long.slice(0, 400), images: 0, files: 0 }] })
    expect(result.current).toEqual([])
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

  it('sent before any thread was seen: waits for the index before ruling older turns out', async () => {
    await send('held')
    const { result, rerender } = mount({ lastSeq: 400, indexPending: true })
    expect(result.current[0]?.baseline).toBeUndefined()
    rerender({ turns: [], status: 'running', lastSeq: 400, indexed: [{ seq: 9, text: 'held', images: 0, files: 0 }] })
    expect(result.current).toEqual([])
  })

  it('a cut-off preview does not retire a message it visibly does not hold', async () => {
    noteThreadSeq('r1', 5)
    const long = `first\n\n${'x'.repeat(500)}`
    const { result, rerender } = mount()
    await send('first')
    await send('something else')
    rerender({ turns: [], status: 'running', lastSeq: 40, indexed: [{ seq: 9, text: long.slice(0, 400), images: 0, files: 0 }] })
    expect(result.current).toMatchObject([{ text: 'something else' }])
  })

  it('an older server item does not stand in for a later send of the same text', async () => {
    const older = [{ id: 'd1', text: 'ok', imageCount: 0 }]
    const { result } = mount({ server: older })
    await send('ok')
    expect(result.current).toMatchObject([{ text: 'ok', serverBefore: ['d1'] }])
  })

  it('keeps the bubble until the thread has the turn, even if the index lists it first', async () => {
    noteThreadSeq('r1', 5)
    const { result, rerender } = mount()
    await send('held')
    rerender({ turns: [], status: 'running', lastSeq: 8, indexed: [{ seq: 9, text: 'held', images: 0, files: 0 }] })
    expect(result.current).toHaveLength(1)
  })

  it('hands over a held send that was not answered as deferred, never drawing it twice', async () => {
    const { result, rerender } = mount()
    await act(async () => {
      await trackPendingSend('r1', 'folded', 0, () => Promise.resolve({ continued: true }))
    })
    rerender({ turns: [], status: 'running', server: [{ id: 'd1', text: 'folded', imageCount: 0 }] })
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

describe('useHasSendingMessage', () => {
  afterEach(() => {
    resetPendingMessages()
  })

  it('is true only while a send is awaiting the server response', async () => {
    const { result } = renderHook(() => useHasSendingMessage('r1'))
    expect(result.current).toBe(false)

    let resolve!: (value: unknown) => void
    const promise = new Promise((r) => { resolve = r })
    let tracked!: Promise<unknown>
    act(() => {
      tracked = trackPendingSend('r1', 'hello', 0, () => promise)
    })
    expect(result.current).toBe(true)

    await act(async () => {
      resolve({ continued: true })
      await tracked
    })
    expect(result.current).toBe(false)
  })

  it('clears when the send fails', async () => {
    const { result } = renderHook(() => useHasSendingMessage('r1'))
    let reject!: (err: Error) => void
    const promise = new Promise((_r, j) => { reject = j })
    let tracked!: Promise<unknown>
    act(() => {
      tracked = trackPendingSend('r1', 'hello', 0, () => promise).catch(() => undefined)
    })
    expect(result.current).toBe(true)

    await act(async () => {
      reject(new Error('network'))
      await tracked
    })
    expect(result.current).toBe(false)
  })
})
