// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagerMessage, ManagerMessagesResponse, ManagerSummary } from '@open-mercato/cezar-api-client'

import { applyManagerEvent, managerKeys } from '@/api/managers'
import { beginOutboxSend, managerThreadKey, resetManagerOutbox } from '@/api/manager-outbox'
import { forgetWorkspaceDrafts } from '@/lib/chat-drafts'
import { OptimisticUserMessageRow } from '@/routes/manager/manager-message'

const api = vi.hoisted(() => ({
  send: vi.fn(),
  decide: vi.fn(async () => ({ ok: true as const })),
  refresh: vi.fn(async () => undefined),
}))

vi.mock('@/api/managers', async () => {
  const actual = await vi.importActual<typeof import('@/api/managers')>('@/api/managers')
  return {
    ...actual,
    decideManagerAction: api.decide,
    sendManagerMessage: api.send,
    refreshManagerChat: api.refresh,
  }
})
vi.mock('@/api/goals', async () => {
  const actual = await vi.importActual<typeof import('@/api/goals')>('@/api/goals')
  return { ...actual, useGoals: () => ({ data: { goals: [] } }) }
})
vi.mock('@/components/chat/chat-reference-scope', async () => {
  const actual = await vi.importActual<typeof import('@/components/chat/chat-reference-scope')>('@/components/chat/chat-reference-scope')
  return { ...actual, useChatProjects: () => [] }
})
vi.mock('@/api/queries', async () => {
  const actual = await vi.importActual<typeof import('@/api/queries')>('@/api/queries')
  return { ...actual, useSkills: () => ({ data: { skills: [] } }), useUiState: () => ({ data: {} }) }
})
vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))

import { WorkspaceChat } from './workspace-chat'

const WORKSPACE: ManagerSummary = {
  id: 'delivery',
  name: 'Delivery',
  avatar: 0,
  instructions: 'Ship safely.',
  projects: 'all',
  connectedProjectIds: ['shop'],
  cronMinutes: 15,
  followUp: true,
  notify: false,
  jobs: [],
  createdAt: '2026-12-17T08:00:00.000Z',
  updatedAt: '2026-12-17T08:00:00.000Z',
  status: 'idle',
  unread: 0,
  important: 0,
  pendingActions: 0,
  pendingQuestions: 0,
  costUsd: 0,
  followedTasks: [],
}

function seedChat(client: QueryClient, messages: ManagerMessage[]) {
  const pages: InfiniteData<ManagerMessagesResponse, number | undefined> = {
    pages: [{ messages, hasMore: false }],
    pageParams: [undefined],
  }
  client.setQueryData(managerKeys.messages(WORKSPACE.id), pages)
}

function renderWorkspaceChat(initialMessages: ManagerMessage[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  seedChat(client, initialMessages)
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WorkspaceChat workspace={WORKSPACE} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { client, view }
}

describe('instant chat send', () => {
  beforeEach(() => {
    forgetWorkspaceDrafts(WORKSPACE.id)
    resetManagerOutbox()
    api.send.mockReset()
  })

  afterEach(() => {
    cleanup()
    forgetWorkspaceDrafts(WORKSPACE.id)
    resetManagerOutbox()
  })

  it('renders the message optimistically with Sending… and clears the composer before the server responds', async () => {
    let resolveSend!: (val: unknown) => void
    api.send.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve }))

    renderWorkspaceChat()
    const textarea = screen.getByLabelText<HTMLTextAreaElement>('Tell the workspace what you need')
    fireEvent.change(textarea, { target: { value: 'Ship the hotfix' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    // Appears immediately while the POST is still in flight, and composer is cleared.
    await waitFor(() => expect(document.querySelector('[data-slot="manager-user-bubble"]')?.textContent).toContain('Ship the hotfix'))
    expect(textarea.value).toBe('')
    expect(document.querySelector('[data-slot="manager-user-status"]')?.textContent).toBe('Sending…')
    expect(document.querySelectorAll('[data-slot="manager-user-bubble"]')).toHaveLength(1)

    const sentClientId = api.send.mock.calls[0]?.[4]?.idempotencyKey as string
    expect(sentClientId).toBeTruthy()

    await act(async () => {
      resolveSend({
        ok: true,
        attachments: 0,
        messageId: 'srv-1',
        message: { id: 'srv-1', seq: 1, at: '2026-12-17T10:00:00.000Z', kind: 'user', text: 'Ship the hotfix', clientId: sentClientId },
      })
    })

    await waitFor(() => expect(document.querySelector('[data-slot="manager-user-status"]')).toBeNull())
    expect(document.querySelectorAll('[data-slot="manager-user-bubble"]')).toHaveLength(1)
    expect(screen.getByText('Ship the hotfix')).toBeTruthy()
  })

  it('reconciles via SSE manager-message and HTTP response without duplicating', async () => {
    let resolveSend!: (val: unknown) => void
    api.send.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve }))

    const { client } = renderWorkspaceChat()
    const textarea = screen.getByLabelText<HTMLTextAreaElement>('Tell the workspace what you need')
    fireEvent.change(textarea, { target: { value: 'Check CI status' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(screen.getByText('Check CI status')).toBeTruthy())
    const clientId = api.send.mock.calls[0]?.[4]?.idempotencyKey as string
    const serverMessage: ManagerMessage = {
      id: 'srv-2',
      seq: 2,
      at: '2026-12-17T10:01:00.000Z',
      kind: 'user',
      text: 'Check CI status',
      clientId,
    }

    // SSE arrives first (before HTTP POST resolves)
    act(() => {
      applyManagerEvent(client, 'manager-message', JSON.stringify({ managerId: WORKSPACE.id, message: serverMessage }))
    })
    await waitFor(() => expect(document.querySelector('[data-slot="manager-user-status"]')).toBeNull())
    expect(document.querySelectorAll('[data-slot="manager-user-bubble"]')).toHaveLength(1)

    // Then HTTP POST resolves with the same message — still exactly one bubble
    await act(async () => {
      resolveSend({ ok: true, attachments: 0, messageId: 'srv-2', message: serverMessage })
    })
    expect(document.querySelectorAll('[data-slot="manager-user-bubble"]')).toHaveLength(1)
  })

  it('marks failed sends as Not sent with Retry and resends with the same idempotencyKey', async () => {
    api.send
      .mockRejectedValueOnce(new Error('network offline'))
      .mockImplementationOnce(async (_id, text, _imgs, _askId, opts) => ({
        ok: true,
        attachments: 0,
        messageId: 'srv-3',
        message: { id: 'srv-3', seq: 3, at: '2026-12-17T10:02:00.000Z', kind: 'user', text, clientId: opts?.idempotencyKey },
      }))

    renderWorkspaceChat()
    const textarea = screen.getByLabelText<HTMLTextAreaElement>('Tell the workspace what you need')
    fireEvent.change(textarea, { target: { value: 'Retry this message' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(screen.getByText('Not sent')).toBeTruthy())
    expect(document.querySelector('[data-slot="manager-user-bubble"]')?.textContent).toContain('Retry this message')
    // Draft is also kept in the composer so nothing is lost.
    expect(textarea.value).toBe('Retry this message')

    const firstKey = api.send.mock.calls[0]?.[4]?.idempotencyKey as string
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.queryByText('Not sent')).toBeNull())
    expect(api.send).toHaveBeenCalledTimes(2)
    expect(api.send.mock.calls[1]?.[4]?.idempotencyKey).toBe(firstKey)
    expect(document.querySelectorAll('[data-slot="manager-user-bubble"]')).toHaveLength(1)
  })

  it('re-sending a failed draft from the composer reuses the same clientId without duplicating the bubble', async () => {
    api.send
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async (_id, text, _imgs, _askId, opts) => ({
        ok: true,
        attachments: 0,
        messageId: 'srv-4',
        message: { id: 'srv-4', seq: 4, at: '2026-12-17T10:03:00.000Z', kind: 'user', text, clientId: opts?.idempotencyKey },
      }))

    renderWorkspaceChat()
    const textarea = screen.getByLabelText<HTMLTextAreaElement>('Tell the workspace what you need')
    fireEvent.change(textarea, { target: { value: 'Same draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(screen.getByText('Not sent')).toBeTruthy())
    const firstKey = api.send.mock.calls[0]?.[4]?.idempotencyKey as string

    // User clicks Send again on the restored composer draft instead of clicking Retry
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(screen.queryByText('Not sent')).toBeNull())
    expect(api.send).toHaveBeenCalledTimes(2)
    expect(api.send.mock.calls[1]?.[4]?.idempotencyKey).toBe(firstKey)
    expect(document.querySelectorAll('[data-slot="manager-user-bubble"]')).toHaveLength(1)
  })

  it('keeps attachments visible in the optimistic bubble while sending', () => {
    const threadKey = managerThreadKey(WORKSPACE.id)
    const clientId = beginOutboxSend(threadKey, {
      text: 'See attached',
      attachments: [
        { name: 'shot.png', mediaType: 'image/png', previewUrl: 'data:image/png;base64,AAAA' },
        { name: 'notes.pdf', mediaType: 'application/pdf' },
      ],
      retry: async () => undefined,
    })
    render(
      <OptimisticUserMessageRow
        entry={{
          clientId,
          threadKey,
          text: 'See attached',
          attachments: [
            { name: 'shot.png', mediaType: 'image/png', previewUrl: 'data:image/png;base64,AAAA' },
            { name: 'notes.pdf', mediaType: 'application/pdf' },
          ],
          at: '2026-12-17T10:04:00.000Z',
          status: 'sending',
          retry: async () => undefined,
        }}
      />,
    )
    expect(screen.getByText('See attached')).toBeTruthy()
    expect(screen.getByAltText('shot.png')).toBeTruthy()
    expect(screen.getByText('notes.pdf')).toBeTruthy()
    expect(screen.getByText('Sending…')).toBeTruthy()
  })

  it('shows a quiet Queued hint on a sent message while an earlier assistant reply is streaming', () => {
    renderWorkspaceChat([
      { id: 'a1', seq: 1, at: '2026-12-17T10:00:00.000Z', kind: 'assistant', turn: 'chat', text: 'Working on it…', streaming: true, commands: [] },
      { id: 'u2', seq: 2, at: '2026-12-17T10:00:05.000Z', kind: 'user', text: 'Also check tests' },
    ])
    expect(screen.getByText('Also check tests')).toBeTruthy()
    expect(screen.getByText('Queued')).toBeTruthy()
  })
})
