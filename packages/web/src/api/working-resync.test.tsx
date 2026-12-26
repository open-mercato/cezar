import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagerMessage, ManagerMessagesResponse } from '@open-mercato/cezar-api-client'

import { actionMessage, assistantMessage, userMessage } from '@/routes/manager/manager-fixtures'

import { goalQueryKeys, mergeGoalPage, useGoalMessages } from './goals'
import { applyManagerEvent, useWorkingResync, WORKING_RESYNC_MS } from './managers'
import { reconcileLive, resetManagerStreams, streamTick } from './manager-streams'

const thinking = assistantMessage(2, { text: '', streaming: true })
const reply = assistantMessage(2, { text: 'All set.', streaming: false })
const page = (messages: ManagerMessage[], hasMore = false): ManagerMessagesResponse => ({ messages, hasMore })
const setVisibility = (value: string) => Object.defineProperty(document, 'visibilityState', { value, configurable: true })

beforeEach(() => resetManagerStreams())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setVisibility('visible')
})

describe('useWorkingResync', () => {
  it('settles a thread whose end-of-turn event never came, only while visible, then stops', async () => {
    vi.useFakeTimers()
    let served = page([userMessage(1), thinking])
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(served), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(goalQueryKeys.messages('w1', 'g1'), served)
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => {
      const messages = useGoalMessages('w1', 'g1').data?.messages
      const working = Boolean(messages?.some((message) => message.kind === 'assistant' && message.streaming))
      useWorkingResync('w1', working, 'g1')
      return working
    }, { wrapper })
    expect(result.current).toBe(true)
    served = page([userMessage(1), reply])

    setVisibility('hidden')
    await act(() => vi.advanceTimersByTimeAsync(WORKING_RESYNC_MS * 2))
    expect(fetchMock).not.toHaveBeenCalled()

    setVisibility('visible')
    await act(() => vi.advanceTimersByTimeAsync(WORKING_RESYNC_MS + 100))
    expect(result.current).toBe(false)
    await act(() => vi.advanceTimersByTimeAsync(WORKING_RESYNC_MS * 4))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('mergeGoalPage', () => {
  it('keeps what the stream settled or added while the read was under way', () => {
    const client = new QueryClient()
    const key = goalQueryKeys.messages('w1', 'g1')
    client.setQueryData(key, page([userMessage(1), thinking]))
    const before = client.getQueryData<ManagerMessagesResponse>(key)
    const since = streamTick()
    for (const message of [reply, userMessage(3)]) {
      applyManagerEvent(client, 'manager-message', JSON.stringify({ managerId: 'w1', goalId: 'g1', message }))
    }
    const merged = mergeGoalPage('w1', before, client.getQueryData(key), page([userMessage(1), thinking]), since)
    expect(merged.messages).toEqual([userMessage(1), reply, userMessage(3)])
  })

  it('drops deleted rows, keeps older loaded pages, and starts over past a gap', () => {
    const cached = page([userMessage(1), userMessage(5), userMessage(6)])
    const next = assistantMessage(7, { text: '', streaming: true })
    expect(mergeGoalPage('w1', cached, cached, page([userMessage(5), next], true), streamTick()))
      .toEqual({ messages: [userMessage(1), userMessage(5), next], hasMore: false })
    expect(mergeGoalPage('w1', cached, cached, page([userMessage(90)], true), streamTick()))
      .toEqual({ messages: [userMessage(90)], hasMore: true })
  })

  describe('with an older completion card pinned ahead of the page', () => {
    const card = actionMessage(5, { action: { type: 'complete-goal', goalTitle: 'Sample goal', evidence: {} as never } })
    const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, at) => userMessage(from + at))
    const seqs = (merged: ManagerMessagesResponse) => merged.messages.map((row) => row.seq)
    const cached = page([...rows(1, 4), card, ...rows(6, 60)])

    it('keeps the loaded rows between the card and the page', () => {
      const merged = mergeGoalPage('w1', cached, cached, page([card, ...rows(11, 60)], true), streamTick())
      expect(seqs(merged)).toEqual(cached.messages.map((row) => row.seq))
      expect(merged.hasMore).toBe(false)
    })

    it('does not take the card for a row that joins the page to the cache', () => {
      const fresh = page([card, ...rows(90, 95)], true)
      expect(mergeGoalPage('w1', cached, cached, fresh, streamTick())).toEqual(fresh)
    })

    it('drops a cached pending card the route no longer pins', () => {
      const merged = mergeGoalPage('w1', cached, cached, page(rows(11, 60), true), streamTick())
      expect(seqs(merged)).toEqual([1, 2, 3, 4, ...rows(6, 60).map((row) => row.seq)])
    })
  })
})

describe('a goal read that races the end of the turn', () => {
  it('keeps the settled reply when the page read before it lands after it', async () => {
    let land!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { land = resolve }))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    const key = goalQueryKeys.messages('w1', 'g1')
    client.setQueryData(key, page([userMessage(1), thinking]))
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useGoalMessages('w1', 'g1'), { wrapper })
    let read!: Promise<unknown>
    act(() => { read = result.current.refetch() })
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    act(() => applyManagerEvent(client, 'manager-message', JSON.stringify({ managerId: 'w1', goalId: 'g1', message: reply })))
    await act(async () => {
      land(new Response(JSON.stringify(page([userMessage(1), thinking])), { headers: { 'content-type': 'application/json' } }))
      await read
    })
    expect(client.getQueryData<ManagerMessagesResponse>(key)?.messages).toEqual([userMessage(1), reply])
  })

  it('trusts a read that began after the settle: the reply was reopened', () => {
    const before = streamTick()
    applyManagerEvent(new QueryClient(), 'manager-message', JSON.stringify({ managerId: 'w1', goalId: 'g1', message: reply }))
    expect(reconcileLive('w1', thinking, before)).toEqual(reply)
    expect(reconcileLive('w1', thinking, streamTick())).toEqual(thinking)
  })
})
