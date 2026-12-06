import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { questionKey, type AttentionItem, type ManagerSummary } from '@open-mercato/cezar-api-client'
import { ApiError } from '@/api/client'
import type { WorkspacePrediction } from './workspace-predictions'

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
  predictions: { predictions: [] as WorkspacePrediction[], loading: false },
}))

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
vi.mock('./workspace-predictions', async (original) => ({
  ...await original<typeof import('./workspace-predictions')>(),
  useWorkspacePredictions: () => api.predictions,
}))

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

const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What should Sample workspace do next?' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

function queue(text: string) {
  fireEvent.change(input(), { target: { value: text } })
  fireEvent.click(button('Send'))
}

async function send(text: string) {
  queue(text)
  await act(() => vi.advanceTimersByTimeAsync(4_000))
}

const receipt = () => document.querySelector('[data-slot="ws-say-done"]')?.textContent
const open = () => document.querySelector('[data-slot="ws-say-done"] a')?.getAttribute('href')
const suggestions = () => document.querySelector('[data-slot="ws-suggestions"]')
const predictions: WorkspacePrediction[] = [
  { id: 'fix', icon: 'fix', label: 'Fix', title: 'failing CI on PR 12', detail: 'Prefills the request; you press Send', action: { kind: 'prefill', text: 'Fix failing CI on PR 12' } },
  { id: 'open', icon: 'open', label: 'Open', title: 'Paper samples', detail: 'Opens the goal', action: { kind: 'open', to: '/ws/sample-workspace/goals/paper' } },
]

beforeEach(() => {
  vi.useFakeTimers()
  api.goals = []
  api.attention = []
  api.predictions = { predictions: [], loading: false }
  api.sendManagerMessage.mockResolvedValue({ ok: true, routing: null })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('workspace delegation', () => {
  it('asks what to do next and never lists waiting items or the activity line', () => {
    api.goals = [
      goal('paper', 'Paper samples', { attention: attention({ questions: 1, approvals: 1, messageIds: ['shared', 'approve'] }) }),
    ]
    api.attention = [question('shared'), question('workspace-only'), item('review', 'Ready to review')]
    const { container } = renderBrief()
    expect(screen.getByRole('heading', { name: 'What should Sample workspace do next?' })).toBeTruthy()
    expect(input().placeholder).toBe('Describe the work, ask a question, or say “every Monday…”')
    expect(screen.getByText('Becomes a goal, joins one, or asks you to decide')).toBeTruthy()
    expect(button('Send').textContent).toContain('Send')
    expect(container.querySelectorAll('textarea')).toHaveLength(1)
    expect(screen.queryByText(/waiting/)).toBeNull()
    expect(screen.queryByText('Nothing new.')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    expect(suggestions()).toBeNull()
  })

  it('shows predicted rows: a prefill fills and focuses the input without sending, an open row links', async () => {
    api.predictions = { predictions, loading: false }
    renderBrief()
    expect(screen.getByText('Suggested from your workspace')).toBeTruthy()
    const rows = document.querySelectorAll('[data-slot="ws-suggestion"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toBe('Fix: failing CI on PR 12Prefills the request; you press Send')
    expect(rows[1]?.tagName).toBe('A')
    expect(rows[1]?.getAttribute('href')).toBe('/ws/sample-workspace/goals/paper')
    fireEvent.click(rows[0]!)
    expect(input().value).toBe('Fix failing CI on PR 12')
    expect(document.activeElement).toBe(input())
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
  })

  it('renders no rows while predictions load', () => {
    api.predictions = { predictions, loading: true }
    renderBrief()
    expect(suggestions()).toBeNull()
  })

  it('replaces the rows with the answer card and Back to suggestions brings them back', async () => {
    api.predictions = { predictions, loading: false }
    api.goals = [goal('paper', 'Paper samples', { color: 'teal' })]
    api.sendManagerMessage.mockResolvedValue({ routing: {
      kind: 'assistant', text: 'Passed to “Paper samples”.', routedGoal: { workspaceId: workspace.id, goalId: 'paper' },
    } })
    renderBrief()
    queue('Check the guides')
    expect(suggestions()).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(suggestions()).toBeNull()
    const card = document.querySelector('[data-slot="ws-say-done"]')!
    expect(card.textContent).toContain('“Check the guides”')
    expect(card.textContent).toContain('Added to Paper samples')
    expect(screen.getByRole('link', { name: 'Open goal: Paper samples' }).getAttribute('href')).toBe('/ws/sample-workspace/goals/paper')
    fireEvent.click(button('Back to suggestions'))
    expect(document.querySelector('[data-slot="ws-say-done"]')).toBeNull()
    expect(suggestions()).toBeTruthy()
  })

  it('offers Move for a task filed in one of this workspace’s goals', async () => {
    api.goals = [goal('paper', 'Paper samples'), goal('print', 'Print samples')]
    api.linkTaskToGoal.mockResolvedValue({})
    api.sendManagerMessage.mockResolvedValue({ routing: {
      kind: 'assistant', text: 'Sent to Repair the rollers', sourceTasks: [{ projectId: 'sample', runId: 'run-12' }],
      routedGoal: { workspaceId: workspace.id, goalId: 'paper' },
    } })
    renderBrief()
    await send('Repair the rollers')
    expect(receipt()).toContain('Added to Paper samples')
    expect(open()).toBe('/ws/sample-workspace/goals/paper/tasks/sample/run-12')
    expect(screen.getByRole('combobox', { name: 'Move to another goal' })).toBeTruthy()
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
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, 'For Paper samples, check the guides', undefined, undefined, { routeOnly: true })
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
    expect(receipt()).toContain('Sent to Repair the rollers in Paper samples')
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
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, 'Close the paper samples goal', undefined, undefined, { propose: true })
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(open()).toBe('/ws/sample-workspace/chat')
  })

  it('automatically creates a new goal and retries its exact first message on the same goal', async () => {
    const draft = '  Make the trays easier to reload\nPreserve the guide marks  '
    api.createGoal.mockResolvedValue({ goal: { id: 'trays', title: 'Easier tray loading' } })
    api.sendGoalMessage.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({})
    renderBrief()
    await send(draft)
    expect(screen.getByRole('alert').textContent).toContain('couldn’t confirm delivery')
    expect(receipt()).toBeUndefined()
    await act(() => fireEvent.click(button('Retry')))
    expect(receipt()).toContain('New goal: Easier tray loading')
    expect(open()).toBe('/ws/sample-workspace/goals/trays')
    expect(api.createGoal).toHaveBeenCalledOnce()
    expect(api.sendGoalMessage).toHaveBeenCalledTimes(2)
    expect(api.sendGoalMessage.mock.calls[0]).toEqual([workspace.id, 'trays', { text: draft, idempotencyKey: expect.any(String) }])
    expect(api.sendGoalMessage.mock.calls[1]).toEqual(api.sendGoalMessage.mock.calls[0])
    expect(input().value).toBe('')
  })

  it('files the automatic quick task under its existing goal and blocks overlapping sends', async () => {
    let finish!: (value: { runId: string }) => void
    api.createWorkspaceTask.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    api.goals = [goal('quick', 'Quick tasks')]
    api.linkTaskToGoal.mockResolvedValue({})
    renderBrief()
    await send('Bump the fixture lockfile')
    expect(button('Send').disabled).toBe(true)
    fireEvent.keyDown(input(), { key: 'Enter' })
    await act(() => finish({ runId: 'fixture-task' }))
    expect(api.createWorkspaceTask).toHaveBeenCalledExactlyOnceWith(workspace.id, { projectId: 'sample', workflow: 'quick-task', task: 'Bump the fixture lockfile' })
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(api.linkTaskToGoal).toHaveBeenCalledExactlyOnceWith(workspace.id, 'quick', { projectId: 'sample', runId: 'fixture-task' })
    expect(open()).toBe('/ws/sample-workspace/goals/quick/tasks/sample/fixture-task')
  })

  it('uses the queue status in the task receipt', async () => {
    api.goals = [goal('quick', 'Quick tasks')]
    api.linkTaskToGoal.mockResolvedValue({})
    api.createWorkspaceTask.mockResolvedValue({ runId: 'fixture-task', agent: { queuedUntil: '2026-01-03T00:00:00.000Z' } })
    renderBrief()
    await send('Bump the fixture lockfile')
    expect(receipt()).toContain('Queued task: Bump the fixture lockfile')
    expect(open()).toBe('/ws/sample-workspace/goals/quick/tasks/sample/fixture-task')
  })

  it('links an actual task even when filing it fails', async () => {
    api.createWorkspaceTask.mockResolvedValue({ runId: 'fixture-task' })
    api.createGoal.mockRejectedValue(new Error('Could not create goal'))
    renderBrief()
    await send('Bump the fixture lockfile')
    expect(receipt()).toContain('Could not file it under Quick tasks.')
    expect(open()).toBe('/w/tasks/sample/fixture-task')
    expect(api.createWorkspaceTask).toHaveBeenCalledOnce()
  })

  it('keeps the original draft and permits a retry after an explicit rejection', async () => {
    api.createWorkspaceTask.mockRejectedValue(new ApiError(409, 'No slot available'))
    renderBrief()
    await send('  Bump the fixture lockfile  ')
    expect(screen.getByRole('alert').textContent).toContain('No slot available')
    expect(input().value).toBe('  Bump the fixture lockfile  ')
    expect(button('Send').disabled).toBe(false)
    expect(receipt()).toBeUndefined()
  })

  it('does not retry the same draft when the task start is unconfirmed', async () => {
    api.createWorkspaceTask.mockRejectedValue(new ApiError(0, 'Connection dropped'))
    renderBrief()
    await send('Bump the fixture lockfile')
    expect(screen.getByRole('alert').textContent).toContain('Could not confirm whether work started')
    expect(input().value).toBe('Bump the fixture lockfile')
    expect(button('Send').disabled).toBe(true)
    fireEvent.keyDown(input(), { key: 'Enter' })
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.createWorkspaceTask).toHaveBeenCalledOnce()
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
