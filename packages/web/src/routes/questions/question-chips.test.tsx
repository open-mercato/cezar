import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'
import { AskedLine, GoalReplyLine } from '@/routes/new-view/goal/goal-reply-line'
import type { Decision } from '@/routes/new-view/goal/goal-reply'
import { PhoneAttentionRow } from '@/routes/new-view/now-page'
import { AttentionRow } from '@/routes/now/now-attention'
import { AskForm } from '@/routes/task-thread/ask-card'
import type { AttentionItem } from '@open-mercato/cezar-api-client'

import { QuietClosedAsk } from './question-states'

/** The user's report: a review relay whose markers showed raw in the heading and "Asked you". */
const QUESTION = 'How should the re-review drafts from [[task:alpha/run12345abc]] go on [[pr:alpha/466]]?'
const ASK = {
  id: 'r1',
  questions: [{
    header: '466 POST',
    question: QUESTION,
    options: [
      { label: 'Comment only, inline (recommended)', description: 'Posts on [[pr:alpha/466]] as a comment' },
      { label: 'Don’t post' },
    ],
  }],
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {}))))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Alpha', repoUrl: 'https://github.com/o/alpha' }], bootProject: null, projectsDir: '' })
  client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
  return render(<QueryClientProvider client={client}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)
}

/** No raw marker anywhere, and both references painted as the chat's chips. */
function expectChips(root: HTMLElement) {
  expect(root.textContent).not.toMatch(/\[\[(task|pr|issue):/)
  expect(root.querySelector('[data-slot="manager-task-chip"]')).toBeTruthy()
  expect(root.querySelector('[data-slot="manager-inline-reference"]')).toBeTruthy()
}

const delivery = { mode: 'live' as const, isPending: false, send: vi.fn(async () => undefined) }
const assistant = { id: 'm1', seq: 1, at: '2026-12-01T10:00:00.000Z', kind: 'assistant', text: '', ask: ASK } as unknown as Decision

describe('every question surface paints [[task:]]/[[pr:]] as chips', () => {
  it('the task thread’s card: question, option label and description, header', () => {
    const { container } = mount(<AskForm ask={ASK} ownerId="run1" delivery={delivery} asker="The agent is asking" />)
    expectChips(container)
    expect(container.querySelector('[data-slot="ask-header"]')?.textContent).toBe('466 POST')
    expect(container.querySelectorAll('[data-slot="manager-inline-reference"]').length).toBeGreaterThanOrEqual(3)
  })

  it('a closed card in any chat (Classic manager chat included)', () => {
    const { container } = mount(<QuietClosedAsk closed={{ reason: 'answered', answer: 'POST: Comment only on [[pr:alpha/466]]' }} questions={ASK.questions} asker="manager" />)
    expectChips(container)
  })

  it('the new view’s “Asked you” line', () => {
    const { container } = mount(<AskedLine decision={assistant} />)
    expect(container.textContent).toContain('Asked you:')
    expectChips(container)
  })

  it('the new view’s goal/workspace reply line', () => {
    const { container } = mount(<GoalReplyLine decision={assistant} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />)
    expectChips(container)
  })

  const item: AttentionItem = { key: 'q', kind: 'question', title: QUESTION, since: '2026-12-01T10:00:00.000Z', counted: true, projectId: 'alpha', runId: 'run1' }
  const actions = { answer: vi.fn(), decide: vi.fn(), markRead: vi.fn() }

  it('Now’s row for a task’s question', () => {
    const { container } = mount(<AttentionRow item={item} actions={actions} />)
    expectChips(container)
  })

  it('Now’s phone row', () => {
    const { container } = mount(<PhoneAttentionRow entry={{ item, place: { workspace: undefined, goal: undefined } }} />)
    expectChips(container)
  })

  it('the goal reply line shows a relayed card’s drafts', () => {
    const withPreview = { ...assistant, ask: { ...ASK, preview: { summary: 'One bug.', items: [{ file: 'a.ts', line: 3, body: 'Off by one.' }] } } } as unknown as Decision
    const { container } = mount(<GoalReplyLine decision={withPreview} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />)
    expect(container.querySelector('[data-slot="ask-preview-item"] [data-slot="ask-preview-where"]')?.textContent).toBe('a.ts:3')
  })
})
