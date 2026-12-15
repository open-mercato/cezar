import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { ChatMessageLocation, ManagerMessage, ManagerMessagesResponse } from '@open-mercato/cezar-api-client'

import { goalQueryKeys } from '@/api/goals'

const api = vi.hoisted(() => ({
  getGoalMessages: vi.fn(),
  located: { data: undefined as ChatMessageLocation | undefined, isError: false },
}))

vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getGoalMessages: api.getGoalMessages,
  useChatMessageLocation: () => api.located,
}))

import { mergeOlderGoalMessages, useSeekGoalMessage } from './goal-message-seek'

const user = (id: string, seq: number): ManagerMessage => ({ id, seq, at: '2026-12-01T12:00:00.000Z', kind: 'user', text: `Message ${id}` })

describe('mergeOlderGoalMessages', () => {
  it('prepends an older page and stops when that page adds nothing', () => {
    const current: ManagerMessagesResponse = { messages: [user('new', 3)], hasMore: true }
    const older: ManagerMessagesResponse = { messages: [user('old', 1), user('new', 3)], hasMore: true }
    expect(mergeOlderGoalMessages(current, older)).toEqual({ messages: [user('old', 1), user('new', 3)], hasMore: true })
    expect(mergeOlderGoalMessages(current, { messages: [user('new', 3)], hasMore: true }).hasMore).toBe(false)
  })
})

describe('useSeekGoalMessage', () => {
  const page = (messages: ManagerMessage[], hasMore: boolean): ManagerMessagesResponse => ({ messages, hasMore })

  function mount(messageId: string, present: boolean, hasMore: boolean) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(goalQueryKeys.messages('ws', 'g1'), page(present ? [user(messageId, 2)] : [user('latest', 9)], hasMore))
    const Where = () => {
      useSeekGoalMessage({ managerId: 'ws', goalId: 'g1', messageId, present, hasMore })
      const location = useLocation()
      return <span data-slot="where">{`${location.pathname}${location.hash}`}</span>
    }
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<Where />} />
            <Route path="/ws/:workspaceId/chat" element={<span data-slot="landed">workspace</span>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return { client, ...view }
  }

  it('loads older goal pages until the message is in the thread', async () => {
    api.located.data = { message: user('old', 1), thread: { kind: 'goal', goalId: 'g1' } }
    api.located.isError = false
    api.getGoalMessages.mockResolvedValue(page([user('old', 1)], false))
    const { client } = mount('old', false, true)
    await waitFor(() => expect(api.getGoalMessages).toHaveBeenCalledWith('ws', 'g1', { before: 9 }))
    await waitFor(() => expect(client.getQueryData<ManagerMessagesResponse>(goalQueryKeys.messages('ws', 'g1'))?.messages.map((message) => message.id)).toEqual(['old', 'latest']))
    expect(document.querySelector('[data-slot="where"]')!.textContent).toBe('/ws/ws/goals/g1')
  })

  it('opens the workspace chat when the message is not in this goal', async () => {
    api.located.data = { message: user('ws-msg', 1), thread: { kind: 'workspace' } }
    api.located.isError = false
    api.getGoalMessages.mockClear()
    renderHook(() => useSeekGoalMessage({ managerId: 'ws', goalId: 'g1', messageId: 'ws-msg', present: false, hasMore: false }), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
            <Routes>
              <Route path="/ws/:workspaceId/goals/:goalId" element={<>{children}</>} />
              <Route path="/ws/:workspaceId/chat" element={<span data-slot="landed">workspace</span>} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      ),
    })
    await waitFor(() => expect(document.querySelector('[data-slot="landed"]')?.textContent).toBe('workspace'))
    expect(api.getGoalMessages).not.toHaveBeenCalled()
  })
})
