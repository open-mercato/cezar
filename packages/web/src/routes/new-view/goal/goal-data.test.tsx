import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { managerKeys, useManagerChat } from '@/api/managers'
import { actionMessage, userMessage } from '@/routes/manager/manager-fixtures'

const api = vi.hoisted(() => ({
  getGoalMessages: vi.fn(),
  sendGoalMessage: vi.fn(),
  decideManagerAction: vi.fn(),
}))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<object>()), getGoalMessages: api.getGoalMessages, sendGoalMessage: api.sendGoalMessage }))
vi.mock('@/api/managers', async (importOriginal) => ({ ...(await importOriginal<object>()), decideManagerAction: api.decideManagerAction }))

import { useGoalDecide, useGoalMessages, useSendGoalMessage } from './goal-data'

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return { client, wrapper }
}

describe('goal messages', () => {
  it('reads the messages out of the shared @/api/goals cache entry, which live events patch', async () => {
    const { client, wrapper } = setup()
    client.setDefaultOptions({ queries: { retry: false, staleTime: Infinity } })
    client.setQueryData(goalQueryKeys.messages('w1', 'g1'), { messages: [userMessage(1)], hasMore: false })
    const { result } = renderHook(() => useGoalMessages('w1', 'g1', true), { wrapper })
    await waitFor(() => expect(result.current.data).toEqual([userMessage(1)]))
  })

  it('reads nothing until the goal is known', () => {
    const { wrapper } = setup()
    const { result } = renderHook(() => useGoalMessages('w1', 'g1', false), { wrapper })
    expect(result.current.data).toBeUndefined()
    expect(result.current.fetchStatus).toBe('idle')
  })

  it('appends a sent message to the cached response', async () => {
    const { client, wrapper } = setup()
    client.setQueryData(goalQueryKeys.messages('w1', 'g1'), { messages: [userMessage(1)], hasMore: false })
    api.sendGoalMessage.mockResolvedValue({ message: userMessage(2, 'next') })
    api.getGoalMessages.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() => useSendGoalMessage('w1', 'g1'), { wrapper })
    await act(() => result.current.mutateAsync('next'))
    expect(client.getQueryData<{ messages: unknown[] }>(goalQueryKeys.messages('w1', 'g1'))?.messages).toEqual([userMessage(1), userMessage(2, 'next')])
  })

  it('sends an answer to one of the goal\'s questions with its ask id', async () => {
    const { wrapper } = setup()
    api.sendGoalMessage.mockResolvedValue({ message: userMessage(3, 'Scope: A') })
    api.getGoalMessages.mockReturnValue(new Promise(() => {}))
    const { result } = renderHook(() => useSendGoalMessage('w1', 'g1'), { wrapper })
    await act(() => result.current.mutateAsync({ text: 'Scope: A', askId: 'ask-1' }))
    expect(api.sendGoalMessage).toHaveBeenLastCalledWith('w1', 'g1', { text: 'Scope: A', askId: 'ask-1' })
    await act(() => result.current.mutateAsync('plain'))
    expect(api.sendGoalMessage).toHaveBeenLastCalledWith('w1', 'g1', { text: 'plain' })
  })
})

describe('useGoalDecide', () => {
  it('re-reads the goal chat, its tasks and the approvals after a decision, even a failed one', async () => {
    const { client, wrapper } = setup()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { result } = renderHook(() => useGoalDecide('w1', 'g1'), { wrapper })
    api.decideManagerAction.mockResolvedValueOnce({ ok: true })
    await expect(result.current('a1', 'approve')).resolves.toEqual({ ok: true })
    expect(api.decideManagerAction).toHaveBeenCalledWith('w1', 'a1', 'approve', undefined)
    const keys = invalidate.mock.calls.map(([filters]) => filters?.queryKey)
    expect(keys).toEqual(expect.arrayContaining([goalQueryKeys.messages('w1', 'g1'), goalQueryKeys.detail('w1', 'g1'), managerKeys.approvals('w1'), managerKeys.list, goalQueryKeys.list('w1')]))
    invalidate.mockClear()
    api.decideManagerAction.mockRejectedValueOnce(new Error('409'))
    await expect(result.current('a1', 'dismiss')).rejects.toThrow('409')
    expect(invalidate).toHaveBeenCalledTimes(5)
  })

  it('settles a merge card without the live stream: the workspace chat is re-read after the decision', async () => {
    const { client, wrapper } = setup()
    const settled = actionMessage(7, { status: 'done', result: 'Merged #12.' })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ messages: [settled], hasMore: false }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    onTestFinished(() => { vi.unstubAllGlobals() })
    client.setQueryData(managerKeys.messages('w1'), { pages: [{ messages: [actionMessage(7)], hasMore: false }], pageParams: [undefined] })
    api.decideManagerAction.mockResolvedValueOnce({ ok: true })
    const { result } = renderHook(() => ({ chat: useManagerChat('w1'), decide: useGoalDecide('w1', 'g1') }), { wrapper })
    expect(result.current.chat.messages[0]).toMatchObject({ id: 'a7', status: 'pending' })
    await act(() => result.current.decide('a7', 'approve', { mergeMethod: 'squash' }))
    await waitFor(() => expect(result.current.chat.messages[0]).toMatchObject({ id: 'a7', status: 'done', result: 'Merged #12.' }))
  })
})
