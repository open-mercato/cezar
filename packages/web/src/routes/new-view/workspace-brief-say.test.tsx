import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AttentionItem, BriefRunsResponse, GoalSummary, ManagerSummary } from '@open-mercato/cezar-api-client'

const api = vi.hoisted(() => ({
  goals: { data: undefined as unknown, isError: false, refetch: vi.fn() } as Record<string, unknown>,
  brief: undefined as BriefRunsResponse | undefined,
  attention: [] as AttentionItem[],
  markSeen: vi.fn(),
  runJob: vi.fn(),
  createGoal: vi.fn(),
  sendGoalMessage: vi.fn(),
  linkRoutineToGoal: vi.fn(),
  linkTaskToGoal: vi.fn(),
  createWorkspaceTask: vi.fn(),
  getManagers: vi.fn(),
  updateManager: vi.fn(),
  sendManagerMessage: vi.fn(),
}))

vi.mock('@/api/attention', () => ({ useAttention: () => ({ data: { items: api.attention } }) }))
vi.mock('@/api/client', async (original) => ({
  ...await original<typeof import('@/api/client')>(),
  runManagerJobNow: api.runJob,
}))
vi.mock('@/api/goals', () => ({
  createGoal: api.createGoal,
  getGoalDetail: vi.fn(),
  goalQueryKeys: {
    list: (id: string) => ['goals', id],
    routines: (id: string) => ['routines', id],
    detail: (id: string, goal: string) => ['goals', id, goal],
    messages: (id: string, goal: string) => ['goals', id, goal, 'messages'],
  },
  linkRoutineToGoal: api.linkRoutineToGoal,
  linkTaskToGoal: api.linkTaskToGoal,
  sendGoalMessage: api.sendGoalMessage,
  useGoals: () => api.goals,
}))
vi.mock('@/api/managers', () => ({
  MANAGER_SEND_TIMEOUT_MS: 30_000,
  createWorkspaceTask: api.createWorkspaceTask,
  getManagers: api.getManagers,
  sendManagerMessage: api.sendManagerMessage,
  useManagerChat: () => ({ messages: [], isSuccess: true }),
  useSetManagerActive: () => ({ mutate: vi.fn() }),
  useUpdateManager: (id: string) => useMutation({ mutationFn: (patch: unknown) => api.updateManager(id, patch) }),
}))
vi.mock('@/api/new-view-runs', async (original) => ({
  ...await original<typeof import('@/api/new-view-runs')>(),
  useBriefRuns: () => ({ data: api.brief }),
}))
vi.mock('@/api/queries', () => ({
  useProjects: () => ({ data: { projects: [{ id: 'shop', name: 'Shop' }] } }),
}))
vi.mock('./seen-at', () => ({ useSeenAt: () => [null, api.markSeen] }))
vi.mock('./workspace-hint', () => ({ WorkspaceHint: () => null }))
vi.mock('./new-view-sidebar', () => ({ openClosedWorkspacesSection: vi.fn() }))

import { WorkspaceBrief } from './workspace-brief'

const job = (id: string) => ({ id, name: id, prompt: id, everyMinutes: 60, enabled: true })
const workspace = (over: Partial<ManagerSummary> = {}) =>
  ({ id: 'ws', name: 'Shop', jobs: [job('old')], connectedProjectIds: ['shop'], projects: 'all', unread: 0, pendingQuestions: 0, ...over }) as unknown as ManagerSummary
const goal = (over: Partial<GoalSummary>) =>
  ({ id: 'g', title: 'Goal', status: 'active', taskCount: 0, waitingTaskCount: 0, taskRefs: [], ...over }) as unknown as GoalSummary

function GoalDraftProbe() {
  const { pathname, search, state } = useLocation()
  return <output data-slot="goal-draft">{JSON.stringify({ pathname, search, state })}</output>
}

function renderBrief(ws = workspace()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ws/ws']}>
        <Routes>
          <Route path="/ws/ws" element={<WorkspaceBrief workspace={ws} />} />
          <Route path="/ws/ws/goals/new" element={<GoalDraftProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Say `text`, then pick the preview's kind. */
async function say(text: string, kind?: 'Goal' | 'Routine' | 'One-off task') {
  fireEvent.change(screen.getByLabelText('Say what you want'), { target: { value: text } })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })))
  if (kind) fireEvent.click(screen.getByRole('radio', { name: kind }))
}
const yes = () => document.querySelector<HTMLButtonElement>('[data-slot="ws-say-yes"]')
const done = () => document.querySelector('[data-slot="ws-say-done"]')?.textContent ?? ''

beforeEach(() => {
  api.goals = { data: { goals: [] }, isError: false, refetch: vi.fn() }
  api.attention = []
  api.brief = {
    candidates: [], changes: [], enabledRoutineCount: 0, failedRoutineCount: 0, failedRoutines: [], goalDecisionCount: 0, goalDecisions: [],
    changeCounts: { landed: 0, routine: 0, done: 0, failed: 0, in_progress: 0, waiting_on_you: 0 },
  }
  api.sendManagerMessage.mockResolvedValue({ ok: true, attachments: 0, routing: null })
})
afterEach(() => {
  cleanup()
  for (const value of Object.values(api)) if (vi.isMockFunction(value)) value.mockReset()
})

describe('the brief’s status lines', () => {
  it('says the goals did not load instead of "Nothing needs you", with a retry', () => {
    const refetch = vi.fn()
    api.goals = { data: undefined, isError: true, refetch }
    renderBrief()
    expect(document.querySelector('[data-slot="ws-goals-error"]')).toBeTruthy()
    expect(screen.queryByText('Nothing needs you.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalledOnce()
  })

  it('says nothing needs you once the goals loaded empty', () => {
    renderBrief()
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
  })

  it('links specific pending decisions to their exact targets and keeps settled or foreign items out', () => {
    const base = { counted: true, since: '2026-12-03T08:00:00.000Z' }
    api.goals = { data: { goals: [goal({ id: 'release', taskRefs: [{ projectId: 'shop', runId: 'task', linkedAt: base.since }] })] } }
    api.attention = [
      { ...base, key: 'workspace-ask', kind: 'question', title: 'Unpause the workspace?', managerId: 'ws', questionKey: 'm:ws:workspace-ask' },
      { ...base, key: 'task-ask', kind: 'question', title: 'Use UTC?', projectId: 'shop', runId: 'task' },
      { ...base, key: 'foreign-ask', kind: 'question', title: 'Wrong workspace?', managerId: 'other' },
      { ...base, key: 'settled', kind: 'question', title: 'Answered already?', managerId: 'ws', settled: { why: 'quiet', detail: 'Quiet' } },
    ]
    api.brief!.goalDecisions = [{ goalId: 'release', goalTitle: 'Release', messageId: 'later-ask', title: 'Ship the fallback?', at: base.since }]
    api.brief!.goalDecisionCount = 1
    renderBrief()
    expect(screen.getByRole('link', { name: /Ship the fallback/ }).getAttribute('href')).toBe('/ws/ws/goals/release#decision-later-ask')
    expect(screen.getByRole('link', { name: /Unpause the workspace/ }).getAttribute('href')).toBe('/w/now?ws=ws#now-decision-workspace-ask')
    expect(screen.getByRole('link', { name: /Use UTC/ }).getAttribute('href')).toBe('/ws/ws/goals/release/tasks/shop/task#ask')
    expect(screen.queryByText('Wrong workspace?')).toBeNull()
    expect(screen.queryByText('Answered already?')).toBeNull()
  })

  it('lists specific landed work and routine outcomes, then advances the existing seen cursor', () => {
    const at = '2026-12-03T08:15:00.000Z'
    api.brief!.changeCounts = { ...api.brief!.changeCounts, landed: 1, routine: 3 }
    api.brief!.changes = [
      { kind: 'task', projectId: 'shop', runId: 'landed', title: 'Improve checkout totals', at, taskState: 'landed', prNumber: 52 },
      { kind: 'routine', routineId: 'job:nightly', runId: 'latest', goalId: null, name: 'Nightly check', at, outcome: 'done', summary: 'Updated lockfile', destination: { kind: 'none', label: 'Nothing posted' } },
    ]
    renderBrief()
    fireEvent.click(screen.getByRole('button', { name: 'One change landed, routines reported 3 times' }))
    expect(screen.getByRole('link', { name: /Improve checkout totals/ }).getAttribute('href')).toBe('/w/tasks/shop/landed')
    expect(screen.getByRole('link', { name: /Nightly check.*Updated lockfile/ }).getAttribute('href')).toBe('/ws/ws/routines?routine=job%3Anightly')
    expect(screen.getByText('Showing the latest 2 of 4 changes.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mark as seen' }))
    expect(api.markSeen).toHaveBeenCalledExactlyOnceWith(at)
    expect(screen.queryByText('Improve checkout totals')).toBeNull()
  })

  it('opens a failed run and guards its Rerun while the request is in flight', async () => {
    const failure = {
      kind: 'routine', routineId: 'job:old', runId: 'nightly-run', goalId: 'release', name: 'Nightly tests',
      at: '2026-12-03T04:15:00.000Z', outcome: 'failed', summary: 'Unit tests failed',
      destination: { kind: 'message', label: 'Posted in release', goalId: 'release', messageId: 'nightly-run' },
      source: { kind: 'manager-job', managerId: 'ws', jobId: 'old' }, canRerun: true,
    } as const
    api.brief!.failedRoutines = [failure]
    api.brief!.failedRoutineCount = 1
    let resolve!: (value: { queued: boolean }) => void
    api.runJob.mockImplementation(() => new Promise((settle) => { resolve = settle }))
    renderBrief()
    expect(screen.getByText('Unit tests failed')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open failed run' }).getAttribute('href')).toBe('/ws/ws/goals/release#message-nightly-run')
    const rerun = screen.getByRole('button', { name: 'Rerun' })
    fireEvent.click(rerun)
    fireEvent.click(rerun)
    expect(api.runJob).toHaveBeenCalledExactlyOnceWith('ws', 'old')
    resolve({ queued: true })
    expect(await screen.findByText('Queued')).toBeTruthy()
  })

  it('counts the Brief projection’s enabled routines, automations included', () => {
    api.brief!.enabledRoutineCount = 2
    renderBrief()
    expect(document.querySelector('[data-slot="ws-set-routines"]')?.textContent).toContain('2')
  })
})

describe('the say line’s create flows', () => {
  it('starts a goal and opens its chat with what was said', async () => {
    api.createGoal.mockResolvedValue({ goal: { id: 'g1', title: 'Faster checkout' } })
    api.sendGoalMessage.mockResolvedValue({})
    renderBrief()
    await say('make checkout faster', 'Goal')
    fireEvent.click(yes()!)
    await waitFor(() => expect(done()).toContain('Started the goal “Faster checkout”'))
    expect(api.createGoal).toHaveBeenCalledWith('ws', expect.objectContaining({ purpose: 'make checkout faster' }))
    expect(api.sendGoalMessage).toHaveBeenCalledWith('ws', 'g1', { text: 'make checkout faster', idempotencyKey: expect.any(String) })
  })

  it('retries the exact first message on the same goal after a failed send', async () => {
    const text = '  make checkout faster\nkeep guest checkout  '
    api.createGoal.mockResolvedValue({ goal: { id: 'g1', title: 'Faster checkout' } })
    api.sendGoalMessage.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({})
    renderBrief()
    await say(text, 'Goal')
    fireEvent.click(yes()!)
    expect((await screen.findByRole('alert')).textContent).toContain('couldn’t confirm delivery')
    expect(screen.getByText(text, { normalizer: (value) => value }).textContent).toBe(text)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(done()).toContain('Started the goal “Faster checkout”'))
    expect(api.createGoal).toHaveBeenCalledTimes(1)
    expect(api.sendGoalMessage).toHaveBeenCalledTimes(2)
    expect(api.sendGoalMessage).toHaveBeenNthCalledWith(1, 'ws', 'g1', { text, idempotencyKey: expect.any(String) })
    expect(api.sendGoalMessage.mock.calls[1]).toEqual(api.sendGoalMessage.mock.calls[0])
  })

  it('a routine needs a second press, and keeps a job added since this render', async () => {
    api.getManagers.mockResolvedValue({ managers: [{ id: 'ws', jobs: [job('old'), job('added-meanwhile')] }] })
    api.updateManager.mockResolvedValue({ jobs: [job('old'), job('added-meanwhile'), job('new')] })
    api.createGoal.mockResolvedValue({ goal: { id: 'g2', title: 'Check deps' } })
    api.linkRoutineToGoal.mockResolvedValue({})
    renderBrief()
    await say('check deps every day', 'Routine')
    fireEvent.click(yes()!)
    expect(api.updateManager).not.toHaveBeenCalled()
    fireEvent.click(yes()!)
    await waitFor(() => expect(done()).toContain('Started the recurring goal'))
    const sent = api.updateManager.mock.calls[0]![1] as { jobs: Array<{ id?: string }> }
    expect(sent.jobs.map((entry) => entry.id)).toEqual(['old', 'added-meanwhile', undefined])
    expect(api.linkRoutineToGoal).toHaveBeenCalledWith('ws', 'g2', { kind: 'manager-job', jobId: 'new' })
  })

  it('adds a routine to a goal it fits instead of starting one', async () => {
    api.goals = { data: { goals: [goal({ id: 'deps', title: 'Dependency health' })] }, isError: false, refetch: vi.fn() }
    api.getManagers.mockResolvedValue({ managers: [{ id: 'ws', jobs: [job('old')] }] })
    api.updateManager.mockResolvedValue({ jobs: [job('old'), job('new')] })
    api.linkRoutineToGoal.mockResolvedValue({})
    renderBrief()
    await say('check dependency health every day', 'Routine')
    fireEvent.click(yes()!)
    fireEvent.click(yes()!)
    await waitFor(() => expect(done()).toContain('to “Dependency health”'))
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(api.linkRoutineToGoal).toHaveBeenCalledWith('ws', 'deps', { kind: 'manager-job', jobId: 'new' })
  })

  it('passes the current goal draft through history state without exposing it in the URL', () => {
    const text = '  Keep checkout ready\nKeep the “raw” & original text  '
    renderBrief()
    fireEvent.change(screen.getByLabelText('Say what you want'), { target: { value: text } })
    fireEvent.click(screen.getByRole('link', { name: 'New goal page' }))
    expect(JSON.parse(screen.getByRole('status').textContent!)).toEqual({
      pathname: '/ws/ws/goals/new', search: '', state: { goalDraft: { title: expect.stringMatching(/^Keep checkout ready/), kind: 'ongoing', purpose: text } },
    })
  })

  it('opens the routed task directly without a one-off preview', async () => {
    api.sendManagerMessage.mockResolvedValueOnce({ routing: {
      kind: 'assistant',
      text: 'Sent to Repair checkout in Safer checkout\n\n[[task:shop/run-12]]',
      sourceTasks: [{ projectId: 'shop', runId: 'run-12' }],
      routedGoal: { workspaceId: 'owner-ws', goalId: 'safer-checkout' },
    } })
    renderBrief()
    await say('fix conflict in 2641')
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('ws', 'fix conflict in 2641', undefined, undefined, { routeOnly: true })
    expect(done()).toContain('Sent to Repair checkout in Safer checkout')
    expect(screen.getByRole('link', { name: 'Open task' }).getAttribute('href')).toBe('/ws/owner-ws/goals/safer-checkout/tasks/shop/run-12')
    expect(yes()).toBeNull()
    expect(api.createWorkspaceTask).not.toHaveBeenCalled()
  })

  it('sends an ownerless PR choice back to the routing card', async () => {
    api.sendManagerMessage.mockResolvedValueOnce({ routing: {
      id: 'routing-card',
      kind: 'assistant',
      text: 'PR #2641 has no owning task. Start new work in a goal?',
      ask: { questions: [{
        header: 'Work',
        question: 'PR #2641 has no owning task. Start new work in a goal?',
        options: [{ label: '1. Start in Safer checkout' }, { label: 'Leave it' }],
      }] },
    } }).mockResolvedValueOnce({ routing: {
      kind: 'assistant',
      text: 'Started a quick task in Safer checkout',
      sourceTasks: [{ projectId: 'shop', runId: 'run-12' }],
    } })
    renderBrief()
    await say('fix conflict in 2641')
    expect(api.sendManagerMessage).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: '1. Start in Safer checkout' }))
    await waitFor(() => expect(done()).toContain('Started a quick task in Safer checkout'))
    expect(api.sendManagerMessage).toHaveBeenLastCalledWith('ws', 'Work: 1. Start in Safer checkout', undefined, 'routing-card')
    expect(api.createWorkspaceTask).not.toHaveBeenCalled()
  })

  it('starts a workspace task and files it under Quick tasks', async () => {
    api.createWorkspaceTask.mockResolvedValue({ runId: 'r1' })
    api.createGoal.mockResolvedValue({ goal: { id: 'quick', title: 'Quick tasks' } })
    api.linkTaskToGoal.mockResolvedValue({})
    renderBrief()
    await say('bump the lockfile', 'One-off task')
    fireEvent.click(yes()!)
    await waitFor(() => expect(done()).toContain('filed under Quick tasks'))
    expect(api.createWorkspaceTask).toHaveBeenCalledWith('ws', { projectId: 'shop', workflow: 'quick-task', task: 'bump the lockfile' })
    expect(api.linkTaskToGoal).toHaveBeenCalledWith('ws', 'quick', { projectId: 'shop', runId: 'r1' })
  })

  it('reuses an open Quick tasks goal', async () => {
    api.goals = { data: { goals: [goal({ id: 'quick', title: 'Quick tasks' })] }, isError: false, refetch: vi.fn() }
    api.createWorkspaceTask.mockResolvedValue({ runId: 'r1' })
    api.linkTaskToGoal.mockResolvedValue({})
    renderBrief()
    await say('bump the lockfile', 'One-off task')
    fireEvent.click(yes()!)
    await waitFor(() => expect(done()).toContain('filed under Quick tasks'))
    expect(api.createGoal).not.toHaveBeenCalled()
  })

  it('says a started task could not be filed, and offers no retry that would start a second one', async () => {
    api.createWorkspaceTask.mockResolvedValue({ runId: 'r1' })
    api.createGoal.mockRejectedValue(new Error('goals down'))
    renderBrief()
    await say('bump the lockfile', 'One-off task')
    fireEvent.click(yes()!)
    await waitFor(() => expect(done()).toContain('It could not be filed under Quick tasks.'))
    expect(yes()).toBeNull()
    expect(api.createWorkspaceTask).toHaveBeenCalledOnce()
  })

  it('does not start a task twice while the first press is in flight', async () => {
    let resolve!: (value: { runId: string }) => void
    api.createWorkspaceTask.mockReturnValue(new Promise((settle) => { resolve = settle }))
    api.createGoal.mockResolvedValue({ goal: { id: 'quick', title: 'Quick tasks' } })
    api.linkTaskToGoal.mockResolvedValue({})
    renderBrief()
    await say('bump the lockfile', 'One-off task')
    fireEvent.click(yes()!)
    await waitFor(() => expect(yes()!.disabled).toBe(true))
    fireEvent.click(yes()!)
    resolve({ runId: 'r1' })
    await waitFor(() => expect(done()).toContain('filed under Quick tasks'))
    expect(api.createWorkspaceTask).toHaveBeenCalledOnce()
  })

  it('a failure before anything started keeps the preview for a retry', async () => {
    api.createWorkspaceTask.mockRejectedValue(new Error('no slot'))
    renderBrief()
    await say('bump the lockfile', 'One-off task')
    fireEvent.click(yes()!)
    await waitFor(() => expect(yes()!.disabled).toBe(false))
    expect(done()).toBe('')
  })
})
