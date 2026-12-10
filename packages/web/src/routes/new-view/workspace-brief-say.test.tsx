import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { questionKey, type AttentionItem, type ManagerSummary } from '@open-mercato/cezar-api-client'
import { ApiError } from '@/api/client'

const api = vi.hoisted(() => ({
  goals: [] as unknown[],
  attention: [] as AttentionItem[],
  createGoal: vi.fn(),
  sendGoalMessage: vi.fn(),
  linkRoutineToGoal: vi.fn(),
  linkTaskToGoal: vi.fn(),
  createWorkspaceTask: vi.fn(),
  getManagerMessages: vi.fn(),
  getManagers: vi.fn(),
  updateManager: vi.fn(),
  sendManagerMessage: vi.fn(),
  reviewReceipt: vi.fn(),
  routeSay: vi.fn(),
}))

vi.mock('@/api/say-route', () => ({ routeSay: api.routeSay }))

vi.mock('@/api/attention', () => ({ useAttention: () => ({ data: { items: api.attention } }) }))
vi.mock('@/api/new-view-runs', () => ({
  useBriefRuns: () => ({ data: { changes: [], changeCounts: { landed: 0, routine: 0, done: 0, waiting_on_you: 0, failed: 0, in_progress: 0 } } }),
}))
vi.mock('@/api/goals', async (original) => ({
  ...await original<typeof import('@/api/goals')>(),
  createGoal: api.createGoal,
  linkRoutineToGoal: api.linkRoutineToGoal,
  linkTaskToGoal: api.linkTaskToGoal,
  sendGoalMessage: api.sendGoalMessage,
  useGoals: () => ({ data: { goals: api.goals } }),
}))
vi.mock('@/api/managers', async (original) => ({
  ...await original<typeof import('@/api/managers')>(),
  createWorkspaceTask: api.createWorkspaceTask,
  getManagerMessages: api.getManagerMessages,
  getManagers: api.getManagers,
  sendManagerMessage: api.sendManagerMessage,
  updateManagerReviewReceipt: api.reviewReceipt,
  useManagerChat: () => ({ messages: [], isSuccess: true }),
  useSetManagerActive: () => ({ mutate: vi.fn() }),
  useUpdateManager: (id: string) => useMutation({ mutationFn: (patch: unknown) => api.updateManager(id, patch) }),
}))
vi.mock('@/api/queries', async (original) => ({
  ...await original<typeof import('@/api/queries')>(),
  useProjects: () => ({ data: { projects: [{ id: 'sample', name: 'Sample project' }] } }),
}))
vi.mock('./new-view-shell', () => ({ useNewViewPhone: () => false }))

import { WorkspaceBrief } from './workspace-brief'

const job = (id: string) => ({ id, name: id, prompt: id, everyMinutes: 60, enabled: true })
const workspace = { id: 'sample-workspace', name: 'Sample workspace', jobs: [job('old')], connectedProjectIds: ['sample'], unread: 4, pendingQuestions: 0 } as unknown as ManagerSummary
const goal = (id: string, title: string, fields: Record<string, unknown> = {}) => ({ id, title, status: 'active', taskRefs: [], ...fields })
const attention = (openCards: { questions: number; approvals: number; messageIds?: string[] }) => ({
  openCards, pullRequests: [], tasks: [], decisions: [], unread: false,
})
const item = (kind: AttentionItem['kind'], key: string, fields: Partial<AttentionItem> = {}): AttentionItem => ({
  key, kind, title: key, counted: true, since: '2026-01-02T03:04:05.000Z', ...fields,
})
const question = (id: string, goalId?: string) => item('question', id, {
  managerId: workspace.id,
  questionKey: questionKey({ kind: 'manager', managerId: workspace.id, messageId: id }),
  ...(goalId ? { goalId } : {}),
})

function renderBrief() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter><WorkspaceBrief workspace={workspace} /></MemoryRouter></QueryClientProvider>)
}

const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What do you want done?' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

function queue(text: string) {
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.click(button('Send'))
}

async function send(text: string) {
  queue(text)
  await act(() => vi.advanceTimersByTimeAsync(4_000))
}

const receipt = () => document.querySelector('[data-slot="ws-say-done"], [data-slot="say-answer"]')?.textContent
const open = () => screen.getByRole('link', { name: /^Open$/ }).getAttribute('href')

beforeEach(() => {
  vi.useFakeTimers()
  api.goals = []
  api.attention = []
  api.sendManagerMessage.mockResolvedValue({ ok: true, routing: null })
  api.routeSay.mockResolvedValue({ target: { workspaceId: workspace.id, workspaceName: workspace.name, paused: false }, sure: true, alternative: null, reason: '' })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.resetAllMocks()
})

const decided = { propose: true, decide: { always: true } }

describe('workspace delegation', () => {
  it('keeps the composer available and hides the questions link when there is no exact open card', () => {
    api.goals = [goal('paper', 'Paper samples', { attention: {
      ...attention({ questions: 0, approvals: 0 }),
      unread: true, pullRequests: [{ projectId: 'sample', number: 2 }],
      tasks: [{ projectId: 'sample', runId: 'failed', failure: 'failed' }],
    } })]
    api.attention = [
      item('review', 'Ready to review'), item('failed', 'Task failed'), item('task', 'Waiting on you'), item('message', 'New message'),
      { ...question('settled'), settled: { why: 'quiet', detail: 'Quiet' } },
      item('question', 'Task question', { projectId: 'sample', runId: 'sample-task' }),
      item('question', 'Other workspace', { managerId: 'other', questionKey: 'm:other:foreign' }),
    ]
    const { container } = renderBrief()
    expect(input().placeholder).toBe('What do you want done?')
    expect(container.querySelectorAll('textarea')).toHaveLength(1)
    expect(screen.getByText('Nothing new.')).toBeTruthy()
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('counts exact cards once across goal and workspace copies and opens a goal that has one', () => {
    api.goals = [
      goal('paper', 'Paper samples', { attention: attention({ questions: 1, approvals: 1, messageIds: ['shared', 'approve'] }) }),
      goal('print', 'Print samples', { attention: attention({ questions: 1, approvals: 0, messageIds: ['shared'] }) }),
    ]
    api.attention = [question('shared'), question('workspace-only')]
    renderBrief()
    const link = screen.getByRole('link', { name: '3 questions waiting · open' })
    expect(link.getAttribute('href')).toBe('/ws/sample-workspace/goals/paper')
  })

  it('opens the exact workspace card when it is the only one', () => {
    api.attention = [question('finish')]
    renderBrief()
    expect(screen.getByRole('link', { name: '1 question waiting · open' }).getAttribute('href')).toBe('/w/now?ws=sample-workspace#now-decision-finish')
  })

  it('counts a goal with the counts-only projection and avoids counting the scoped workspace copy', () => {
    api.goals = [goal('paper', 'Paper samples', { attention: attention({ questions: 1, approvals: 0 }) })]
    api.attention = [question('shared', 'paper')]
    renderBrief()
    expect(screen.getByRole('link', { name: '1 question waiting · open' }).getAttribute('href')).toBe('/ws/sample-workspace/goals/paper')
  })

  it('undoes a queued send and gives Change back the exact draft before dispatch', async () => {
    const draft = '  Fix the paper feed\nKeep envelopes aligned  '
    renderBrief()
    queue(draft)
    expect(screen.getByText('Sending shortly…')).toBeTruthy()
    expect(receipt()).toBeUndefined()
    fireEvent.click(button('Undo'))
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    expect(input().value).toBe(draft)
    fireEvent.click(button('Send'))
    fireEvent.click(button('Change'))
    expect(document.activeElement).toBe(input())
    expect(input().value).toBe(draft)
    api.sendManagerMessage.mockResolvedValue({ routing: {
      kind: 'assistant', text: 'Passed to “Paper samples”.', routedGoal: { workspaceId: workspace.id, goalId: 'paper' },
    } })
    await send('For Paper samples, check the guides')
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, 'For Paper samples, check the guides', undefined, undefined, decided)
    expect(receipt()).toContain('Added to Paper samples')
    expect(open()).toBe('/ws/sample-workspace/goals/paper')
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('cancels the timer on departure and restores the draft on return', async () => {
    const { unmount } = renderBrief()
    queue('Fix the paper feed')
    unmount()
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    renderBrief()
    expect(input().value).toBe('Fix the paper feed')
  })

  it('opens the delivered task in its actual workspace and goal', async () => {
    api.sendManagerMessage.mockResolvedValue({ routing: {
      kind: 'assistant', text: 'Sent to Repair the rollers in Paper samples\n\n[[task:sample/run-12]]',
      sourceTasks: [{ projectId: 'sample', runId: 'run-12' }],
      routedGoal: { workspaceId: 'other-workspace', goalId: 'paper' },
    } })
    renderBrief()
    await send('Fix conflict in 12')
    expect(open()).toBe('/ws/other-workspace/goals/paper/tasks/sample/run-12')
    expect(receipt()).toContain('Started task: Fix conflict in 12')
    expect(api.createWorkspaceTask).not.toHaveBeenCalled()
  })

  it('uses the existing routing choice for ambiguous work', async () => {
    api.sendManagerMessage.mockResolvedValueOnce({ routing: {
      id: 'route-card', kind: 'assistant', text: 'Which goal?',
      ask: { questions: [{
        header: 'Work', question: 'Where should this go?',
        options: [{ label: 'Start in Paper samples' }, { label: 'Leave it' }],
      }] },
    } }).mockResolvedValueOnce({ routing: {
      kind: 'assistant', text: 'Started a quick task in Paper samples',
      sourceTasks: [{ projectId: 'sample', runId: 'run-12' }],
    } })
    renderBrief()
    await send('Fix conflict in 12')
    expect(receipt()).toBeUndefined()
    expect(api.createWorkspaceTask).not.toHaveBeenCalled()
    await act(() => fireEvent.click(button('Start in Paper samples')))
    expect(api.sendManagerMessage).toHaveBeenLastCalledWith(workspace.id, 'Work: Start in Paper samples', undefined, 'route-card')
    expect(open()).toBe('/w/tasks/sample/run-12')
  })

  it('Post selected on a routed review card publishes through review-receipts, not chat', async () => {
    api.sendManagerMessage.mockResolvedValueOnce({ routing: {
      id: 'review-card', kind: 'assistant', text: 'Drafts ready.',
      ask: {
        questions: [{ header: 'Review', question: 'Post these?', options: [{ label: 'Comment' }, { label: "Don't post" }] }],
        preview: {
          kind: 'review', summary: 'One note.',
          recommendation: { state: 'comment', reason: 'Looks good.' },
          items: [{ file: 'a.ts', line: 1, body: 'Check this.' }],
        },
      },
    } })
    api.reviewReceipt.mockResolvedValue({
      message: {
        id: 'review-card', kind: 'assistant', text: 'Drafts ready.', seq: 1, at: '2026-12-04T00:00:00.000Z',
        turn: 'chat', streaming: false, commands: [],
        reviewPublishReceipt: { status: 'posting', action: 'comment', attemptId: 'a', startedAt: '2026-12-04T00:00:00.000Z', prNumber: 1 },
      },
    })
    renderBrief()
    await send('Review the checkout PR')
    await act(() => fireEvent.click(screen.getByRole('button', { name: /Comment with/ })))
    expect(api.reviewReceipt).toHaveBeenCalledWith(
      expect.anything(), workspace.id, 'review-card', expect.objectContaining({
        operation: 'submit',
        answer: expect.stringContaining('Post selected'),
      }),
    )
    expect(api.sendManagerMessage.mock.calls.some((call) => call[3] === 'review-card')).toBe(false)
  })

  it('sends changes to running work through the existing proposal flow', async () => {
    renderBrief()
    await send('Close the paper samples goal')
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, 'Close the paper samples goal', undefined, undefined, decided)
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(open()).toBe('/ws/sample-workspace/chat')
  })

  it('sends new work through the shared router and starts it at once, never filing it by local rules (item-7fb3fc)', async () => {
    api.goals = [goal('quick', 'Quick tasks')]
    api.sendManagerMessage.mockResolvedValue({ messageId: 'm1', routing: {
      kind: 'assistant', text: 'Started as a quick task.',
      sourceTasks: [{ projectId: 'sample', runId: 'run-7' }], routedGoal: { workspaceId: workspace.id, goalId: 'quick' },
    } })
    renderBrief()
    await send('Make the trays easier to reload')
    expect(api.routeSay).toHaveBeenCalledExactlyOnceWith('Make the trays easier to reload', workspace.id)
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, 'Make the trays easier to reload', undefined, undefined, decided)
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(api.createWorkspaceTask).not.toHaveBeenCalled()
    expect(api.sendGoalMessage).not.toHaveBeenCalled()
    expect(receipt()).toContain('Started task: Make the trays easier to reload')
    expect(open()).toBe('/ws/sample-workspace/goals/quick/tasks/sample/run-7')
    expect(screen.getByRole('button', { name: 'Move this task to another goal' })).toBeTruthy()
    expect(input().value).toBe('')
  })

  it('asks inline when the router cannot tell where it goes, and sends only after a pick (item-7fb3fc)', async () => {
    api.routeSay.mockResolvedValue({ target: null, sure: false, alternative: null, reason: '', ask: { question: 'Where should “Bump the fixture lockfile” go?', choices: [
      { label: 'Add it to “Paper samples”', choice: 'add-to-goal' },
      { label: 'Make it a quick task', choice: 'quick-task' },
    ] } })
    renderBrief()
    await send('Bump the fixture lockfile')
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    expect(api.createWorkspaceTask).not.toHaveBeenCalled()
    expect(input().value).toBe('Bump the fixture lockfile')
    const ask = screen.getByRole('group', { name: 'Where should “Bump the fixture lockfile” go?' })
    await act(() => fireEvent.click(within(ask).getByRole('button', { name: 'Make it a quick task' })))
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, 'Bump the fixture lockfile', undefined, undefined, { propose: true, decide: { always: true, choice: 'quick-task' } })
    expect(api.routeSay).toHaveBeenCalledOnce()
    expect(screen.queryByRole('group', { name: /Where should/ })).toBeNull()
  })

  it('keeps the original draft and permits a retry after a rejected send', async () => {
    api.sendManagerMessage.mockRejectedValue(new ApiError(409, 'No slot available'))
    renderBrief()
    await send('  Bump the fixture lockfile  ')
    expect(screen.getByRole('alert').textContent).toContain('No slot available')
    expect(input().value).toBe('  Bump the fixture lockfile  ')
    expect(button('Send').disabled).toBe(false)
    expect(receipt()).toBeUndefined()
  })

  it('waits for explicit routine approval and preserves current jobs and the fitting goal', async () => {
    api.goals = [goal('paper', 'Paper samples')]
    api.getManagers.mockResolvedValue({ managers: [{ id: workspace.id, jobs: [job('old'), job('added-meanwhile')] }] })
    api.updateManager.mockResolvedValue({ jobs: [job('old'), job('added-meanwhile'), job('new')] })
    api.linkRoutineToGoal.mockResolvedValue({})
    renderBrief()
    await send('Check paper samples every day')
    expect(api.updateManager).not.toHaveBeenCalled()
    expect(receipt()).toBeUndefined()
    fireEvent.click(button('Enable routine'))
    expect(api.updateManager).not.toHaveBeenCalled()
    await act(() => fireEvent.click(button('Confirm and enable')))
    expect(receipt()).toContain('Enabled Check paper samples in Paper samples')
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(api.linkRoutineToGoal).toHaveBeenCalledWith(workspace.id, 'paper', { kind: 'manager-job', jobId: 'new' })
    expect(api.updateManager.mock.calls[0]?.[1].jobs.map((entry: { id?: string }) => entry.id)).toEqual(['old', 'added-meanwhile', undefined])
  })
})
