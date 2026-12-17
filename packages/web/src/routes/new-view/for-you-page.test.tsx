import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AttentionItem, GoalSummary, GoalTaskEntry, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

const state = vi.hoisted(() => ({
  attention: [] as AttentionItem[],
  skipped: [] as AttentionItem[],
  goals: [] as GoalSummary[],
  tasks: {} as Record<string, GoalTaskEntry[]>,
  runs: [] as RunIndexEntry[],
  decide: vi.fn(),
}))

const ws = { id: 'delivery', name: 'Delivery', avatar: 0, projects: ['shop'], followedTasks: [] } as unknown as ManagerSummary

vi.mock('@/api/attention', async (load) => ({ ...(await load<object>()), useAttention: () => ({ data: { items: state.attention, overrides: [], skipped: state.skipped }, isPending: false, isError: false, refetch: vi.fn() }) }))
vi.mock('@/api/queries', () => ({ useRunsIndex: () => ({ data: { runs: state.runs } }) }))
vi.mock('./workspace-index', async (load) => ({
  ...(await load<object>()),
  useWorkspaceIndex: () => ({ workspaces: [ws], goals: new Map([[ws.id, state.goals]]), checklistTasks: new Map([[ws.id, state.tasks]]), routines: new Map(), loading: false, confirmedEmpty: false }),
}))
vi.mock('@/routes/now/use-needs-you-actions', () => ({
  useNeedsYouActions: () => ({ attentionActions: { answer: vi.fn(), decide: state.decide, markRead: vi.fn() }, referenceProjects: [], stopDialog: null }),
}))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) => <main><h1>{title}</h1><p>{subtitle}</p>{children}</main>,
  useNewViewPhone: () => false,
}))
vi.mock('@/routes/manager/manager-avatar', () => ({ ManagerAvatar: () => <span /> }))

import { resetForYouState, updateForYou } from './for-you-store'
import { ForYouPage } from './for-you-page'

const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const goal = (id: string) =>
  ({ id, title: id === 'home' ? 'Workspace home' : id, status: 'active', taskRefs: [], attention: { unread: false, tasks: [], pullRequests: [], decisions: [] } }) as unknown as GoalSummary
/** A synthetic goal task in review, ready to try at `tryIt`. */
const ready = (title: string, tryIt: NonNullable<GoalTaskEntry['tryIt']>, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: 'shop', runId: 'redesign', linkedAt: at(300), title, status: 'review', taskState: 'done', workflow: 'quick-task',
  branch: 'cez/redesign', hasBranchChanges: true, lastActivityAt: at(40), createdAt: at(300), tryIt, ...extra,
})
const run = (id: string, extra: Partial<RunIndexEntry>) =>
  ({ projectId: 'shop', id, title: id, status: 'done', taskState: 'done', archived: false, workflow: 'quick-task', createdAt: at(300), lastActivityAt: at(1), ...extra }) as RunIndexEntry

const Landed = () => <p data-testid="landed">{useLocation().pathname}</p>
function view() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/w/for-you']}>
        <Routes><Route path="/w/for-you" element={<ForYouPage />} /><Route path="*" element={<Landed />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const section = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}`) })
const sections = () => screen.queryAllByRole('region').map((element) => element.getAttribute('data-slot'))

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  localStorage.clear()
  resetForYouState()
  state.attention = []
  state.skipped = []
  state.goals = []
  state.tasks = {}
  state.runs = []
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ goal: {}, item: {} }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ForYouPage', () => {
  it('keeps a skipped card out of Decide and one step away under Skipped (item-cfec0d)', async () => {
    state.skipped = [{ key: 'question:m:delivery:r1', kind: 'question', title: 'Post the #41 review?', since: at(20), counted: true, managerId: 'delivery', skipKey: 'ask:delivery:id:review-41' }]
    view()
    expect(sections()).not.toContain('for-you-decide')
    const link = screen.getByRole('button', { name: /Skipped \(1\)/ })
    fireEvent.pointerDown(link, { button: 0, pointerType: 'mouse' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /Post the #41 review\?/ }))
    await waitFor(() => expect(fetchMock.mock.calls.map(([input]) => String(input)).join(' ')).toContain('/workspace/attention/skips/clear'))
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).includes('/skips/clear'))! as [string, RequestInit]
    expect(JSON.parse(String(init.body))).toEqual({ key: 'ask:delivery:id:review-41' })
  })

  it('lists workspace, goal and Quick tasks questions, each with where it was asked (item-cfec0d)', () => {
    state.attention = [
      { key: 'question:m:delivery:w1', kind: 'question', title: 'Which error tone?', since: at(30), counted: true, managerId: 'delivery', managerName: 'Delivery', questionKey: 'm:delivery:w1' },
      { key: 'question:m:delivery:g1:home', kind: 'question', title: 'How should it roll out?', since: at(20), counted: true, managerId: 'delivery', questionKey: 'm:delivery:g1:home', goalId: 'home', goalTitle: 'Workspace home' },
      // A goal the sidebar index has not loaded yet still shows its name.
      { key: 'question:m:delivery:q1:quick-tasks', kind: 'question', title: 'Docs footer too?', since: at(10), counted: true, managerId: 'delivery', questionKey: 'm:delivery:q1:quick-tasks', goalId: 'quick-tasks', goalTitle: 'Quick tasks' },
    ]
    state.goals = [goal('home')]
    view()
    const decide = section('Decide')
    const row = (title: string) => within(decide).getByText(title).closest('li') ?? within(decide).getByText(title).parentElement!.parentElement!
    expect(row('Which error tone?').textContent).toContain('Workspace chat')
    expect(row('How should it roll out?').textContent).toContain('Workspace home')
    expect(row('Docs footer too?').textContent).toContain('Quick tasks')
  })

  it('stacks Decide, Try it and Since you looked, with an escalated failure and never a retried one', () => {
    state.attention = [
      { key: 'q1', kind: 'question', title: 'Quarantine the checkout test?', since: at(20), counted: true, managerId: 'delivery', goalId: 'home', options: ['Quarantine it', 'Fix it first'] },
      { key: 'cart', kind: 'failed', title: 'Fix the cart badge', since: at(15), counted: false, projectId: 'shop', runId: 'cart', failureCall: { call: 'needs-you', why: 'It needs the CI image you own.', at: at(14) } },
      { key: 'beta', kind: 'failed', title: 'Build beta 215', since: at(10), counted: false, projectId: 'shop', runId: 'beta', failureCall: { call: 'retrying', at: at(9) } },
    ]
    state.goals = [goal('home')]
    state.tasks = { home: [ready('The workspace home redesign', { target: 'preview', label: 'Open the workspace home', note: 'Check it on a long list.', at: at(30) })] }
    state.runs = [run('notes', { finishedAt: at(5), title: 'Release notes drafted' }), run('build', { status: 'running', taskState: 'in_progress' })]
    view()
    expect(sections()).toEqual(['for-you-decide', 'for-you-try', 'for-you-digest'])
    expect(screen.getByText('Three things need you, across your workspaces.')).toBeTruthy()
    const decide = section('Decide')
    expect(within(decide).getByText('Fix the cart badge')).toBeTruthy()
    expect(within(decide).getByText('It needs the CI image you own.')).toBeTruthy()
    expect(screen.queryByText('Build beta 215')).toBeNull()
    expect(within(section('Try it')).getByRole('link', { name: 'Open the workspace home' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Not here, handled without you: one failure the manager is retrying · one task running or queued/ })).toBeTruthy()
  })

  it('puts long answers on their own capped line under a readable title (item-3b15c6)', () => {
    const options = ['Start in the mobile app goal with the phone relay', 'Start in the new workspace view goal', 'Start in the agent accounts goal', 'Start in the release goal with the cache fixes']
    state.attention = [{ key: 'q-long', kind: 'question', title: 'Where should this start?', since: at(20), counted: true, managerId: 'delivery', goalId: 'home', options }]
    state.goals = [goal('home')]
    view()
    const row = document.querySelector('[data-slot="for-you-decide-row"]')!
    expect(row.querySelector('[data-slot="for-you-title"]')!.className).toMatch(/\bmin-w-40\b/)
    const chips = row.querySelector('[data-slot="option-chips"]')!
    expect(chips.className).toContain('basis-full')
    expect(chips.querySelectorAll('[data-slot="for-you-answer"]')).toHaveLength(3)
    expect(chips.querySelector('[data-slot="option-chips-more"]')!.textContent).toBe('+1 more')
    expect(row.querySelector('[data-slot="for-you-open"]')).toBeTruthy()
  })

  it('opens the branch on its Preview tab with its one button', () => {
    state.goals = [goal('home')]
    state.tasks = { home: [ready('Redesign', { target: 'preview', at: at(30) })] }
    view()
    fireEvent.click(screen.getByRole('link', { name: 'Open' }))
    expect(screen.getByTestId('landed').textContent).toBe('/ws/delivery/goals/home/tasks/shop/redesign/preview')
  })

  it('lists a branch that needs the user under Decide and opens it beside the goal chat', () => {
    state.goals = [goal('home')]
    state.tasks = { home: [ready('Checkout fix', { target: 'preview', at: at(30) }, { runId: 'checkout', branch: 'cez/checkout', prNumber: 12, prStatus: 'checks-failing', tryVerdict: { verdict: 'good', at: at(20) } })] }
    view()
    const row = within(section('Decide')).getByText('Checkout fix').closest('article')!
    expect(row.textContent).toContain('Fix CI')
    fireEvent.click(within(row as HTMLElement).getByRole('link', { name: 'Open' }))
    expect(screen.getByTestId('landed').textContent).toBe('/ws/delivery/goals/home/tasks/shop/checkout')
  })

  it('sends Looks good through the try-verdict route and keeps the answer across a reload', async () => {
    state.goals = [goal('home')]
    state.tasks = { home: [ready('Redesign', { target: 'https://preview.example.test/home', label: 'Open the preview', at: at(30) })] }
    view()
    expect(screen.getByRole('link', { name: 'Open the preview' }).getAttribute('target')).toBe('_blank')
    fireEvent.click(screen.getByRole('button', { name: 'Looks good' }))
    await waitFor(() => expect(screen.queryByText('Redesign')).toBeNull())
    const [url, init] = fetchMock.mock.calls.find(([input]) => String(input).includes('try-verdict'))!
    expect(String(url)).toContain('/managers/delivery/goals/home/tasks/shop/redesign/try-verdict')
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ verdict: 'good' })
    cleanup()
    resetForYouState()
    view()
    expect(screen.queryByText('Redesign')).toBeNull()
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
  })

  it('sends Not yet with the optional note', async () => {
    state.goals = [goal('home')]
    state.tasks = { home: [ready('Redesign', { target: 'preview', at: at(30) })] }
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Not yet' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'What is not right yet? (optional)' }), { target: { value: 'The list jumps on load' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send back' }))
    await waitFor(() => expect(screen.queryByText('Redesign')).toBeNull())
    const [, init] = fetchMock.mock.calls.find(([input]) => String(input).includes('try-verdict'))!
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ verdict: 'not-yet', note: 'The list jumps on load' })
  })

  it('asks for a second press before approving', () => {
    state.attention = [{ key: 'm', kind: 'approval', title: 'Merge #2318?', since: at(3), counted: true, managerId: 'delivery', goalId: 'home', actionId: 'merge2318' }]
    state.goals = [goal('home')]
    state.decide.mockResolvedValue(undefined)
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(state.decide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Press again to approve' }))
    expect(state.decide).toHaveBeenCalledWith(expect.objectContaining({ key: 'm' }), 'approve')
  })

  it('folds the digest after four lines and keeps the fold across a reload', () => {
    updateForYou(() => ({ mark: at(120) }))
    state.runs = Array.from({ length: 6 }, (_, position) => run(`r${position}`, { finishedAt: at(10 + position), title: `Finished ${position}` }))
    view()
    const digest = section('Since you looked')
    expect(within(digest).getAllByRole('listitem')).toHaveLength(4)
    fireEvent.click(within(digest).getByRole('button', { name: 'Show two more' }))
    expect(within(section('Since you looked')).getAllByRole('listitem')).toHaveLength(6)
    cleanup()
    resetForYouState()
    view()
    expect(within(section('Since you looked')).getAllByRole('listitem')).toHaveLength(6)
    expect(within(section('Since you looked')).getByRole('button', { name: 'Show less' })).toBeTruthy()
  })

  it('moves the mark only when the user leaves', async () => {
    updateForYou(() => ({ mark: at(120) }))
    state.runs = [run('r', { finishedAt: at(10), title: 'Finished earlier' })]
    const page = view()
    expect(screen.getByText('Finished earlier')).toBeTruthy()
    page.unmount()
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)))
    view()
    expect(screen.queryByText('Finished earlier')).toBeNull()
  })

  it('is calm when nothing needs you, with and without the digest', () => {
    view()
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
    expect(screen.getByText(/show up here\.$/)).toBeTruthy()
    expect(sections()).toEqual([])
    cleanup()
    updateForYou(() => ({ mark: at(120), since: undefined, inside: false }))
    state.runs = [run('r', { finishedAt: at(10), title: 'Finished earlier' })]
    view()
    expect(screen.getByText(/below is what finished meanwhile\.$/)).toBeTruthy()
    expect(sections()).toEqual(['for-you-digest'])
  })
})
