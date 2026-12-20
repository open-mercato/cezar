import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForYouItem, ForYouResponse, QuestionItem } from '@open-mercato/cezar-api-client'

const state = vi.hoisted(() => ({
  items: [] as ForYouItem[],
  questions: [] as QuestionItem[],
  decide: vi.fn(async () => undefined),
  answer: vi.fn(async () => undefined),
  handBack: vi.fn(async () => ({ handedBack: { need: 'fix-checks', at: 'x' } })),
  restart: vi.fn(async () => ({ previewReady: { at: 'x' } })),
  keep: vi.fn(async () => ({})),
  change: vi.fn(async () => ({})),
  today: 0,
  workspaces: [] as ForYouResponse['workspaces'],
}))

const data = (): ForYouResponse => ({
  items: state.items,
  moving: { running: 4, retrying: 1 },
  briefing: { since: new Date().toISOString(), merged: [{ projectId: 'p1', number: 409, title: 'Image sizes' }], goalsDone: 0, goalsMoving: 3 },
  history: { today: state.today, changeable: 0 },
  workspaces: state.workspaces,
})

vi.mock('@/api/for-you', () => ({
  useForYouList: () => ({ data: data(), isPending: false, isError: false, refetch: vi.fn() }),
  handBackForYou: state.handBack,
  restartGoalTaskPreview: state.restart,
  keepForYouAction: state.keep,
  changeForYouAnswer: state.change,
}))
vi.mock('@/api/attention', async (load) => ({ ...(await load<object>()), useAttention: () => ({ data: { items: [], overrides: [], skipped: [] }, isPending: false, isError: false }) }))
vi.mock('@/api/questions', async (load) => ({
  ...(await load<object>()),
  usePendingDismissals: () => [],
  useQuestions: () => ({ data: { open: state.questions, closed: [] }, isPending: false }),
}))
vi.mock('@/routes/questions/questions-route', () => ({
  SingleQuestionCard: ({ item, onAnswered }: { item: QuestionItem; onAnswered: (text: string) => void }) => (
    <div data-testid="draft">{item.preview?.body}<button type="button" onClick={() => onAnswered('Post items: 1')}>Post it</button></div>
  ),
}))
vi.mock('@/routes/now/use-needs-you-actions', () => ({
  useNeedsYouActions: () => ({ attentionActions: { answer: state.answer, decide: state.decide, markRead: vi.fn() }, referenceProjects: [], stopDialog: null }),
}))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, subtitle, leading, children }: { title: string; subtitle?: ReactNode; leading?: ReactNode; children: ReactNode }) => <main>{leading}<h1>{title}</h1><p data-testid="subtitle">{subtitle}</p>{children}</main>,
  useNewViewPhone: () => true,
}))

import { resetForYouState } from './for-you-store'
import { ForYouPage } from './for-you-page'

const place = { workspace: { id: 'w1', name: 'Ada' }, goal: { id: 'g1', title: 'Checkout speedup' } }
const merge: ForYouItem = {
  key: 'approval:1', kind: 'approve', title: 'Merge PR #412', since: '2026-01-01T09:00:00.000Z', ...place, source: { messageId: 'm412' },
  attention: { key: 'approval:1', kind: 'approval', title: 'Merge PR #412', since: '2026-01-01T09:00:00.000Z', counted: true, managerId: 'w1', actionId: 'm412' },
}
const ask: ForYouItem = {
  key: 'question:q', kind: 'ask', title: 'Where should images be cached?', since: '2026-01-01T09:10:00.000Z', ...place, source: { messageId: 'mq' },
  attention: { key: 'question:q', kind: 'question', title: 'Where should images be cached?', since: 'x', counted: true, questionKey: 'm:w1:mq:g1', options: ['On the CDN', 'In the app'], header: 'Cache' },
}
const publish: ForYouItem = {
  key: 'question:p', kind: 'publish', title: 'Publish the review on #87', since: '2026-01-01T09:20:00.000Z', ...place,
  attention: { key: 'question:p', kind: 'question', title: 'Publish the review on #87', since: 'x', counted: true, questionKey: 'm:w1:mp:g1', options: ['Post review', 'Don’t post'], preview: { kind: 'review', body: 'Stream the rows.' } },
}
const restart: ForYouItem = {
  key: 'restart:w1/g1/p1/r1', kind: 'restart', title: 'Preview with dark mode', since: '2026-01-01T09:30:00.000Z', ...place,
  task: { projectId: 'p1', runId: 'r1' }, previewReady: { at: 'x' },
}
const ci: ForYouItem = {
  key: 'branch:w1/g1/p1/r2', kind: 'branch', title: 'Welcome templates', since: '2026-01-01T09:40:00.000Z', ...place,
  task: { projectId: 'p1', runId: 'r2' }, branchNeed: 'fix-checks', handBack: 'fix-checks',
}

const space = (id: string, name: string, merged: number[] = [], goalsMoving = 0, running = 0): ForYouResponse['workspaces'][number] => ({
  id, name, running, today: 0, briefing: { since: new Date().toISOString(), merged: merged.map((number) => ({ projectId: 'p1', number, title: `Change ${number}` })), goalsDone: 0, goalsMoving },
})
const docs = { workspace: { id: 'w2', name: 'Rook' }, goal: { id: 'g2', title: 'API reference' } }
const docsAsk: ForYouItem = {
  key: 'question:d', kind: 'ask', title: 'Which version is the default?', since: '2026-01-01T09:05:00.000Z', ...docs, source: { messageId: 'md' },
  attention: { key: 'question:d', kind: 'question', title: 'Which version is the default?', since: 'x', counted: true, managerId: 'w2', questionKey: 'm:w2:md:g2', options: ['v2', 'v3'], header: 'Version' },
}
const threeSpaces = () => [space('w1', 'Ada', [409], 2, 3), space('w2', 'Rook', [], 1, 1), space('w3', 'Vale', [88], 0, 0)]
const Landed = () => { const location = useLocation(); return <p data-testid="landed">{location.pathname}{location.hash}</p> }
function view(url = '/w/for-you') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Routes><Route path="/w/for-you" element={<ForYouPage />} /><Route path="*" element={<Landed />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const focus = () => screen.getByRole('article')

beforeEach(() => {
  localStorage.clear()
  resetForYouState()
  state.items = []
  state.questions = []
  state.today = 0
  state.workspaces = [space('w1', 'Ada')]
  for (const fn of [state.decide, state.answer, state.handBack, state.restart, state.keep, state.change]) fn.mockClear()
})
afterEach(cleanup)

describe('ForYouPage, Next up', () => {
  it('shows one focus card, the rest in Up next, and a briefing header from the data', () => {
    state.items = [merge, ask, ci]
    view()
    expect(screen.getByTestId('subtitle').textContent).toMatch(/^3 for you · Since .+ · #409 merged · 3 goals moving$/)
    expect(within(focus()).getByText('Merge PR #412')).toBeTruthy()
    const next = screen.getByRole('region', { name: 'Up next' })
    expect(within(next).getAllByRole('button').map((row) => row.textContent)).toEqual([
      expect.stringContaining('Where should images be cached?'), expect.stringContaining('Welcome templates'),
    ])
    fireEvent.click(within(next).getAllByRole('button')[1]!)
    expect(within(focus()).getByText('Welcome templates')).toBeTruthy()
    expect(screen.getByText(/Moving on its own: 4 running · 1 with the managers/)).toBeTruthy()
  })

  it('links the card to its message in the goal chat', () => {
    state.items = [merge]
    view()
    fireEvent.click(screen.getByRole('link', { name: 'Ada · Checkout speedup' }))
    expect(screen.getByTestId('landed').textContent).toBe('/ws/w1/goals/g1#message-m412')
  })

  it('merges only on a second press', async () => {
    state.items = [merge, ask]
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(state.decide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Press again to approve' }))
    // Sent with For you's context, so the server logs it in the history.
    await waitFor(() => expect(state.decide).toHaveBeenCalledWith(merge.attention, 'approve', { forYou: {
      itemKey: 'approval:1', title: 'Merge PR #412', device: 'phone', ...place, sourceMessageId: 'm412',
    } }))
    // Acted on: the next card comes up.
    expect(within(focus()).getByText('Where should images be cached?')).toBeTruthy()
  })

  it('never publishes a review in one tap: the draft opens first', async () => {
    state.items = [publish]
    state.questions = [{ key: 'm:w1:mp:g1', preview: { kind: 'review', body: 'Stream the rows.' } } as unknown as QuestionItem]
    view()
    expect(within(focus()).queryByRole('button', { name: /Post/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Read the draft' }))
    expect((await screen.findByTestId('draft')).textContent).toContain('Stream the rows.')
    expect(state.answer).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Post it' }))
    await waitFor(() => expect(screen.getByText('Nothing needs you')).toBeTruthy())
  })

  it('asks the manager to restart a preview, and hands a red branch back', async () => {
    state.items = [restart, ci]
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Restart preview' }))
    await waitFor(() => expect(state.restart).toHaveBeenCalledWith('w1', 'g1', { projectId: 'p1', runId: 'r1' }, expect.objectContaining({ itemKey: 'restart:w1/g1/p1/r1', task: { projectId: 'p1', runId: 'r1' } })))
    fireEvent.click(await screen.findByRole('button', { name: 'Let Ada handle it' }))
    await waitFor(() => expect(state.handBack).toHaveBeenCalledWith({ workspaceId: 'w1', goalId: 'g1', projectId: 'p1', runId: 'r2', need: 'fix-checks', forYou: expect.objectContaining({ itemKey: 'branch:w1/g1/p1/r2' }) }))
  })

  it('answers a question with its chip', async () => {
    state.items = [ask]
    view()
    fireEvent.click(screen.getByRole('button', { name: 'On the CDN' }))
    await waitFor(() => expect(state.answer).toHaveBeenCalled())
  })

  it('is calm when nothing needs the user, with the history one tap away', () => {
    state.today = 4
    view()
    expect(screen.getByText('Nothing needs you')).toBeTruthy()
    expect(screen.getByText(/3 goals are moving/)).toBeTruthy()
    expect(screen.queryByRole('article')).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'See what you did today (4) ›' }))
    expect(screen.getByTestId('landed').textContent).toBe('/w/for-you/history')
  })

  it('opens the history from the quiet line under the queue', () => {
    state.items = [ask]
    state.today = 1
    view()
    fireEvent.click(screen.getByRole('link', { name: 'You did 1 thing today ›' }))
    expect(screen.getByTestId('landed').textContent).toBe('/w/for-you/history')
  })

  it('brings a reopened answer back with its options, and changes or keeps it', async () => {
    state.items = [{
      key: 'reopen:act_1', kind: 'ask', title: 'Where should images be cached?', since: '2026-01-01T09:10:00.000Z', ...place,
      reopenedFrom: { actionId: 'act_1', at: '2026-01-01T09:12:00.000Z', what: 'Answered “On the CDN”', reopenedAt: '2026-01-01T09:14:00.000Z' }, options: ['On the CDN', 'In the app'],
    }]
    view()
    expect(within(focus()).getByText(/Reopened from history/).textContent).toContain('Answered “On the CDN” at')
    fireEvent.click(screen.getByRole('button', { name: 'In the app' }))
    await waitFor(() => expect(state.change).toHaveBeenCalledWith('act_1', { text: 'In the app', chosen: 'In the app', device: 'phone' }))
    expect(state.answer).not.toHaveBeenCalled()
  })
})

describe('ForYouPage, workspace stack', () => {
  const cards = () => screen.getAllByRole('link').filter((link) => link.getAttribute('data-slot') === 'for-you-workspace-card')

  it('opens on one card per workspace: count, next item and its briefing; quiet workspaces last', () => {
    state.workspaces = threeSpaces()
    state.items = [merge, docsAsk, ci]
    view()
    expect(screen.getByRole('heading', { name: 'For you' })).toBeTruthy()
    expect(screen.getByTestId('subtitle').textContent).toMatch(/^3 for you · Since .+ · #409 merged · 3 goals moving$/)
    expect(screen.queryByRole('article')).toBeNull()
    expect(cards().map((card) => card.textContent)).toEqual([
      'Ada2Approve · Merge PR #412#409 merged · 2 goals moving',
      'Rook1Answer · Which version is the default?1 goal moving',
      'Valenothing for you#88 merged',
    ])
  })

  it('opens a workspace\'s own For you from its card, with its own briefing and a way back', () => {
    state.workspaces = threeSpaces()
    state.items = [merge, docsAsk, ci]
    view()
    fireEvent.click(cards()[1]!)
    expect(screen.getByRole('heading', { name: 'Rook' })).toBeTruthy()
    expect(screen.getByTestId('subtitle').textContent).toMatch(/^1 for you · Since .+ · 1 goal moving$/)
    expect(within(focus()).getByText('Which version is the default?')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Up next' })).toBeNull()
    fireEvent.click(screen.getByRole('link', { name: 'All workspaces' }))
    expect(cards()).toHaveLength(3)
  })

  it('opens straight into the workspace a deep link names, and returns to the stack once it is clear', async () => {
    state.workspaces = threeSpaces()
    state.items = [merge, docsAsk]
    view('/w/for-you?workspace=w2')
    expect(screen.getByRole('heading', { name: 'Rook' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'v2' }))
    await waitFor(() => expect(state.answer).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('heading', { name: 'For you' })).toBeTruthy())
    expect(cards().map((card) => card.textContent?.startsWith('Ada'))).toContain(true)
  })

  it('skips the stack with one workspace, a deep link included', () => {
    state.items = [merge, ask]
    view('/w/for-you?workspace=w1')
    expect(screen.getByRole('heading', { name: 'For you' })).toBeTruthy()
    expect(within(focus()).getByText('Merge PR #412')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'All workspaces' })).toBeNull()
  })
})
