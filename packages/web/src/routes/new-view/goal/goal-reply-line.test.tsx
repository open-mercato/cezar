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

function renderLine(decision: Decision = blind) {
  const onAnswerAsk = vi.fn(() => Promise.resolve())
  const onSkipAsk = vi.fn(() => Promise.resolve())
  const onSend = vi.fn(() => Promise.resolve())
  const elsewhere = vi.fn()
  const client = createQueryClient()
  const element = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {/* The rest of the view: a sidebar goal must stay reachable while the card waits. */}
        <button type="button" onClick={elsewhere}>Sidebar goal</button>
        <GoalReplyLine decision={decision} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={onAnswerAsk} onSkipAsk={onSkipAsk} onSend={onSend} />
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(element())
  return { onAnswerAsk, onSkipAsk, onSend, elsewhere, view, rerender: () => view.rerender(element()) }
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

  it('Show drafts answers, skips and sends nothing: the same card stays, waiting for the drafts', async () => {
    const { onAnswerAsk, onSkipAsk, onSend, view } = renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
    await screen.findByText(/updates here when they arrive/)
    expect(onAnswerAsk).not.toHaveBeenCalled()
    expect(onSkipAsk).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe('m1')
    expect(localStorage.getItem('cez:drafts-asked:m1')).not.toBeNull()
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

  it('Skip on a held card only lets it go', async () => {
    localStorage.setItem('cez:drafts-asked:m1', '2026-12-03T08:05:00.000Z')
    const held = { ...blind, askClosed: { reason: 'expired', at: '2026-12-03T08:10:00.000Z' } } as unknown as Decision
    const { onSkipAsk } = renderLine(held)
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    await waitFor(() => expect(localStorage.getItem('cez:drafts-asked:m1')).toBeNull())
    expect(onSkipAsk).not.toHaveBeenCalled()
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
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('r:p:r1:q2', expect.stringContaining('Post selected')))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, expect.stringContaining('[[task:p/r1]]')))
  })
})

describe('drafts cezar already has', () => {
  it('Show drafts shows an earlier card’s drafts at once, every item tickable, with no round trip', async () => {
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
    expect(screen.getByText('Drafts not attached.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
    expect(await screen.findByText('Two findings')).toBeTruthy()
    expect(api.continueRun).not.toHaveBeenCalled()
    expect(screen.queryByText('Drafts not attached.')).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(blind, expect.stringContaining('Post items: 1, 2')))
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

  it('shows the summary, the recommendation, each item with file:line and severity, tickable, and the PR link', () => {
    const { view } = renderLine(reviewed)
    expect(screen.queryByText('Drafts not attached.')).toBeNull()
    expect(screen.getByText(/APPROVE on 4242/)).toBeTruthy()
    expect(view.container.querySelector('[data-slot="ask-preview-recommendation"]')?.textContent).toMatch(/Recommended: Approve — All five earlier points are fixed/)
    const where = [...view.container.querySelectorAll('[data-slot="ask-preview-where"]')].map((node) => node.textContent)
    expect(where).toEqual(['src/WidgetRoute.php:249', 'src/widget.json:1339', 'src/widget.json:1364'])
    expect([...view.container.querySelectorAll('[data-slot="ask-preview-severity"]')].map((node) => node.textContent)).toEqual(['non-blocking', 'non-blocking', 'nit'])
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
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

  it('grows to show every draft, sends the notes to the drafting task, and the revised card replaces it in place with v1 reachable', async () => {
    api.open = [taskCard('r:p:r1:q1', '2026-12-03T07:00:00.000Z', drafts)]
    const { view, rerender } = renderLine(relayed)
    const box = view.container.querySelector('[data-slot="goal-reply"]') as HTMLElement
    expect(box.dataset.publish).toBe('true')
    expect(box.className).not.toContain('max-h-[60dvh]')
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
    // The task re-asks on the same card id with the revised drafts.
    api.open = [taskCard('r:p:r1:q2', '2026-12-03T09:00:00.000Z', { ...drafts, items: [drafts.items[0]] })]
    rerender()
    await waitFor(() => expect(screen.queryByText('Revising…')).toBeNull())
    expect(view.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-slot="ask-card"]')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'v1' }))
    expect(view.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'v2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Post selected' }))
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('r:p:r1:q2', '466 POST: Post selected\nPost items: 1 · state: comment'))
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

  it('shows Post selected, the review state, Revise and Redo drafts, uncapped, with the footer sticky', () => {
    api.open = [reasked]
    const { view } = renderLine()
    expect(screen.getByText(/The drafts are here/)).toBeTruthy()
    const box = view.container.querySelector('[data-slot="goal-reply"]') as HTMLElement
    // The cap gives way to any publish card inside, own or borrowed.
    expect(box.className).toContain('has-[[data-publish-card]]:max-h-none')
    expect((view.container.querySelector('[data-slot="ask-card"]') as HTMLElement).dataset.publishCard).toBe('true')
    const footer = view.container.querySelector('[data-slot="ask-publish-footer"]') as HTMLElement
    expect(footer.className).toContain('sticky')
    expect(footer.querySelector('[data-slot="ask-post-selected"]')).not.toBeNull()
    expect(footer.querySelector('[role="radiogroup"][aria-label="Review state"]')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: /^Revise item / })).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Redo drafts' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Comment only' })).toBeNull()
  })

  it('folds to "5 comments · 2 important · 3 nits"', () => {
    api.open = [reasked]
    const { view } = renderLine()
    fireEvent.click(screen.getByRole('button', { name: /What would be posted/ }))
    expect(view.container.querySelector('[data-slot="ask-preview-fold-summary"]')?.textContent).toBe('5 comments · 2 important · 3 nits')
    expect(view.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Post selected' })).toBeTruthy()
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
    api.open = [{ ...reasked, key: 'r:p:r1:q1', askedAt: '2026-12-03T07:00:00.000Z' }]
    renderLine()
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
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
