import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

const api = vi.hoisted(() => ({
  continueRun: vi.fn(async () => undefined),
  runs: [] as Array<{ projectId: string; id: string; status: string; lastActivityAt?: string }>,
  open: [] as unknown[],
  answer: vi.fn(async (key: string) => ({ key, closed: { reason: 'answered' } })),
}))
vi.mock('../pr-task-reuse', () => ({ continueExistingPrRun: api.continueRun }))
vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))
vi.mock('@/api/queries', async (load) => ({ ...(await load<object>()), useRunsIndex: () => ({ data: { runs: api.runs }, isPending: false }) }))
vi.mock('@/api/questions', async (load) => ({
  ...(await load<object>()),
  useQuestions: () => ({ data: { open: api.open, closed: [], counts: { live: 0, older: 0 }, olderAfterDays: 7 } }),
  answerQuestion: api.answer,
  settleQuestion: vi.fn(),
}))

import type { Decision } from './goal-reply'
import { GoalReplyLine } from './goal-reply-line'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  localStorage.clear()
  api.runs = [{ projectId: 'p', id: 'r1', status: 'done', lastActivityAt: '2026-12-01T09:00:00.000Z' }]
  api.open = []
  api.continueRun.mockClear()
  api.answer.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The user's "466 POST" card: publishes drafts it does not carry. */
const blind = {
  id: 'm1',
  seq: 1,
  at: '2026-12-03T08:00:00.000Z',
  kind: 'assistant',
  text: 'How should it go?',
  turn: 'chat',
  ask: {
    about: [{ task: 'p/r1' }, { pr: 466 }],
    questions: [{
      header: '466 POST',
      question: 'How should the re-review drafts go on PR 466?',
      options: [
        { label: 'Comment only, inline', description: 'Post the drafts word for word.' },
        { label: 'Approve with inline comments' },
        { label: "Don't post", description: 'Keep the drafts.' },
      ],
    }],
  },
} as unknown as Decision

function renderLine() {
  const onAnswerAsk = vi.fn(() => Promise.resolve())
  const onSkipAsk = vi.fn(() => Promise.resolve())
  const onSend = vi.fn(() => Promise.resolve())
  const elsewhere = vi.fn()
  const view = render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        {/* The rest of the view: a sidebar goal must stay reachable while the card waits. */}
        <button type="button" onClick={elsewhere}>Sidebar goal</button>
        <GoalReplyLine decision={blind} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={onAnswerAsk} onSkipAsk={onSkipAsk} onSend={onSend} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onAnswerAsk, onSkipAsk, onSend, elsewhere, view }
}

describe('a card asked without its drafts (#2616)', () => {
  it('never locks: nothing inert, the rest of the view clickable, the publishing picks absent', () => {
    const { elsewhere, view } = renderLine()
    expect(view.container.querySelector('[inert]')).toBeNull()
    expect(view.container.querySelector('[aria-disabled="true"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sidebar goal' }))
    expect(elsewhere).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: /Comment only/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Approve with inline/ })).toBeNull()
  })

  it('keeps Don’t post, your own words and Skip answerable', async () => {
    const { onAnswerAsk, onSkipAsk } = renderLine()
    fireEvent.click(screen.getByRole('button', { name: /Don't post/ }))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, expect.stringContaining("Don't post")))
    fireEvent.change(screen.getByPlaceholderText('Or answer in your own words…'), { target: { value: 'Hold it until Monday' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, 'Hold it until Monday'))
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    await waitFor(() => expect(onSkipAsk).toHaveBeenCalledWith(blind))
  })

  it('asks the task at once, and the pending line survives leaving and coming back', async () => {
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledWith('p', 'r1', expect.stringContaining('"preview" object')))
    await screen.findByText(/updates here when they arrive/)
    cleanup()
    // Back on the page: the task is working on it now.
    api.runs = [{ projectId: 'p', id: 'r1', status: 'running', lastActivityAt: new Date().toISOString() }]
    renderLine()
    expect(screen.getByText(/updates here when they arrive/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show drafts' })).toBeNull()
    expect(screen.getByRole('button', { name: /Don't post/ })).toBeTruthy()
  })

  it('a failed request says so and offers Ask again', async () => {
    api.continueRun.mockRejectedValueOnce(new Error('session closed'))
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
    expect(await screen.findByText(/session closed/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask again' })).toBeTruthy()
  })

  it('the task’s re-asked card takes its place; answering it closes the old card too', async () => {
    api.open = [{
      key: 'r:p:r1:q2',
      source: { kind: 'task', projectId: 'p', runId: 'r1', title: 'Re-review 466', status: 'waiting' },
      askedAt: '2026-12-03T08:10:00.000Z',
      older: false,
      questions: [{ header: '466 POST', question: 'Post these drafts on PR 466?', options: [{ label: 'Comment only' }, { label: "Don't post" }] }],
      preview: { summary: 'Two findings', items: [{ file: 'a.ts', line: 3, body: 'Check the null case' }] },
    }]
    const { onAnswerAsk } = renderLine()
    expect(screen.queryByText('Drafts not attached.')).toBeNull()
    expect(screen.getByText(/The drafts are here/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Comment only/ }))
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('r:p:r1:q2', expect.stringContaining('Comment only')))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, expect.stringContaining('[[task:p/r1]]')))
  })
})
