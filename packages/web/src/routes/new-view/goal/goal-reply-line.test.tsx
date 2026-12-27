import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/client'
import { createQueryClient } from '@/api/query-client'
import { REVIEW_DRAFTS_CHANGED, REVIEW_DRAFTS_MISSING } from '@open-mercato/cezar-api-client'

const api = vi.hoisted(() => ({
  continueRun: vi.fn(async () => undefined),
  runs: [] as Array<{ projectId: string; id: string; status: string; lastActivityAt?: string }>,
  open: [] as unknown[],
  closed: [] as unknown[],
  goalMessages: [] as unknown[],
  answer: vi.fn(async (key: string) => ({ key, closed: { reason: 'answered' } })),
  markAnswering: vi.fn(),
  goalReceipt: vi.fn(async (_client: unknown, _workspaceId: string, _goalId: string, messageId: string) => ({
    message: { id: messageId, seq: 1, at: '2026-12-04T00:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [] },
  })),
  managerReceipt: vi.fn(async (_client: unknown, _managerId: string, messageId: string) => ({
    message: { id: messageId, seq: 1, at: '2026-12-04T00:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [] },
  })),
}))
vi.mock('../pr-task-reuse', () => ({ continueExistingPrRun: api.continueRun }))
vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))
const { toast } = await import('@/components/ui/toaster')
vi.mock('@/api/new-view-runs', async (load) => ({
  ...(await load<object>()),
  useRunReference: (projectId?: string, runId?: string) => ({
    data: projectId && runId ? { runs: api.runs.filter((run) => run.projectId === projectId && run.id === runId) } : undefined,
  }),
}))
vi.mock('@/api/questions', async (load) => ({
  ...(await load<object>()),
  useQuestions: () => ({ data: { open: api.open, closed: api.closed, counts: { live: 0, older: 0 }, olderAfterDays: 7 } }),
  answerQuestion: api.answer,
  settleQuestion: vi.fn(),
  markAnswering: api.markAnswering,
}))
vi.mock('@/api/goals', async (load) => ({
  ...(await load<object>()),
  updateGoalReviewReceipt: api.goalReceipt,
  useGoalMessages: () => ({ data: { messages: api.goalMessages, hasMore: false } }),
}))
vi.mock('@/api/managers', async (load) => ({
  ...(await load<object>()),
  updateManagerReviewReceipt: api.managerReceipt,
}))

import { selectGoalDecisions, type Decision } from './goal-reply'
import { GoalScopeContext } from './goal-panel'
import { cardReplyAccepts, GoalReplyLine, replyPlaceholder } from './goal-reply-line'
import { isRereviewingAskId } from '@/routes/task-thread/publish-revise'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  localStorage.clear()
  api.runs = [{ projectId: 'p', id: 'r1', status: 'done', lastActivityAt: '2026-12-01T09:00:00.000Z' }]
  api.open = []
  api.closed = []
  api.goalMessages = []
  api.continueRun.mockClear()
  api.answer.mockClear()
  api.goalReceipt.mockClear()
  api.managerReceipt.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.removeItem('cez-last-merge-method')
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

function renderLine(decision: Decision = blind, onDecide = vi.fn(() => Promise.resolve()), seed?: (client: ReturnType<typeof createQueryClient>) => void) {
  const onAnswerAsk = vi.fn(() => Promise.resolve())
  const onSkipAsk = vi.fn(() => Promise.resolve())
  const onSend = vi.fn(() => Promise.resolve())
  const elsewhere = vi.fn()
  const client = createQueryClient()
  seed?.(client)
  const element = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {/* The rest of the view: a sidebar goal must stay reachable while the card waits. */}
        <button type="button" onClick={elsewhere}>Sidebar goal</button>
        <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
          <GoalReplyLine decision={decision} position={1} total={1} tasks={[]} ownerId="ws" onDecide={onDecide} onAnswerSplit={vi.fn()} onAnswerAsk={onAnswerAsk} onSkipAsk={onSkipAsk} onSend={onSend} />
        </GoalScopeContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(element())
  return { onAnswerAsk, onSkipAsk, onSend, onDecide, elsewhere, view, rerender: (next = decision) => {
    decision = next
    view.rerender(element())
  } }
}

describe('a card asked without its drafts (#2616)', () => {
  it('folds the details under a question that offers nothing to pick', () => {
    renderLine({ ...blind, id: 'm-details', ask: { about: [{ task: 'p/r1' }, { pr: 466 }], questions: [{
      header: '466 POST', question: 'Post the\ndrafts?\n---\nTwo sample comments.', options: [{ label: 'Post them' }],
    }] } } as unknown as Decision)
    expect(document.querySelector('[data-slot="goal-blind-question"]')?.textContent).toBe('Post the drafts?')
    const details = document.querySelector<HTMLDetailsElement>('[data-slot="ask-details"]')!
    expect(details.open).toBe(false)
    expect(details.querySelector('p')?.textContent).toBe('Two sample comments.')
  })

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
    fireEvent.click(screen.getByRole('button', { name: 'Ask the task to resend' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledWith('p', 'r1', expect.stringContaining('"preview" object')))
    await screen.findByText(/updates here when they arrive/)
    cleanup()
    // Back on the page: the task is working on it now.
    api.runs = [{ projectId: 'p', id: 'r1', status: 'running', lastActivityAt: new Date().toISOString() }]
    renderLine()
    expect(screen.getByText(/updates here when they arrive/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask the task to resend' })).toBeNull()
    expect(screen.getByRole('button', { name: /Don't post/ })).toBeTruthy()
  })

  it('held after the round trip closed it, the drafts show in place and answering them closes nothing twice', async () => {
    localStorage.setItem('cez:drafts-asked:m1', '2026-12-03T08:05:00.000Z')
    api.open = [{
      key: 'r:p:r1:q2',
      source: { kind: 'task', projectId: 'p', runId: 'r1', title: 'Re-review 466', status: 'waiting' },
      askedAt: '2026-12-03T08:10:00.000Z',
      older: false,
      questions: [{ header: '466 POST', question: 'Post these drafts on PR 466?', options: [{ label: 'Comment only' }, { label: "Don't post" }] }],
      preview: { summary: 'Two findings', items: [{ file: 'a.ts', line: 3, body: 'Check the null case' }] },
    }]
    const held = { ...blind, askClosed: { reason: 'replaced', at: '2026-12-03T08:10:00.000Z' } } as unknown as Decision
    const { onAnswerAsk, onSkipAsk } = renderLine(held)
    expect(screen.getByText(/The drafts are here/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('r:p:r1:q2', expect.stringContaining('Post selected')))
    await waitFor(() => expect(localStorage.getItem('cez:drafts-asked:m1')).toBeNull())
    expect(onAnswerAsk).not.toHaveBeenCalled()
    expect(onSkipAsk).not.toHaveBeenCalled()
  })

  it('a failed request says so and offers another explicit resend', async () => {
    api.continueRun.mockRejectedValueOnce(new Error('session closed'))
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Ask the task to resend' }))
    expect(await screen.findByText(/session closed/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask the task to resend' })).toBeTruthy()
    expect(localStorage.getItem('cez:drafts-asked:m1')).toBeNull()
  })

  it('the task’s re-asked card takes its place; answering it closes the old card too', async () => {
    localStorage.setItem('cez:drafts-asked:m1', '2026-12-03T08:05:00.000Z')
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
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('r:p:r1:q2', expect.stringContaining('Post selected')))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, expect.stringContaining('[[task:p/r1]]')))
  })
})

describe('drafts cezar already has', () => {
  it('shows an earlier card’s drafts at once, every item tickable, with no click or round trip', async () => {
    // Asked before this card: not the re-asked answer, but the same task's drafts.
    api.open = [{
      key: 'r:p:r1:q1',
      source: { kind: 'task', projectId: 'p', runId: 'r1', title: 'Re-review 466', status: 'waiting' },
      askedAt: '2026-12-03T07:00:00.000Z',
      older: false,
      questions: [{ header: '466 POST', question: 'Post these?', options: [{ label: 'Yes' }, { label: 'No' }] }],
      preview: { summary: 'Two findings', items: [{ file: 'a.ts', line: 3, body: 'Check the null case', severity: 'nit' }, { body: 'Second' }] },
    }]
    const { onAnswerAsk } = renderLine()
    expect(await screen.findByText('Two findings')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show drafts' })).toBeNull()
    expect(api.continueRun).not.toHaveBeenCalled()
    expect(screen.queryByText('Drafts not attached.')).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, expect.stringContaining('Post items: 1, 2')))
  })
})

describe('a card that names its task only in the text', () => {
  it('borrows no task’s drafts and frames the fallback around the PR, never as an issue', async () => {
    const questions = [{ header: '466 POST', question: 'Post the drafts from [[task:p/r1]]?', options: [{ label: 'Post' }, { label: 'Don’t post' }] }]
    const textOnly = { ...blind, id: 'm-text', ask: { about: [{ pr: 466 }], questions } } as Decision
    api.open = [{
      key: 'r:p:r1:q1', source: { kind: 'task', projectId: 'p', runId: 'r1', title: 'Review', status: 'waiting' },
      askedAt: '2026-12-03T07:00:00.000Z', older: false, questions,
      preview: { summary: 'Two findings', items: [{ body: 'First' }] },
    }]
    renderLine(textOnly)
    expect(await screen.findByText('Drafts not attached.')).toBeTruthy()
    expect(screen.queryByText('Two findings')).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask for a review' })).toBeTruthy()
    expect(screen.getByText(/No review drafts are attached for pull request 466/)).toBeTruthy()
    expect(screen.queryByText(/#466/)).toBeNull()
    // The card's own header, so the answer "466 POST: Don’t post" matches the card.
    expect(screen.getByText('466 POST')).toBeTruthy()
  })

  it('asks which review, not for a new one, when the drafts lookup gave up', async () => {
    const questions = [{ header: '466 POST', question: 'Post the drafts from [[task:p/r1]]?', options: [{ label: 'Post' }, { label: 'Don’t post' }] }]
    const { onSend } = renderLine({ ...blind, id: 'm-ambiguous', ask: { about: [{ pr: 466 }], questions, draftsLookup: 'ambiguous' } } as Decision)
    expect(await screen.findByText(/can’t tell which review’s drafts this card means/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask which review' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(expect.stringContaining('could not tell which review')))
    expect(onSend).not.toHaveBeenCalledWith(expect.stringContaining('No review drafts exist'))
  })

  it('asks for a review once and waits for it', async () => {
    const questions = [{ header: '466 POST', question: 'Post the drafts from [[task:p/r1]]?', options: [{ label: 'Post' }, { label: 'Don’t post' }] }]
    let finish: (() => void) | undefined
    const { onSend } = renderLine({ ...blind, id: 'm-ask', ask: { about: [{ pr: 466 }], questions } } as Decision)
    onSend.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
    const button = await screen.findByRole('button', { name: 'Ask for a review' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(onSend).toHaveBeenCalledOnce()
    expect(await screen.findByText(/Waiting for drafts from the manager/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask for a review' })).toBeNull()
    finish?.()
  })

  it('gives the button back and shows the error when asking for a review fails', async () => {
    const questions = [{ header: '466 POST', question: 'Post the drafts from [[task:p/r1]]?', options: [{ label: 'Post' }, { label: 'Don’t post' }] }]
    const { onSend } = renderLine({ ...blind, id: 'm-fail', ask: { about: [{ pr: 466 }], questions } } as Decision)
    onSend.mockImplementation(() => Promise.reject(new Error('The manager is offline.')))
    fireEvent.click(await screen.findByRole('button', { name: 'Ask for a review' }))
    await waitFor(() => expect(vi.mocked(toast)).toHaveBeenCalledWith('The manager is offline.', { tone: 'danger' }))
    expect(await screen.findByRole('button', { name: 'Ask for a review' })).toBeTruthy()
    expect(screen.queryByText(/Waiting for drafts from the manager/)).toBeNull()
  })
})

describe('resending and displaying drafts', () => {
  const card = {
    id: 'publish-widget', seq: 1, at: '2025-01-01T10:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
    ask: {
      about: [{ task: 'acme/widget-review', ask: 'review' }, { pr: 1234 }],
      questions: [{ header: 'Publish', question: 'Post the widget review drafts?', options: [{ label: 'Post' }, { label: "Don't post" }] }],
    },
  } satisfies Decision
  const other: Decision = { ...card, id: 'another-question', seq: 2, at: '2025-01-01T10:01:00.000Z', ask: {
    questions: [{ header: 'Scope', question: 'Which widget size?', options: [{ label: 'Small' }, { label: 'Large' }] }],
  } }
  const taskDrafts = () => ({
    key: 'r:acme:widget-review:replacement',
    source: { kind: 'task', projectId: 'acme', runId: 'widget-review', title: 'Review widgets', status: 'waiting' },
    askedAt: new Date().toISOString(), older: false, questions: card.ask.questions,
    preview: { summary: 'Widget review draft', items: [{ file: 'widget.ts', line: 12, body: 'Handle an empty widget list.' }] },
  })
  const originalDraft = () => ({
    ...taskDrafts(), key: 'r:acme:widget-review:review', cardId: 'review', askedAt: card.at,
  })
  const heldCard = (): Decision => ({ ...card, askClosed: { reason: 'replaced', at: new Date().toISOString() } })
  const current = (decision: Decision) => selectGoalDecisions([], [decision, other], [], 'card')[0]!
  const marker = 'cez:drafts-asked:publish-widget'

  it('displays a known preview on the same card at once, without sending or answering', async () => {
    api.open = [originalDraft()]
    const { onAnswerAsk, onSkipAsk, onSend, view } = renderLine(current(card))
    expect(await screen.findByText('Widget review draft')).toBeTruthy()
    expect(screen.queryByText('Drafts not attached.')).toBeNull()
    expect(view.container.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe(card.id)
    expect(screen.queryByRole('button', { name: 'Ask the task to resend' })).toBeNull()
    expect(localStorage.getItem(marker)).toBeNull()
    for (const send of [onAnswerAsk, onSkipAsk, onSend, api.continueRun, api.answer]) expect(send).not.toHaveBeenCalled()
  })

  it('explicit resend holds the relayed card if it closes before the request returns and shows the replacement there', async () => {
    let finishRequest: (() => void) | undefined
    api.continueRun.mockImplementationOnce(() => new Promise<undefined>((resolve) => { finishRequest = () => resolve(undefined) }))
    const { onAnswerAsk, onSkipAsk, onSend, view, rerender } = renderLine(current(card))
    expect(screen.queryByRole('button', { name: 'Show drafts' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ask the task to resend' }))
    try {
      expect(api.continueRun).toHaveBeenCalledExactlyOnceWith('acme', 'widget-review', expect.stringContaining('reuse the drafts'))
      const held = heldCard()
      expect(current(held).id).toBe(card.id)
      rerender(current(held))
      expect(view.container.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe(card.id)
      expect(screen.getByText(/updates here when they arrive/)).toBeTruthy()
      const replacement = taskDrafts()
      api.closed = [{ ...originalDraft(), closed: { reason: 'replaced', at: replacement.askedAt, replacedByRequestId: 'replacement' } }]
      api.open = [replacement]
      rerender(current(held))
      expect(await screen.findByText('Widget review draft')).toBeTruthy()
      expect(view.container.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe(card.id)
      for (const send of [onAnswerAsk, onSkipAsk, onSend, api.answer]) expect(send).not.toHaveBeenCalled()
    } finally {
      finishRequest?.()
    }
  })

  it.each([{ choice: 'own words', answer: 'Hold this until Tuesday.' }, { choice: "Don't post", answer: "Don't post" }])('delivers $choice while a held card waits for the task', async ({ choice, answer }) => {
    localStorage.setItem(marker, new Date().toISOString())
    const { onAnswerAsk, onSkipAsk, onSend } = renderLine(current(heldCard()))
    if (choice === 'own words') {
      fireEvent.change(screen.getByRole('textbox', { name: 'Answer: Needs your answer' }), { target: { value: answer } })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    } else {
      fireEvent.click(screen.getByRole('button', { name: /Don't post/ }))
    }
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledExactlyOnceWith('acme', 'widget-review', expect.stringContaining(answer)))
    await waitFor(() => expect(localStorage.getItem(marker)).toBeNull())
    for (const send of [onAnswerAsk, onSkipAsk, onSend, api.answer]) expect(send).not.toHaveBeenCalled()
  })

  it('Skip calls navigation and keeps a held card in the stack without answering or clearing it', async () => {
    const mark = new Date().toISOString()
    localStorage.setItem(marker, mark)
    const decision = current(heldCard())
    const { onAnswerAsk, onSkipAsk, onSend } = renderLine(decision)
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    await waitFor(() => expect(onSkipAsk).toHaveBeenCalledExactlyOnceWith(decision))
    expect(localStorage.getItem(marker)).toBe(mark)
    expect(current(decision).id).toBe(card.id)
    for (const send of [onAnswerAsk, onSend, api.answer, api.continueRun]) expect(send).not.toHaveBeenCalled()
  })
})

describe('a publish-review card with its preview (PR 4242)', () => {
  const reviewed = {
    ...blind,
    id: 'm4242',
    ask: {
      id: 'pr-4242-final-post',
      about: [{ pr: 4242 }],
      preview: {
        summary: 'APPROVE on 4242, with up to 3 non-blocking inline comments and no body text',
        recommendation: { state: 'approve', reason: 'All five earlier points are fixed.' },
        prUrl: 'https://github.com/acme/shop/pull/4242',
        items: [
          { file: 'src/WidgetRoute.php', line: 249, severity: 'non-blocking', body: 'Every `WidgetError` becomes a 400.' },
          { file: 'src/widget.json', line: 1339, severity: 'non-blocking', body: 'Consider `widget-expired`.' },
          { file: 'src/widget.json', line: 1364, severity: 'nit', body: 'Use `"const": "widget_confirm"`.' },
        ],
      },
      questions: [{
        header: '4242 post',
        question: 'Approve [[pr:shop/4242]] with which inline comments (no body text)?',
        options: [{ label: 'Approve with A, B, C (recommended)' }, { label: 'Approve, no comments' }, { label: "Don't post" }],
      }],
    },
  } as unknown as Decision

  it('shows the summary, the recommended state picked, each item with file:line and severity, tickable, and the PR link', () => {
    const { view } = renderLine(reviewed)
    expect(screen.queryByText('Drafts not attached.')).toBeNull()
    expect(screen.getByText(/APPROVE on 4242/)).toBeTruthy()
    // The switcher starts on the recommended state; no banner repeats it.
    expect(screen.getByRole('radio', { name: 'Approve' }).getAttribute('aria-checked')).toBe('true')
    expect(view.container.querySelector('[data-slot="ask-preview-recommendation"]')).toBeNull()
    const where = [...view.container.querySelectorAll('[data-slot="ask-preview-where"]')].map((node) => node.textContent)
    expect(where).toEqual(['src/WidgetRoute.php:249', 'src/widget.json:1339', 'src/widget.json:1364'])
    expect([...view.container.querySelectorAll('[data-slot="ask-preview-severity"]')].map((node) => node.textContent)).toEqual(['non-blocking', 'non-blocking', 'nit'])
    expect(screen.getAllByRole('checkbox', { name: 'Post' })).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    expect(screen.getByRole('link', { name: /PR diff/ }).getAttribute('href')).toBe('https://github.com/acme/shop/pull/4242/files')
  })
})

describe('revising a publish card in the reply box', () => {
  const drafts = {
    summary: 'Two findings',
    recommendation: { state: 'comment', reason: 'Nothing blocks.' },
    items: [{ file: 'a.ts', line: 3, body: 'Check the null case', severity: 'important' }, { file: 'b.ts', line: 9, body: 'Rename x', severity: 'nit' }],
  }
  const relayed = {
    ...blind,
    id: 'm466',
    ask: { id: 'post-466', about: [{ task: 'p/r1', ask: 'q1' }, { pr: 466 }], preview: drafts, questions: [{ header: '466 POST', question: 'Post these drafts on PR 466?', options: [{ label: 'Comment only' }, { label: "Don't post" }] }] },
  } as unknown as Decision
  const taskCard = (key: string, askedAt: string, preview: unknown) => ({
    key, cardId: 'review-466', source: { kind: 'task', projectId: 'p', runId: 'r1', title: 'Re-review 466', status: 'waiting' },
    askedAt, older: false, questions: [{ header: '466 POST', question: 'Post these drafts on PR 466?', options: [{ label: 'Comment only' }] }], preview,
  })

  it('sends the notes to the drafting task and replaces the card in place with v1 reachable', async () => {
    api.open = [taskCard('r:p:r1:q1', '2026-12-03T07:00:00.000Z', drafts)]
    const { view, rerender } = renderLine(relayed)
    const box = view.container.querySelector('[data-slot="goal-reply"]') as HTMLElement
    expect(box.dataset.publish).toBe('true')
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Revise item 2' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in item 2' }), { target: { value: 'Drop it.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledTimes(1))
    const [projectId, runId, text] = api.continueRun.mock.calls[0] as unknown as [string, string, string]
    expect([projectId, runId]).toEqual(['p', 'r1'])
    expect(text).toContain('SAME card id "review-466"')
    expect(text).toContain('- Item 2 (b.ts:9): Drop it.')
    expect(await screen.findByText('Revising…')).toBeTruthy()
    // In the sticky head, not at the top of the scrolled drafts (item-69c7b5).
    const head = () => view.container.querySelector('[data-slot="goal-reply-head"] [data-slot="goal-reply-status"]')!
    expect(head().querySelector('[data-slot="ask-revision-status"]')?.getAttribute('data-state')).toBe('revising')
    expect(view.container.querySelector('[data-slot="goal-reply-content"] [data-slot="ask-revision-status"]')).toBeNull()
    // The task re-asks on the same card id with the revised drafts.
    api.open = [taskCard('r:p:r1:q2', '2026-12-03T09:00:00.000Z', { ...drafts, items: [drafts.items[0]] })]
    rerender()
    await waitFor(() => expect(screen.queryByText('Revising…')).toBeNull())
    expect(head().querySelector('[data-slot="ask-revision-status"]')?.textContent).toContain('Revised')
    expect(view.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-slot="ask-card"]')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'v1' }))
    expect(view.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'v2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Comment with 1 comment' }))
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(
      expect.anything(), 'ws', 'g1', 'm466', expect.objectContaining({
        operation: 'submit',
        answer: '466 POST: Post selected\nPost items: 1 · state: comment · body: skip',
        taskQuestionKey: 'r:p:r1:q2',
      }),
    ))
    expect(api.answer).not.toHaveBeenCalled()
  })

  it('revises a body-only card through its drafting task and delivers the explicit choice to that card', async () => {
    if (relayed.kind !== 'assistant') throw new Error('test card missing')
    const preview = { kind: 'review' as const, body: 'Two fixes verified.' }
    const decision = { ...relayed, ask: { ...relayed.ask!, preview } }
    api.open = [taskCard('r:p:r1:q1', '2026-12-03T08:01:00.000Z', preview)]
    const { rerender, onAnswerAsk } = renderLine(decision)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Post review summary' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }))
    fireEvent.click(screen.getByRole('button', { name: 'Revise review body' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in the review body' }), { target: { value: 'Describe the fixes.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    expect(await screen.findByText('Revising…')).toBeTruthy()
    expect(api.continueRun).toHaveBeenCalledExactlyOnceWith('p', 'r1', expect.stringContaining('- Review body (preview.body): Describe the fixes.'))
    expect(api.answer).not.toHaveBeenCalled()
    expect(onAnswerAsk).not.toHaveBeenCalled()

    const revisedAt = '2026-12-03T09:00:00.000Z'
    const unrelated = { ...taskCard('r:p:r1:other', revisedAt, { ...preview, body: 'Different review.' }), cardId: 'other' }
    api.open = [unrelated, ...api.open]
    rerender()
    expect(screen.queryByText('Different review.')).toBeNull()
    expect(screen.getByText('Revising…')).toBeTruthy()
    api.open = [unrelated, taskCard('r:p:r1:q2', revisedAt, { ...preview, body: 'Checked the two fixes.' })]
    rerender()
    expect(screen.getByText('Checked the two fixes.')).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Post review summary' }).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Approve, no comments' }))
    const answer = '466 POST: Post selected\nPost items: none · state: approve · body: skip'
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), 'ws', 'g1', 'm466', expect.objectContaining({
        operation: 'submit',
        answer,
        taskQuestionKey: 'r:p:r1:q2',
      }),
    ))
    expect(api.answer).not.toHaveBeenCalled()
    expect(onAnswerAsk).not.toHaveBeenCalled()
  })
})

describe('a borrowed publish card is the same publish card (the 466 card)', () => {
  const items = [
    { file: 'src/Pass.php', line: 39, body: 'Throwing here takes down the container.', severity: 'important', hunk: '@@ -37,3 +37,4 @@\n if ($x) {\n-    return;\n+    throw new LogicException();\n+    // fail closed\n }' },
    { file: 'src/Pass.php', line: 162, body: 'Runs before AutowirePass.', severity: 'important' },
    { file: 'src/Pass.php', line: 185, body: 'Argument 0 is wrapped unchecked.', severity: 'nit' },
    { file: 'tests/Test.php', line: 50, body: 'continue passes vacuously.', severity: 'nit' },
    { file: 'tests/Test.php', line: 89, body: 'The comment looks wrong.', severity: 'nit' },
  ]
  const reasked = {
    key: 'r:p:r1:q2', cardId: 'review-466',
    source: { kind: 'task', projectId: 'p', runId: 'r1', title: '466: review MCP auth context fix', status: 'waiting' },
    askedAt: '2026-12-03T08:10:00.000Z', older: false,
    questions: [{ header: 'Publish', question: 'Post these drafts on PR 466?', options: [{ label: 'Comment only' }, { label: "Don't post" }] }],
    preview: { summary: 'All six earlier findings are fixed.', recommendation: { state: 'comment', reason: 'Needs confirmation.' }, items },
  }

  beforeEach(() => localStorage.setItem('cez:drafts-asked:m1', '2026-12-03T08:05:00.000Z'))

  it('shows the publish action, review state, Revise and Redo drafts in the decision region', () => {
    api.open = [reasked]
    const { view } = renderLine()
    expect(screen.getByText(/The drafts are here/)).toBeTruthy()
    expect((view.container.querySelector('[data-slot="ask-card"]') as HTMLElement).dataset.publishCard).toBe('true')
    const region = screen.getByRole('region', { name: 'Decision details' })
    const footer = region.querySelector('[data-slot="ask-publish-footer"]') as HTMLElement
    expect(footer.querySelector('[data-slot="ask-post-selected"]')).not.toBeNull()
    expect(footer.querySelector('[role="radiogroup"][aria-label="Review state"]')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: /^Revise item / })).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Redo drafts' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Comment only' })).toBeNull()
    const discard = footer.querySelector('[data-slot="ask-dont-post"]')
    const rereview = footer.querySelector('[data-slot="ask-rereview"]')
    expect(discard?.textContent).toBe('Discard')
    expect(rereview?.getAttribute('aria-label')).toBe('Re-review at the current PR head')
    expect(discard && rereview && (discard.compareDocumentPosition(rereview) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy()
  })

  it('Re-review continues the same review task and does not replace Redo drafts', async () => {
    api.open = [reasked]
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Re-review at the current PR head' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledWith('p', 'r1', expect.stringContaining('Re-review this PR at the current head.')))
    const [, runId] = api.continueRun.mock.calls[0] as unknown as [string, string, string]
    expect(runId).toBe('r1')
    expect(screen.getByRole('button', { name: 'Redo drafts' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Discard review (post nothing)' })).toBeTruthy()
  })

  it('folds to "5 comments · 2 important · 3 nits"', () => {
    api.open = [reasked]
    const { view } = renderLine()
    fireEvent.click(screen.getByRole('button', { name: /What would be posted/ }))
    expect(view.container.querySelector('[data-slot="ask-preview-fold-summary"]')?.textContent).toBe('5 comments · 2 important · 3 nits')
    expect(view.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Comment with 5 comments' })).toBeTruthy()
  })

  it('renders the hunk as a coloured diff', async () => {
    api.open = [reasked]
    const { view } = renderLine()
    const hunk = view.container.querySelector('[data-slot="ask-preview-hunk"]') as HTMLElement
    await waitFor(() => expect(hunk.querySelectorAll('.bg-diff-add')).toHaveLength(2))
    expect(hunk.querySelectorAll('.bg-diff-del')).toHaveLength(1)
  })

  it('Redo drafts goes to the task that drafted them, on its card', async () => {
    api.open = [reasked]
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Redo drafts' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'A revision note for all drafts' }), { target: { value: 'Shorter.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledTimes(1))
    const [projectId, runId, text] = api.continueRun.mock.calls[0] as unknown as [string, string, string]
    expect([projectId, runId]).toEqual(['p', 'r1'])
    expect(text).toContain('SAME card id "review-466"')
    expect(text).toContain('- All items: Shorter.')
  })

  it('drafts held from an earlier card revise through the task that drafted them', async () => {
    localStorage.removeItem('cez:drafts-asked:m1')
    api.open = [{ ...reasked, key: 'r:p:r1:q1', askedAt: '2026-12-03T07:00:00.000Z' }]
    renderLine()
    fireEvent.click(await screen.findByRole('button', { name: 'Revise item 3' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What should change in item 3' }), { target: { value: 'Drop it.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Ask for a revision' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledTimes(1))
    const [, runId, text] = api.continueRun.mock.calls[0] as unknown as [string, string, string]
    expect(runId).toBe('r1')
    expect(text).toContain('SAME card id "review-466"')
    expect(screen.getByRole('radiogroup', { name: 'Review state' })).toBeTruthy()
  })
})

describe('Post selected on a stacked review card (#4009d7)', () => {
  // Older cards carry a recommendation without `kind: review`. AskForm still shows Review
  // state + Post selected + Don’t post, but send() used to skip the receipt path.
  const reviewAsk = {
    id: 'review-card',
    about: [{ pr: 2616 }],
    preview: {
      summary: 'Five findings remain.',
      recommendation: { reason: 'Needs a comment.' },
      prUrl: 'https://github.com/acme/shop/pull/2616',
      items: [
        { file: 'a.ts', line: 1, body: 'One' },
        { file: 'b.ts', line: 2, body: 'Two' },
        { file: 'c.ts', line: 3, body: 'Three' },
        { file: 'd.ts', line: 4, body: 'Four' },
        { file: 'e.ts', line: 5, body: 'Five' },
        { file: 'f.ts', line: 6, body: 'Six' },
      ],
    },
    questions: [{ header: 'Review', question: 'Post these drafts?', options: [{ label: 'Comment' }, { label: "Don't post" }] }],
  }
  const review = {
    ...blind,
    id: 'm-review',
    ask: reviewAsk,
  } as unknown as Decision

  it('Post selected hits the goal review-receipt path, not questions or chat answer', async () => {
    const { onAnswerAsk } = renderLine(review)
    expect(screen.getByRole('radiogroup', { name: 'Review state' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Post selected' })).toBeTruthy()
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Post' })[5]!)
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(
      expect.anything(), 'ws', 'g1', 'm-review', expect.objectContaining({
        operation: 'submit',
        answer: expect.stringMatching(/^Review: Post selected\nPost items: 1, 2, 3, 4, 5 · skip: 6 · state: comment/),
      }),
    ))
    expect(api.answer).not.toHaveBeenCalled()
    expect(onAnswerAsk).not.toHaveBeenCalled()
    expect(screen.queryByText(/typed reply cannot publish/i)).toBeNull()
    expect(screen.queryByText(/Use the review card/)).toBeNull()
  })

  it('Don’t post hits the same receipt path', async () => {
    const { onAnswerAsk } = renderLine(review)
    fireEvent.click(screen.getByRole('button', { name: 'Don’t post' }))
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(
      expect.anything(), 'ws', 'g1', 'm-review', expect.objectContaining({
        operation: 'submit',
        answer: 'Review: Don’t post. Publish nothing; keep the drafts local.',
      }),
    ))
    expect(api.answer).not.toHaveBeenCalled()
    expect(onAnswerAsk).not.toHaveBeenCalled()
  })

  it('Discard on a merged PR hits the receipt path, not chat', async () => {
    const ended = { ...review, ask: { ...reviewAsk, prEnded: { state: 'merged' as const } } } as unknown as Decision
    const { onAnswerAsk } = renderLine(ended)
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard review (post nothing)' })[0]!)
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(
      expect.anything(), 'ws', 'g1', 'm-review', expect.objectContaining({
        operation: 'submit',
        answer: expect.stringContaining('Don’t post. Publish nothing; keep the drafts local.'),
      }),
    ))
    expect(api.answer).not.toHaveBeenCalled()
    expect(onAnswerAsk).not.toHaveBeenCalled()
  })

  it('Re-review asks again on the card’s own id, not its message id, so the stack hides it (#2616 walk)', async () => {
    const preview = { ...reviewAsk.preview, kind: 'review' as const }
    const kinded = { ...review, ask: { ...reviewAsk, preview } } as unknown as Decision
    const { onSend } = renderLine(kinded)
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Re-review at the current PR head' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledWith(expect.stringContaining('SAME card id "review-card"')))
    await waitFor(() => expect(isRereviewingAskId('review-card', preview)).toBe(true))
  })

  it('a typed Post selected in the reply box stays on chat, not the receipt path', async () => {
    const { onAnswerAsk } = renderLine(review)
    fireEvent.change(screen.getByPlaceholderText('Or answer in your own words…'), {
      target: { value: 'Review: Post selected\nPost items: 1 · state: comment · body: skip' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(
      review, 'Review: Post selected\nPost items: 1 · state: comment · body: skip', [],
    ))
    expect(api.goalReceipt).not.toHaveBeenCalled()
    expect(api.answer).not.toHaveBeenCalled()
  })
})

describe('publish card next steps (#2616 item-d38193)', () => {
  const card = (id: string, seq: number) => ({
    id, seq, at: '2026-12-04T13:10:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
    ask: {
      id: 'pr-23632-post',
      questions: [{ header: '23632 post', question: 'How should I post your review?', options: [{ label: 'Comment' }, { label: "Don't post" }] }],
      preview: { recommendation: { reason: 'Needs a comment.' }, prUrl: 'https://github.com/acme/shop/pull/23632', items: [{ file: 'a.ts', line: 1, body: 'One' }] },
    },
  })

  it('an older card a newer one replaced links the newer card instead of posting', () => {
    const older = card('m-older', 22)
    api.goalMessages = [older, card('m-newer', 48)]
    renderLine(older as unknown as Decision)
    const link = screen.getByRole('link', { name: 'open the newer card' })
    expect(link.getAttribute('href')).toBe('#decision-m-newer')
    expect(document.querySelector('[data-slot="publish-replaced"]')?.textContent).toBe('Replaced, open the newer card')
    expect(screen.queryByRole('button', { name: 'Post selected' })).toBeNull()
  })

  it('a refusal names its next step: Retry for changed drafts, Redo review for missing ones', async () => {
    const newest = card('m-newest', 48)
    api.goalMessages = [newest]
    api.goalReceipt.mockRejectedValueOnce(new ApiError(409, REVIEW_DRAFTS_CHANGED))
    renderLine(newest as unknown as Decision)
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.getByText(REVIEW_DRAFTS_CHANGED)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    api.goalReceipt.mockRejectedValueOnce(new ApiError(409, REVIEW_DRAFTS_MISSING))
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    expect(await screen.findByRole('button', { name: 'Redo review' })).toBeTruthy()
    expect(screen.queryByText('The review draft is no longer available.')).toBeNull()
  })

  it('shows the task’s latest v2 drafts in place when the task re-asks without a revise mark', () => {
    const decision = {
      id: 'm-relayed-v1',
      seq: 12,
      at: '2026-12-10T14:01:30.489Z',
      kind: 'assistant',
      turn: 'chat',
      text: 'Review ready',
      ask: {
        id: 'pr-23900-review',
        about: [{ task: 'shopware/run-23900', ask: 'pr23900-review' }],
        questions: [{
          header: '23900 review',
          question: 'How should the review be published?',
          options: [{ label: 'Approve', description: 'Post review' }],
        }],
        preview: {
          kind: 'review',
          summary: 'Old v1 summary',
          recommendation: { state: 'approve', reason: 'Old v1 reason' },
          body: 'Old v1 body',
          items: [{ id: 'old-1', file: 'a.php', line: 10, body: 'Old v1 comment', hunk: '+a' }],
          prUrl: 'https://github.com/shopware/shopware/pull/23900',
          report: 'shopware/run-23900',
        },
      },
      streaming: false,
    }
    api.open = [{
      key: 'r:shopware:run-23900:req-v2',
      source: { kind: 'task', projectId: 'shopware', projectName: 'shopware', runId: 'run-23900', runTitle: 'Review 23900', runStatus: 'waiting' },
      askedAt: '2026-12-10T14:05:00.000Z',
      cardId: 'pr23900-review',
      questions: decision.ask.questions,
      preview: {
        kind: 'review',
        summary: 'Fresh v2 summary',
        recommendation: { state: 'approve', reason: 'Fresh v2 reason' },
        body: 'Fresh v2 body',
        items: [{ id: 'new-1', file: 'b.php', line: 20, body: 'Fresh v2 comment', hunk: '+b' }],
        prUrl: 'https://github.com/shopware/shopware/pull/23900',
        report: 'shopware/run-23900',
      },
      older: false,
    }]
    api.closed = [{
      key: 'r:shopware:run-23900:req-v1',
      source: { kind: 'task', projectId: 'shopware', projectName: 'shopware', runId: 'run-23900', runTitle: 'Review 23900', runStatus: 'waiting' },
      askedAt: '2026-12-10T14:01:28.000Z',
      cardId: 'pr23900-review',
      questions: decision.ask.questions,
      older: false,
      closed: { reason: 'replaced', at: '2026-12-10T14:05:00.000Z', replacedByRequestId: 'req-v2' },
    }]
    api.goalMessages = [decision]
    renderLine(decision as unknown as Decision)
    expect(screen.getByText('Fresh v2 comment')).toBeTruthy()
    expect(screen.queryByText('Old v1 comment')).toBeNull()
  })

  it('refreshes in place, keeps chosen Approve state, and shows "Drafts were updated, check and post" on REVIEW_DRAFTS_CHANGED', async () => {
    const v1Card = {
      ...card('m-stale', 48),
      ask: {
        ...card('m-stale', 48).ask,
        preview: {
          kind: 'review' as const,
          summary: 'Old summary',
          recommendation: { state: 'comment' as const, reason: 'Check nits' },
          body: 'Old body',
          items: [{ id: 'old-nit', file: 'a.ts', line: 10, body: 'Old nit text', hunk: '+a' }],
          prUrl: 'https://github.com/acme/repo/pull/42',
          report: 'p/r1',
        },
      },
    }
    const v2Card = {
      ...v1Card,
      ask: {
        ...v1Card.ask,
        preview: {
          ...v1Card.ask.preview,
          body: 'New v2 body',
          items: [{ id: 'new-nit', file: 'b.ts', line: 20, body: 'New v2 nit text', hunk: '+b' }],
        },
      },
    }
    api.goalMessages = [v1Card]
    api.goalReceipt.mockRejectedValueOnce(new ApiError(409, REVIEW_DRAFTS_CHANGED))
    const { rerender } = renderLine(v1Card as unknown as Decision)
    fireEvent.click(screen.getByRole('radio', { name: 'Approve' }))
    fireEvent.click(screen.getByRole('button', { name: /Approve with/i }))
    expect(await screen.findByText(REVIEW_DRAFTS_CHANGED)).toBeTruthy()

    // Simulated query refetch brings in v2 drafts on the same card.
    api.goalMessages = [v2Card]
    rerender(v2Card as unknown as Decision)
    expect(await screen.findByText('Drafts were updated, check and post')).toBeTruthy()
    expect(screen.getByText('New v2 nit text')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Approve' }).getAttribute('aria-checked')).toBe('true')
  })
})

describe('merge proposal card (#2616 item-168879, design v-b)', () => {
  const merge = {
    id: 'merge-1',
    seq: 1,
    at: '2026-12-04T08:00:00.000Z',
    kind: 'action',
    status: 'pending',
    action: {
      type: 'merge-pr',
      projectId: 'p',
      number: 42,
      title: 'Fix overflow',
      method: 'squash',
      headSha: 'a'.repeat(40),
    },
  } as unknown as Decision
  const check = (name: string, state: 'passing' | 'failing' | 'pending') => ({ name, state, required: true })
  const live = (patch: Record<string, unknown> = {}) => (client: ReturnType<typeof createQueryClient>) =>
    client.setQueryData(['merge-card-state', 'p', 42], {
      available: true,
      mergeState: { state: 'open', mergeable: 'mergeable', methods: ['merge', 'squash', 'rebase'], defaultMethod: 'squash', checks: [check('build', 'passing')], reviewDecision: 'approved', isDraft: false, headSha: 'a'.repeat(40), baseRef: 'main', ...patch },
    })
  const primary = () => document.querySelector<HTMLButtonElement>('[data-slot="goal-merge-approve"]')!
  const openMethods = () => fireEvent.pointerDown(document.querySelector('[data-slot="goal-merge-method"]')!, { button: 0, ctrlKey: false })

  it('gives a phone a short one-line placeholder for the merge reply', () => {
    expect(replyPlaceholder(merge, true)).toBe('What should change first…')
    expect(replyPlaceholder(merge)).toBe('Or say what should change before it merges…')
  })

  it('keeps one height: a one-line title and sub line, four fixed status rows and the primary in one place', () => {
    renderLine(merge, undefined, live())
    const question = document.querySelector('[data-slot="goal-reply-question"]')!
    expect(question.textContent).toBe('Fix overflow')
    expect(question.className).toContain('truncate')
    expect(document.querySelector('[data-slot="merge-card-sub"]')!.className).toContain('h-5')
    expect(document.querySelectorAll('[data-slot="merge-card-status"] [data-row]')).toHaveLength(4)
    expect(primary().textContent).toBe('Squash and merge')
    expect(screen.getByRole('button', { name: 'Don’t merge' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Skip for now' })).toBeTruthy()
  })

  describe('author line', () => {
    const people = {
      author: { login: 'mira-dev' },
      reviewers: [{ login: 'sam-w', state: 'changes-requested' }, { login: 'widget-team', team: true, state: 'waiting' }, { login: 'ola-k', state: 'approved' }],
      labels: [{ name: 'feature', color: '4f9d69' }, { name: 'needs docs' }],
    }
    const seeded = (patch: Record<string, unknown> = {}) => (client: ReturnType<typeof createQueryClient>) => {
      live()(client)
      client.setQueryData(['merge-card-state', 'p', 42], (data: object | undefined) => ({ ...data, people: { ...people, ...patch } }))
    }
    const line = () => document.querySelector<HTMLButtonElement>('[data-slot="merge-card-people"]')!
    const sub = () => document.querySelector('[data-slot="merge-card-sub"]')!
    const onPhone = () => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {} }))
    afterEach(() => { vi.unstubAllGlobals() })

    it('sits under Details and opens the author, each reviewer’s state and every label', async () => {
      renderLine({ ...merge, reason: 'Ready to go.' } as unknown as Decision, undefined, seeded())
      expect(line().textContent).toBe('mmira-dev·1 asks for changes·2 labels')
      expect(line().closest('[data-row]')?.getAttribute('data-row')).toBe('since')
      expect(sub().textContent).toBe('Ready to go.')
      fireEvent.click(line())
      const list = await screen.findByRole('dialog', { name: 'People and labels of #42' })
      expect([...list.querySelectorAll('[data-slot="merge-card-reviewer"]')].map((row) => row.textContent)).toEqual(['ssam-wChanges requested', 'widget-teamWaiting', 'oola-kApproved'])
      expect([...list.querySelectorAll('[data-slot="merge-card-label"]')].map((label) => label.textContent)).toEqual(['feature', 'needs docs'])
    })

    it('takes the reason’s place on a phone, and the reason stays in Details', async () => {
      onPhone()
      renderLine({ ...merge, reason: 'Ready to go.' } as unknown as Decision, undefined, seeded())
      expect(sub().contains(line())).toBe(true)
      expect(sub().textContent).not.toContain('Ready to go.')
      fireEvent.click(document.querySelector('[data-slot="merge-card-details"]')!)
      expect((await screen.findByRole('dialog')).textContent).toContain('Ready to go.')
    })

    it('keeps the author beside a status message on a phone', () => {
      onPhone()
      renderLine({ ...merge, status: 'running' } as unknown as Decision, undefined, seeded())
      expect(line().textContent).toBe('mmira-dev')
      expect(sub().textContent).toContain('Merging on GitHub as you…')
    })

    it('counts and lists every hidden team that was asked', async () => {
      const errors = vi.spyOn(console, 'error')
      const hidden = { login: 'a team', team: true, state: 'waiting' }
      renderLine(merge, undefined, seeded({ reviewers: [hidden, hidden], labels: [] }))
      expect(line().textContent).toBe('mmira-dev·waiting for 2 reviews')
      fireEvent.click(line())
      const list = await screen.findByRole('dialog', { name: 'People and labels of #42' })
      expect(list.querySelectorAll('[data-slot="merge-card-reviewer"]')).toHaveLength(2)
      expect(errors.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([])
      errors.mockRestore()
    })

    it('says so without reviewers or labels, and leaves the card as it was until GitHub answers', async () => {
      renderLine(merge, undefined, seeded({ reviewers: [], labels: [] }))
      expect(line().textContent).toBe('mmira-dev·no reviewers')
      fireEvent.click(line())
      const list = await screen.findByRole('dialog', { name: 'People and labels of #42' })
      expect(list.textContent).toContain('No reviewers')
      expect(list.textContent).toContain('No labels')
      cleanup()
      onPhone()
      renderLine({ ...merge, reason: 'Ready to go.' } as unknown as Decision, undefined, live())
      expect(line()).toBeNull()
      expect(sub().textContent).toBe('Ready to go.')
    })
  })

  it('merges in one click, Don’t merge declines, a double tap posts once', async () => {
    let settle = () => {}
    const onDecide = vi.fn(() => new Promise<void>((resolve) => { settle = resolve }))
    renderLine(merge, onDecide)
    const approve = screen.getByRole('button', { name: 'Squash and merge' })
    fireEvent.click(approve)
    fireEvent.click(approve)
    expect(onDecide).toHaveBeenCalledTimes(1)
    expect(onDecide).toHaveBeenCalledWith('merge-1', 'approve', expect.objectContaining({ mergeMethod: 'squash' }))
    expect(screen.getByRole('button', { name: 'Merging…' })).toBeTruthy()
    settle()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    await waitFor(() => expect(onDecide).toHaveBeenCalledWith('merge-1', 'reject', undefined))
  })

  it('names the missing method and writes a failing merge on the card with a Retry', async () => {
    const onDecide = vi.fn().mockRejectedValueOnce(new Error('Pull request is not mergeable'))
    renderLine({ ...merge, action: { type: 'merge-pr', projectId: 'p', number: 42, title: 'Fix overflow' } } as unknown as Decision, onDecide)
    expect(primary().disabled).toBe(true)
    expect(screen.getByText('Choose a merge method first.')).toBeTruthy()
    cleanup()
    renderLine(merge, onDecide)
    fireEvent.click(screen.getByRole('button', { name: 'Squash and merge' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Pull request is not mergeable')
  })

  it('asks before merging now while checks run, and merges only on Squash now', async () => {
    const onDecide = vi.fn(() => Promise.resolve())
    renderLine(merge, onDecide, live({ checks: [check('build', 'pending'), check('lint', 'passing')] }))
    expect(primary().textContent).toBe('Squash now')
    fireEvent.click(primary())
    expect(onDecide).not.toHaveBeenCalled()
    const confirm = await waitFor(() => document.querySelector<HTMLElement>('[data-slot="merge-card-confirm"]')!)
    expect(confirm.textContent).toContain('#42 isn’t ready yet')
    expect(confirm.textContent).toContain('1 check still running')
    fireEvent.click(confirm.querySelector('[data-slot="merge-card-merge-now"]')!)
    expect(onDecide).toHaveBeenCalledWith('merge-1', 'approve', expect.objectContaining({ mergeMethod: 'squash' }))
  })

  it('merges anyway in one click past a failing check', () => {
    const onDecide = vi.fn(() => Promise.resolve())
    renderLine(merge, onDecide, live({ checks: [check('build', 'failing')] }))
    expect(primary().textContent).toBe('Squash anyway')
    fireEvent.click(primary())
    expect(onDecide).toHaveBeenCalledWith('merge-1', 'approve', expect.objectContaining({ mergeMethod: 'squash' }))
  })

  it('opens Details on the row asked for, and only from the Details button', async () => {
    renderLine(merge, undefined, live({ checks: [check('build', 'failing'), check('lint', 'passing')] }))
    fireEvent.click(document.querySelector('[data-slot="merge-card-status"] [data-row="review"]')!)
    expect(document.querySelector('[data-slot="merge-card-details-layer"]')).toBeNull()
    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="merge-card-details"]')!)
    const layer = await waitFor(() => document.querySelector<HTMLElement>('[data-slot="merge-card-details-layer"]')!)
    expect(layer.textContent).toContain('build')
    expect(layer.textContent).toContain('lint')
  })

  it('folds only on the chevron or F, never from a text box', () => {
    renderLine(merge)
    fireEvent.click(document.querySelector('[data-slot="goal-reply-question"]')!)
    expect(document.querySelector('[data-slot="merge-card-folded"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hide the merge card' }))
    expect(document.querySelector('[data-slot="merge-card-folded"]')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'f' })
    expect(document.querySelector('[data-slot="merge-card-folded"]')).toBeNull()
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'f' })
    expect(document.querySelector('[data-slot="merge-card-folded"]')).toBeNull()
  })

  describe('the remembered merge method', () => {
    const open = { ...merge, action: { type: 'merge-pr', projectId: 'p', number: 42, title: 'Fix overflow' } } as unknown as Decision
    const allowing = (methods: string[], defaultMethod: string | null = methods[0] ?? null) => live({ methods, defaultMethod })

    it('preselects it on a card with none, so the merge is enabled', () => {
      localStorage.setItem('cez-last-merge-method', 'rebase')
      const onDecide = vi.fn(() => Promise.resolve())
      renderLine(open, onDecide, allowing(['merge', 'squash', 'rebase']))
      expect(primary().textContent).toBe('Rebase and merge')
      expect(screen.queryByText('Choose a merge method first.')).toBeNull()
      fireEvent.click(primary())
      expect(onDecide).toHaveBeenCalledWith('merge-1', 'approve', expect.objectContaining({ mergeMethod: 'rebase' }))
    })

    it('keeps the merge disabled while the remembered method is being checked', () => {
      localStorage.setItem('cez-last-merge-method', 'rebase')
      renderLine(open)
      expect(primary().textContent).toBe('Rebase and merge')
      expect(primary().disabled).toBe(true)
    })

    it('falls back to the repository default when it disallows the remembered one, and keeps the preference', () => {
      localStorage.setItem('cez-last-merge-method', 'squash')
      const onDecide = vi.fn(() => Promise.resolve())
      renderLine(open, onDecide, allowing(['merge', 'rebase'], 'rebase'))
      expect(primary().textContent).toBe('Rebase and merge')
      fireEvent.click(primary())
      expect(onDecide).toHaveBeenCalledWith('merge-1', 'approve', expect.objectContaining({ mergeMethod: 'rebase' }))
      expect(localStorage.getItem('cez-last-merge-method')).toBe('squash')
    })

    it('remembers a method picked from the caret, names it on the button and merges with it', async () => {
      const fetch = vi.fn(() => new Promise<never>(() => {}))
      vi.stubGlobal('fetch', fetch)
      const onDecide = vi.fn(() => Promise.resolve())
      renderLine(merge, onDecide, allowing(['merge', 'squash', 'rebase']))
      openMethods()
      fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Create a merge commit' }))
      expect(localStorage.getItem('cez-last-merge-method')).toBe('merge')
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/v1/workspace/ui-state'), expect.objectContaining({ method: 'PUT', body: JSON.stringify({ lastMergeMethod: 'merge' }) }))
      expect(primary().textContent).toBe('Merge')
      fireEvent.click(primary())
      expect(onDecide).toHaveBeenCalledWith('merge-1', 'approve', expect.objectContaining({ mergeMethod: 'merge' }))
    })

    it('does not remember a proposal’s method approved as is', () => {
      renderLine(merge)
      fireEvent.click(primary())
      expect(localStorage.getItem('cez-last-merge-method')).toBeNull()
    })
  })

  it('a stored refusal stays on the card with Retry merge; a running merge shows it is merging (#2760)', () => {
    renderLine({ ...merge, mergeError: { reason: 'Merge conflict: resolve the conflicts before merging.', at: '2026-12-04T08:01:00.000Z' } } as unknown as Decision)
    expect(screen.getByRole('alert').textContent).toBe('Not merged: Merge conflict: resolve the conflicts before merging.')
    expect(screen.getByRole('button', { name: 'Retry merge' })).toBeTruthy()
    cleanup()
    renderLine({ ...merge, status: 'running' } as unknown as Decision)
    expect((screen.getByRole('button', { name: 'Merging…' }) as HTMLButtonElement).disabled).toBe(true)
    expect(document.querySelector('[data-slot="merge-card-sub"]')?.textContent).toBe('Merging on GitHub as you…')
  })

  it('says Merged on a merged card, not Done', () => {
    renderLine({ ...merge, status: 'done', result: 'Merged #42.' } as unknown as Decision)
    expect(document.querySelector('[data-slot="merge-card-result"]')?.textContent).toBe('Merged')
  })

  it('GitHub’s stored refusal wins over the local error text (#2763)', async () => {
    const onDecide = vi.fn().mockRejectedValueOnce(new Error('Blocked: review required.'))
    const { rerender } = renderLine(merge, onDecide)
    fireEvent.click(screen.getByRole('button', { name: 'Squash and merge' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Not merged: Blocked: review required.')
    rerender({ ...merge, mergeError: { reason: 'Blocked: review required; check failing: build.', at: '2026-12-04T08:01:00.000Z' } } as unknown as Decision)
    expect(screen.getByRole('alert').textContent).toBe('Not merged: Blocked: review required; check failing: build.')
  })

  it('a failed Don’t merge never reads as a merge refusal', async () => {
    const onDecide = vi.fn().mockRejectedValueOnce(new Error('network down'))
    renderLine(merge, onDecide)
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Couldn’t close the card: network down')
    expect(screen.queryByRole('button', { name: 'Retry merge' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
  })

  it('a merge already running in another tab is not shown as a refusal', async () => {
    const onDecide = vi.fn().mockRejectedValueOnce(new Error('this action is already running'))
    renderLine(merge, onDecide)
    fireEvent.click(screen.getByRole('button', { name: 'Squash and merge' }))
    await waitFor(() => expect(onDecide).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  describe('a queue of cards', () => {
    const stack = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `merge-${index + 1}`, kind: 'merge' as const, projectId: 'p', number: 41 + index, title: `Change ${index + 1}` }))
    const renderQueue = (count: number, decision: Decision = merge) => {
      const onPrev = vi.fn()
      const onNext = vi.fn()
      const onJump = vi.fn()
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine decision={decision} position={2} total={count} stack={stack(count)} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onPrev={onPrev} onNext={onNext} onJump={onJump} />
            </GoalScopeContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      return { onPrev, onNext, onJump }
    }

    it('steps with ‹ › and the arrow keys, and jumps from a dot', () => {
      const { onPrev, onNext, onJump } = renderQueue(3)
      expect(document.querySelector('[data-slot="merge-card-stepper"]')?.textContent).toContain('2 of 3')
      fireEvent.click(screen.getByRole('button', { name: 'Next card (→)' }))
      expect(onNext).toHaveBeenCalledTimes(1)
      fireEvent.keyDown(document.querySelector('[data-slot="goal-reply"]')!, { key: 'ArrowLeft' })
      expect(onPrev).toHaveBeenCalled()
      const dots = document.querySelectorAll<HTMLElement>('[data-slot="merge-card-dot"]')
      expect(dots).toHaveLength(3)
      fireEvent.click(dots[2]!)
      expect(onJump).toHaveBeenCalledWith('merge-3')
    })

    it('trades the dots for a grouped list past seven cards', async () => {
      const { onJump } = renderQueue(50)
      expect(document.querySelectorAll('[data-slot="merge-card-dot"]')).toHaveLength(0)
      fireEvent.click(screen.getByRole('button', { name: 'All 50 waiting cards' }))
      fireEvent.click(await screen.findByRole('button', { name: /Change 40/ }))
      expect(onJump).toHaveBeenCalledWith('merge-40')
    })

    it('keeps ‹ › on a running merge', () => {
      const { onNext } = renderQueue(2, { ...merge, status: 'running' } as unknown as Decision)
      fireEvent.click(screen.getByRole('button', { name: 'Next card (→)' }))
      expect(onNext).toHaveBeenCalled()
    })

    it('prefetches only the immediate next merge card after the current one loads, so paging renders without Checking…', async () => {
      const sha = (n: number) => `${String(n).padStart(4, '0')}${'a'.repeat(36)}`
      const payload = (n: number) => ({
        available: true,
        mergeState: {
          number: n, title: `Change ${n}`, url: `https://example.test/acme/widget/pull/${n}`,
          state: 'open', isDraft: false, mergeable: 'mergeable', baseRef: 'main', headRef: `feat/${n}`,
          headSha: sha(n), reviewDecision: 'approved',
          checks: [{ name: 'unit', state: 'passing', required: true }],
          checksTier: 'full', methods: ['squash'], defaultMethod: 'squash', pushable: true,
        },
      })
      let releaseFirst!: () => void
      const requested: string[] = []
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        requested.push(url)
        const match = url.match(/\/github\/prs\/(\d+)\/merge-state/)
        if (!match) return new Promise<never>(() => {})
        const pr = Number(match[1])
        const body = JSON.stringify(payload(pr))
        const ok = () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
        if (pr === 41 && url.includes('people=1') && !releaseFirst) {
          return new Promise<Response>((resolve) => { releaseFirst = () => resolve(ok()) })
        }
        return Promise.resolve(ok())
      }))

      const cards = [41, 42, 43, 44].map((number) => ({
        ...merge,
        id: `merge-${number}`,
        action: { ...(merge as { action: object }).action, number, title: `Change ${number}`, headSha: sha(number) },
      }) as unknown as Decision)
      const entries = [41, 42, 43, 44].map((number) => ({
        id: `merge-${number}`, kind: 'merge' as const, projectId: 'p', number, title: `Change ${number}`, headSha: sha(number),
      }))
      const client = createQueryClient()
      const tree = (index: number) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine decision={cards[index]!} position={index + 1} total={cards.length} stack={entries} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onPrev={vi.fn()} onNext={vi.fn()} onJump={vi.fn()} />
            </GoalScopeContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>
      )
      const { rerender } = render(tree(0))

      // While card #41 is still loading, no neighbour is prefetched (initial render is not delayed).
      await waitFor(() => expect(requested.some((u) => u.includes('/prs/41/merge-state?people=1'))).toBe(true))
      expect(requested.some((u) => u.includes('/prs/42/'))).toBe(false)
      expect(requested.some((u) => u.includes('/prs/43/'))).toBe(false)
      expect(requested.some((u) => u.includes('/prs/44/'))).toBe(false)

      // Once card #41 loads, ONLY immediate next (#42) is prefetched — never #43 or #44.
      releaseFirst()
      await waitFor(() => expect(client.getQueryData(['merge-card-state', 'p', 42])).toBeDefined())
      await waitFor(() => expect(client.getQueryData(['merge-card-head', 'p', 42, sha(42)])).toBeDefined())
      expect(requested.some((u) => u.includes('/prs/43/'))).toBe(false)
      expect(requested.some((u) => u.includes('/prs/44/'))).toBe(false)

      // Switching to #42 renders every status row immediately from cache — zero "Checking…" rows.
      rerender(tree(1))
      const rows = Array.from(document.querySelectorAll('[data-slot="merge-card-row"]'), (el) => el.textContent).join(' | ')
      expect(rows).not.toContain('Checking')
      expect(rows).toContain('1 passed')
      expect(rows).toContain('Approved')
      expect(rows).toContain('Merges cleanly')
      expect(rows).toContain('No changes')

      // And #43 starts prefetching automatically while #44 stays untouched.
      await waitFor(() => expect(client.getQueryData(['merge-card-state', 'p', 43])).toBeDefined())
      expect(requested.some((u) => u.includes('/prs/44/'))).toBe(false)

      // Hovering Prev on card #41 warms #44 (wrapped previous neighbour) on intent.
      rerender(tree(0))
      fireEvent.mouseEnter(screen.getByRole('button', { name: 'Previous card (←)' }))
      await waitFor(() => expect(client.getQueryData(['merge-card-state', 'p', 44])).toBeDefined())
    })

    it('prefetches the next merge card from a question card in a mixed queue only when movable', async () => {
      const sha = 'b'.repeat(40)
      const requested: string[] = []
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        requested.push(url)
        if (url.includes('/github/prs/52/merge-state')) {
          return Promise.resolve(new Response(JSON.stringify({
            available: true,
            mergeState: { number: 52, title: 'Next merge', url: 'https://example.test/acme/widget/pull/52', state: 'open', mergeable: 'mergeable', baseRef: 'main', headSha: sha, checks: [] },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        }
        return new Promise<never>(() => {})
      }))

      const questionCard = {
        id: 'ask-1', seq: 1, at: '2026-12-04T09:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
        ask: { questions: [{ header: 'Choice', question: 'Pick a path?', multiSelect: false, options: [{ label: 'Alpha' }, { label: 'Beta' }] }] },
      } as unknown as Decision
      const mixedStack = [
        { id: 'ask-1', kind: 'other' as const, label: 'Pick a path?' },
        { id: 'merge-52', kind: 'merge' as const, projectId: 'p', number: 52, title: 'Next merge', headSha: sha },
      ]

      // When movable is false (canMove = false), CardReplyLine must not prefetch the next merge card.
      const staticClient = createQueryClient()
      const { unmount } = render(
        <QueryClientProvider client={staticClient}>
          <MemoryRouter>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine decision={questionCard} position={1} total={2} movable={false} stack={mixedStack} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onPrev={vi.fn()} onNext={vi.fn()} onJump={vi.fn()} />
            </GoalScopeContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      await new Promise((r) => setTimeout(r, 30))
      expect(requested.some((u) => u.includes('/prs/52/merge-state'))).toBe(false)
      unmount()

      // When movable (canMove = true), CardReplyLine prefetches the immediate next merge card.
      const movableClient = createQueryClient()
      render(
        <QueryClientProvider client={movableClient}>
          <MemoryRouter>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine decision={questionCard} position={1} total={2} movable stack={mixedStack} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onPrev={vi.fn()} onNext={vi.fn()} onJump={vi.fn()} />
            </GoalScopeContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      await waitFor(() => expect(movableClient.getQueryData(['merge-card-state', 'p', 52])).toBeDefined())
      await waitFor(() => expect(movableClient.getQueryData(['merge-card-head', 'p', 52, sha])).toBeDefined())
    })
  })

  describe('the free composer under the card', () => {
    const renderWithChat = () => {
      const onSend = vi.fn(() => Promise.resolve())
      const onChat = vi.fn(() => Promise.resolve())
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine decision={merge} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={onSend} onChat={onChat} />
            </GoalScopeContext.Provider>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      return { onSend, onChat }
    }
    const type = (text: string) => {
      const box = screen.getByRole('textbox')
      fireEvent.change(box, { target: { value: text } })
      fireEvent.keyDown(box, { key: 'Enter' })
    }

    it('sends to the goal chat and leaves the card as it is', async () => {
      const { onSend, onChat } = renderWithChat()
      expect(screen.getByRole('textbox', { name: 'Message the goal' })).toBeTruthy()
      expect(document.querySelector('[data-slot="merge-card-route"]')?.textContent).toContain('To the goal chat')
      type('unrelated: bump the docs')
      await waitFor(() => expect(onChat).toHaveBeenCalledWith('unrelated: bump the docs', []))
      expect(onSend).not.toHaveBeenCalled()
    })

    it('replies about the merge only in Reply mode, and Esc leaves it', async () => {
      const { onSend, onChat } = renderWithChat()
      fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
      expect(document.querySelector('[data-slot="merge-card-replying"]')?.textContent).toContain('Replying about #42')
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Reply about #42' }), { key: 'Escape' })
      expect(document.querySelector('[data-slot="merge-card-replying"]')).toBeNull()
      fireEvent.click(document.querySelector<HTMLElement>('[data-slot="merge-card-reply-link"]')!)
      type('rebase on main first')
      await waitFor(() => expect(onSend).toHaveBeenCalledWith('rebase on main first', []))
      expect(onChat).not.toHaveBeenCalled()
      await waitFor(() => expect(document.querySelector('[data-slot="merge-card-replying"]')).toBeNull())
    })

    describe('across a queue', () => {
      const second = { ...merge, id: 'merge-2', action: { ...(merge as { action: object }).action, number: 43, title: 'Second change' } } as unknown as Decision
      const stack = [merge, second].map((entry, index) => ({ id: entry.id, kind: 'merge' as const, projectId: 'p', number: 42 + index, title: 'x' }))
      const line = (decision: Decision) => (
        <GoalReplyLine decision={decision} position={decision.id === 'merge-1' ? 1 : 2} total={2} stack={stack} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onChat={vi.fn()}
          onPrev={vi.fn()} onNext={vi.fn()} onJump={vi.fn()} draftKey="queue-chat" replyDraftKey={`queue-reply:${decision.id}`} />
      )
      const renderQueue = () => {
        const client = createQueryClient()
        const tree = (decision: Decision) => <QueryClientProvider client={client}><MemoryRouter><GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>{line(decision)}</GoalScopeContext.Provider></MemoryRouter></QueryClientProvider>
        const { rerender } = render(tree(merge))
        return (decision: Decision) => rerender(tree(decision))
      }
      beforeEach(() => localStorage.clear())

      it('keeps the composer, its words and its focus when the next card takes the place', () => {
        const show = renderQueue()
        const box = screen.getByRole<HTMLTextAreaElement>('textbox')
        box.focus()
        fireEvent.change(box, { target: { value: 'something else' } })
        show(second)
        expect(screen.getByRole('textbox')).toBe(box)
        expect(box.value).toBe('something else')
        expect(document.activeElement).toBe(box)
        expect(document.querySelector('[data-slot="merge-card-position"]')?.textContent).toBe('Card 2 of 2: #43')
      })

      it('never carries Reply mode, or its words, onto another merge', () => {
        const show = renderQueue()
        fireEvent.click(screen.getByRole('button', { name: 'Reply' }))
        fireEvent.change(screen.getByRole('textbox', { name: 'Reply about #42' }), { target: { value: 'rename it' } })
        show(second)
        expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the goal' }).value).toBe('')
        show(merge)
        expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply about #42' }).value).toBe('rename it')
      })

      it('steps folded at one height, and hands the keyboard to the same arrow, never to Merge', () => {
        const show = renderQueue()
        const chevron = screen.getByRole('button', { name: 'Hide the merge card' })
        chevron.focus()
        fireEvent.click(chevron)
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show the merge card' }))
        screen.getByRole('button', { name: 'Next card (→)' }).focus()
        show(second)
        expect(document.querySelector('[data-slot="merge-card-folded"]')?.textContent).toContain('Second change')
        // Kept for the next visit too.
        expect(localStorage.getItem('cez-goal-question-folded:merge-2')).toBe('1')
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next card (→)' }))
        screen.getByRole('button', { name: 'Squash and merge' }).focus()
        show(merge)
        expect((document.activeElement as HTMLElement).dataset.decision).toBe('merge-1')
      })
    })

    it('takes the words typed as a message along into the reply', () => {
      render(
        <QueryClientProvider client={createQueryClient()}><MemoryRouter><GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
          <GoalReplyLine decision={merge} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onChat={vi.fn()} draftKey="carry-chat" replyDraftKey="carry-reply" />
        </GoalScopeContext.Provider></MemoryRouter></QueryClientProvider>,
      )
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'split the last commit' } })
      fireEvent.click(document.querySelector<HTMLElement>('[data-slot="merge-card-reply-link"]')!)
      const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply about #42' })
      expect(box.value).toBe('split the last commit')
      expect(document.activeElement).toBe(box)
    })
  })

  it('a running merge keeps its card in the reply line', () => {
    const tasks = [{ projectId: 'p', runId: 'r1', prNumber: 42 }] as unknown as Parameters<typeof selectGoalDecisions>[0]
    expect(selectGoalDecisions(tasks, [], [{ ...merge, status: 'running' } as never], 'card').map((decision) => decision.id)).toEqual(['merge-1'])
    expect(selectGoalDecisions(tasks, [], [{ ...merge, status: 'done' } as never], 'card')).toEqual([])
  })

  it('docks a merge card filed under this goal by Propose merge, and leaves one filed under another goal', () => {
    // A PR none of this goal's tasks own: only the card's goal decides where it docks.
    const filed = { ...merge, action: { ...(merge as { action: object }).action, goalId: 'g-here' } }
    const docked = selectGoalDecisions([], [], [filed as never], 'card', 'g-here')
    expect(docked.map((decision) => decision.id)).toEqual(['merge-1'])
    expect(selectGoalDecisions([], [], [filed as never], 'card', 'g-elsewhere')).toEqual([])
    renderLine(docked[0]!)
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Don’t merge' })).toBeTruthy()
  })
})

describe('a publish refused for stale comments (#2818)', () => {
  const stale = {
    id: 'm-stale', seq: 1, at: '2026-12-03T08:00:00.000Z', kind: 'assistant', text: '', turn: 'chat',
    askAnswer: 'Post selected\nPost items: c1, c2 · state: comment · body: keep',
    ask: {
      questions: [{ header: 'Review', question: 'Post the review of PR 42?', options: [{ label: 'Post selected' }, { label: "Don't post" }] }],
      preview: {
        kind: 'review', body: 'Synthetic summary.', prUrl: 'https://github.com/fixture-owner/review-fixture/pull/42', reviewHeadSha: 'a'.repeat(40),
        items: [
          { id: 'c1', file: 'src/kept.ts', line: 40, body: 'Synthetic kept comment.' },
          { id: 'c2', file: 'src/gone.ts', line: 3, body: 'Synthetic gone comment.' },
        ],
      },
    },
    reviewPublishReceipt: {
      status: 'failed', action: 'comment', prNumber: 42, prUrl: 'https://github.com/fixture-owner/review-fixture/pull/42',
      commentCount: 2, attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e', startedAt: '2026-12-03T10:00:00.000Z',
      headSha: 'a'.repeat(40), redoHeadSha: 'b'.repeat(40), headMoved: true, failure: 'refused', retryable: true,
      error: 'Synthetic error text.', staleComments: ['src/gone.ts:3'],
    },
  } as unknown as Decision

  it('warns in the card, marks the obsolete comment and leads with Revise, with no separate receipt box', async () => {
    api.markAnswering.mockClear()
    renderLine(stale)
    expect(document.querySelector('[data-slot="goal-review-receipt"]')).toBeNull()
    const warning = document.querySelector('[data-slot="ask-preview-stale"]')!.textContent
    expect(warning).toContain('1 selected comment no longer matches')
    expect(warning).toContain('The pull request changed since this review.')
    expect(document.querySelector('[data-item="c2"]')?.getAttribute('data-obsolete')).toBe('stale')
    expect(document.querySelector('[data-item="c1"]')?.hasAttribute('data-obsolete')).toBe(false)
    const buttons = [...document.querySelectorAll('[data-slot="ask-publish-buttons"] button')].map((button) => button.getAttribute('data-slot'))
    expect(buttons[0]).toBe('ask-revise-stale')
    expect(buttons).not.toContain('ask-rereview')
    fireEvent.click(screen.getByRole('button', { name: 'Revise comments for the new changes' }))
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(expect.anything(), 'ws', 'g1', 'm-stale', { operation: 'redo', attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e' }))
    // The card stays in the stack to show its working state (item-c419f8).
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revise comments for the new changes' }).hasAttribute('disabled')).toBe(false))
    expect(api.markAnswering).not.toHaveBeenCalledWith(expect.anything(), true)
  })

  it('starts the obsolete comment unticked and keeps the rest', () => {
    renderLine(stale)
    const checked = (id: string) => document.querySelector<HTMLInputElement>(`[data-item="${id}"] input[type="checkbox"]`)?.checked
    expect(checked('c2')).toBe(false)
    expect(checked('c1')).toBe(true)
  })

  it('keeps the stack’s Next and Skip on the stale card', async () => {
    const { onSkipAsk } = renderLine(stale)
    fireEvent.click(screen.getByRole('button', { name: 'Next question →' }))
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(expect.anything(), 'ws', 'g1', 'm-stale', { operation: 'next' }))
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
    fireEvent.click(document.querySelector('[data-slot="goal-ask-skip"]')!)
    await waitFor(() => expect(onSkipAsk).toHaveBeenCalledTimes(1))
  })

  const revising = { ...stale, reviewPublishReceipt: { ...(stale as { reviewPublishReceipt: object }).reviewPublishReceipt,
    revising: { task: 'fixture-project/review-run', since: '2026-12-03T10:02:00.000Z', headSha: 'b'.repeat(40) } } } as unknown as Decision

  it('shows a calm working state while Revise runs, locks posting and keeps Next and Skip (item-c419f8)', async () => {
    const { onSkipAsk } = renderLine(revising)
    const status = document.querySelector('[data-slot="goal-review-revising"] [role="status"]')!
    expect(status.querySelector('.shimmer')?.textContent).toBe('Revising the comments for the new changes')
    expect(status.textContent).toContain('this card comes back here with the revised comments when they are ready')
    expect(screen.queryByRole('button', { name: 'Revise comments for the new changes' })).toBeNull()
    const locked = document.querySelector('[data-slot="goal-review-revising"] [role="group"]')!
    const ticks = [...locked.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(ticks.length).toBeGreaterThan(0)
    expect(ticks.every((tick) => tick.disabled)).toBe(true)
    expect(document.querySelector('[data-slot="ask-post-selected"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Next question →' }))
    await waitFor(() => expect(api.goalReceipt).toHaveBeenCalledWith(expect.anything(), 'ws', 'g1', 'm-stale', { operation: 'next' }))
    fireEvent.click(document.querySelector('[data-slot="goal-ask-skip"]')!)
    await waitFor(() => expect(onSkipAsk).toHaveBeenCalledTimes(1))
  })

  it('says what failed and offers Revise again (item-c419f8)', () => {
    renderLine({ ...stale, reviewPublishReceipt: { ...(stale as { reviewPublishReceipt: object }).reviewPublishReceipt,
      revisionError: 'The review task failed: synthetic crash. Revise again to retry.' } } as unknown as Decision)
    expect(document.querySelector('[data-slot="goal-review-revision-error"]')?.textContent)
      .toBe('Revising failed: The review task failed: synthetic crash. Revise again to retry. Nothing was posted.')
    expect(screen.getByRole('button', { name: 'Revise comments for the new changes' })).toBeTruthy()
  })
})

describe('cardReplyAccepts: what a card’s reply box can take a lent draft into', () => {
  const ask = { questions: [{ header: 'Pick', question: 'Ship it?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
  const base = { id: 'd1', seq: 1, at: '2026-12-03T08:00:00.000Z' }
  it('accepts a full draft on a review receipt and no draft on goal completion without controls', () => {
    const receipt = { ...base, kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: 'Synthetic.', ask, reviewPublishReceipt: { status: 'posted' } } as unknown as Decision
    expect(cardReplyAccepts(receipt, { completion: false })).toBe('full')
    const completion = { ...base, kind: 'action', status: 'pending', action: { type: 'complete-goal', goalTitle: 'Ship it', evidence: 'Done.' } } as unknown as Decision
    expect(cardReplyAccepts(completion, { completion: false })).toBe('none')
    expect(cardReplyAccepts(completion, { completion: true })).toBe('text')
    const merge = { ...base, kind: 'action', status: 'pending', action: { type: 'merge-pr', projectId: 'p1', number: 7 } } as unknown as Decision
    expect(cardReplyAccepts(merge, { completion: false })).toBe('full')
  })
})
