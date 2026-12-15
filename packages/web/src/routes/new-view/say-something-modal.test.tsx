import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@open-mercato/cezar-api-client'
import type { ManagerSummary, SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'
import { ApiError } from '@/api/client'

const api = vi.hoisted(() => ({
  workspaces: [] as unknown[],
  routeSay: vi.fn(),
  getGoals: vi.fn(),
  sendGoalMessage: vi.fn(),
  createGoal: vi.fn(),
  sendManagerMessage: vi.fn(),
  createManager: vi.fn(),
  setActive: vi.fn(),
  linkTask: vi.fn(),
  predictions: { predictions: [] as unknown[], loading: false },
  predictedFor: [] as unknown[],
  connected: [{ id: 'sample' }] as unknown[],
  chat: [] as unknown[],
}))


// Options are the repo's Radix Select (design guardian: no native <select>); jsdom has no scrollIntoView.
Element.prototype.scrollIntoView = () => {}
/** The answer card's quiet Move (move-landed.tsx), a Radix menu: it opens on pointer down. */
async function pickMove(option: RegExp) {
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Move this task to another goal' }), { button: 0, ctrlKey: false })
  fireEvent.click(screen.getByRole('menuitem', { name: option }))
  await act(async () => { await vi.advanceTimersByTimeAsync(10) })
}

function pickOption(name: string, option: RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

vi.mock('@/api/say-route', () => ({ routeSay: api.routeSay }))
vi.mock('./new-view-sidebar', () => ({ useWorkspaces: () => ({ workspaces: api.workspaces, loading: false, confirmedEmpty: api.workspaces.length === 0 }) }))
vi.mock('@/api/goals', async (original) => {
  const { useQuery } = await import('@tanstack/react-query')
  return {
    ...await original<typeof import('@/api/goals')>(),
    getGoals: api.getGoals,
    // The real hook calls the module's own getGoals, past this mock.
    useGoals: (id: string | undefined) => useQuery({ queryKey: ['test-goals', id], queryFn: () => api.getGoals(id), enabled: Boolean(id) }),
    sendGoalMessage: api.sendGoalMessage,
    createGoal: api.createGoal,
    linkTaskToGoal: api.linkTask,
  }
})
vi.mock('@/api/managers', async (original) => ({
  ...await original<typeof import('@/api/managers')>(),
  sendManagerMessage: api.sendManagerMessage,
  createManager: api.createManager,
  useSetManagerActive: () => ({ mutate: api.setActive, isPending: false }),
  useManagerChat: (_id: string, enabled = true) => ({ messages: enabled ? api.chat : [] }),
}))
vi.mock('@/api/queries', async (original) => ({
  ...await original<typeof import('@/api/queries')>(),
  useProjects: () => ({ data: { bootProject: 'sample', projects: [{ id: 'sample', name: 'sample-repo', status: 'ok' }] } }),
  useProviderStatus: () => ({ data: { providers: [{ provider: 'codex', status: 'connected' }] } }),
}))
vi.mock('./workspace-predictions', () => ({
  MAX_PREDICTIONS: 3,
  useWorkspacePredictions: (workspace: unknown, options: unknown) => { api.predictedFor.push([workspace, options]); return api.predictions },
}))
vi.mock('./use-workspace-workflows', () => ({ resolveWorkspaceProjects: () => api.connected, useWorkspaceWorkflows: () => ({ allItems: [{ workflow: { name: 'bugfix' } }] }) }))

import { SaySomethingModal } from './say-something-modal'
import { openSaySomething, resetSaySomething, useSayFlash } from './say-something-store'

const ws = (id: string, name: string, fields: Partial<ManagerSummary> = {}) => ({ id, name, avatar: 1, createdAt: '2026-01-01T00:00:00.000Z', ...fields }) as ManagerSummary
const alpha: SayTarget = { workspaceId: 'alpha', workspaceName: 'Alpha', goalId: 'login', goalTitle: 'Login flow', paused: false }
const beta: SayTarget = { workspaceId: 'beta', workspaceName: 'Beta', paused: false }
const routeTo = (answer: Omit<SayRouteResponse, 'reason'> & { reason?: string }) => api.routeSay.mockResolvedValue({ reason: '', ...answer })

function FlashProbe() {
  const flash = useSayFlash()
  return <span data-testid="flash">{flash ? `${flash.workspaceId}:${flash.goalId ?? ''}` : ''}</span>
}

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>
}

function renderModal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/ws/alpha']}><SaySomethingModal /><FlashProbe /><LocationProbe /></MemoryRouter></QueryClientProvider>)
}

const fixCi = { id: 'ci', icon: 'fix', label: 'Fix', title: 'failing CI on PR 12', detail: 'Prefills the request; you press Send', action: { kind: 'prefill', text: 'Fix failing CI on PR 12' } }
const openGoal = { id: 'pr', icon: 'review', label: 'Review', title: 'changes requested on PR 9', detail: 'Opens the goal', action: { kind: 'open', to: '/ws/alpha/goals/login' } }
const suggestions = () => document.querySelector('[data-slot="ws-suggestions"]')

const input = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What do you want done?' })
const routeLine = () => document.querySelector<HTMLElement>('[data-slot="say-route"]')!

async function open() {
  await act(async () => { openSaySomething() })
}

async function type(text: string) {
  fireEvent.change(input(), { target: { value: text, selectionStart: text.length } })
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
}

async function sendAndWait() {
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await act(async () => { await vi.advanceTimersByTimeAsync(4_100) })
}

beforeEach(() => {
  vi.useFakeTimers()
  resetSaySomething()
  api.workspaces = [ws('alpha', 'Alpha'), ws('beta', 'Beta')]
  api.routeSay.mockReset()
  routeTo({ target: alpha, sure: true, alternative: null })
  api.getGoals.mockReset().mockImplementation(async (id: string) => ({ goals: id === 'alpha' ? [{ id: 'login', title: 'Login flow', status: 'active' }] : [{ id: 'search', title: 'Search speed', status: 'active' }] }))
  api.sendGoalMessage.mockReset().mockResolvedValue({})
  api.sendManagerMessage.mockReset().mockResolvedValue({})
  api.createManager.mockReset()
  api.createGoal.mockReset()
  api.setActive.mockReset()
  api.linkTask.mockReset()
  api.predictions = { predictions: [], loading: false }
  api.predictedFor = []
  api.connected = [{ id: 'sample' }]
  api.chat = []
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('SaySomethingModal', () => {
  it('closes on Esc and keeps the draft for the next open', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await open()
    expect(input().value).toBe('Fix the login redirect')
  })

  it('shows where the text goes, from routeSay with the current workspace', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    expect(api.routeSay).toHaveBeenLastCalledWith('Fix the login redirect', 'alpha')
    expect(routeLine().textContent).toContain('Goes to')
    expect(routeLine().textContent).toContain('Alpha›Login flow')
    expect(within(routeLine()).queryByText('best guess')).toBeNull()
  })

  it('shows why cezar routed it there, and drops the reason once pinned', async () => {
    routeTo({ target: alpha, sure: true, alternative: null, reason: 'as a message · matches “login”' })
    renderModal()
    await open()
    await type('Fix the login redirect')
    expect(document.querySelector('[data-slot="say-reason"]')?.textContent).toBe('as a message · matches “login”')
    fireEvent.click(within(routeLine()).getByRole('button', { name: /Alpha/ }))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    fireEvent.click(screen.getByRole('option', { name: /Search speed/ }))
    expect(document.querySelector('[data-slot="say-reason"]')).toBeNull()
  })

  it('changes the target from the picker, and Let cezar choose hands it back', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    fireEvent.click(screen.getByRole('button', { name: /Alpha/ }))
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    const picker = screen.getByRole('listbox', { name: 'Choose where it goes' })
    fireEvent.click(within(within(picker).getByRole('group', { name: 'Beta' })).getByRole('option', { name: /Search speed/ }))
    expect(routeLine().textContent).toContain('Beta›Search speed')
    // Pinned: more typing does not move it.
    api.routeSay.mockClear()
    await type('Fix the login redirect on Safari')
    expect(api.routeSay).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Let cezar choose' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(routeLine().textContent).toContain('Alpha›Login flow')
  })

  it('changes the target by typing @, and drops the @word once picked', async () => {
    renderModal()
    await open()
    await type('Make search faster @be')
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    const picker = screen.getByRole('listbox', { name: 'Choose where it goes' })
    expect(within(picker).queryByRole('group', { name: 'Alpha' })).toBeNull()
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(input().value).toBe('Make search faster ')
    expect(routeLine().textContent).toContain('Beta›Workspace chat')
    expect(screen.queryByText('Sending shortly…')).toBeNull()
  })

  it('offers the single alternative when cezar is guessing', async () => {
    routeTo({ target: alpha, sure: false, alternative: beta })
    renderModal()
    await open()
    await type('Make the empty states friendlier')
    expect(within(routeLine()).getByText('best guess')).toBeTruthy()
    fireEvent.click(within(routeLine()).getByRole('button', { name: 'Beta' }))
    expect(routeLine().textContent).toContain('Beta›Workspace chat')
    expect(within(routeLine()).getByRole('button', { name: 'Let cezar choose' })).toBeTruthy()
  })

  it('asks in the modal only when it is unclear where the work goes, and sends the pick (item-7fb3fc)', async () => {
    routeTo({ target: beta, sure: true, alternative: null, ask: { question: 'Where should “Improve the dashboard” go?', choices: [
      { label: 'Start a new goal', choice: 'new-goal' },
      { label: 'Add it to “Search speed”', choice: 'add-to-goal' },
      { label: 'Make it a quick task', choice: 'quick-task' },
    ] } })
    renderModal()
    await open()
    await type('Improve the dashboard')
    await sendAndWait()
    // Nothing sent yet: the choices wait in the modal, never as a card in a chat.
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    const ask = screen.getByRole('group', { name: 'Where should “Improve the dashboard” go?' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Make it a quick task' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100) })
    expect(api.sendManagerMessage).toHaveBeenCalledWith('beta', 'Improve the dashboard', [], undefined, { propose: true, decide: { always: true, choice: 'quick-task' } })
    expect(screen.queryByRole('group', { name: /Where should/ })).toBeNull()
  })

  it('sends a clear one to the workspace chat at once, which decides where it goes (item-7fb3fc)', async () => {
    routeTo({ target: beta, sure: true, alternative: null })
    renderModal()
    await open()
    await type('Review https://github.com/acme/widgets/pull/42')
    await sendAndWait()
    expect(screen.queryByRole('group', { name: /Where should/ })).toBeNull()
    expect(api.sendManagerMessage).toHaveBeenCalledWith('beta', 'Review https://github.com/acme/widgets/pull/42', [], undefined, { propose: true, decide: { always: true } })
  })

  it('holds a send for the undo window: Undo and Esc both cancel it and keep the draft', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Sending shortly…')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    fireEvent.keyDown(input(), { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(api.sendGoalMessage).not.toHaveBeenCalled()
    expect(input().value).toBe('Fix the login redirect')
  })

  it('delivers to the goal after the window, keeps the receipt in the modal and flashes the row', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    await sendAndWait()
    expect(api.sendGoalMessage).toHaveBeenCalledWith('alpha', 'login', { text: 'Fix the login redirect', idempotencyKey: expect.any(String) })
    expect(screen.getByRole('status').textContent).toBe('Added to Login flow')
    expect(screen.getByTestId('flash').textContent).toBe('alpha:login')
    fireEvent.click(screen.getByRole('button', { name: 'Back to suggestions' }))
    expect(input().value).toBe('')
  })

  it('delivers to a paused workspace without resuming it, then offers Resume', async () => {
    routeTo({ target: { ...beta, paused: true }, sure: true, alternative: null })
    api.workspaces = [ws('alpha', 'Alpha'), ws('beta', 'Beta', { inactive: { since: '2026-12-01T00:00:00.000Z' } })]
    renderModal()
    await open()
    await type('Check the search index')
    expect(within(routeLine()).getByText('paused')).toBeTruthy()
    await sendAndWait()
    expect(api.sendManagerMessage).toHaveBeenCalledWith('beta', 'Check the search index', [], undefined, { propose: true, hold: true })
    expect(api.setActive).not.toHaveBeenCalled()
    const paused = document.querySelector<HTMLElement>('[data-slot="say-paused"]')!
    expect(paused.textContent).toContain('Beta is paused')
    fireEvent.click(within(paused).getByRole('button', { name: 'Resume' }))
    expect(api.setActive).toHaveBeenCalledWith({ id: 'beta', active: true }, expect.anything())
  })

  it('keeps the draft with Resume when a paused workspace refuses the message', async () => {
    routeTo({ target: { ...beta, paused: true }, sure: true, alternative: null })
    api.sendManagerMessage.mockRejectedValue(new ApiError(409, 'manager inactive'))
    renderModal()
    await open()
    await type('Check the search index')
    await sendAndWait()
    expect(screen.getByRole('alert').textContent).toContain('Beta is paused, so it did not take this yet.')
    expect(input().value).toBe('Check the search index')
    expect(api.setActive).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Resume' }))
    expect(api.setActive).toHaveBeenCalledTimes(1)
  })

  it('resets Options on every open', async () => {
    renderModal()
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    fireEvent.change(screen.getByPlaceholderText('Default'), { target: { value: 'gpt-5' } })
    expect(screen.getByRole('button', { name: /Options/ }).textContent).toContain('gpt-5')
    fireEvent.keyDown(input(), { key: 'Escape' })
    await open()
    expect(screen.getByRole('button', { name: 'Options' }).textContent).toBe('Options')
    expect(screen.queryByPlaceholderText('Default')).toBeNull()
  })

  it('sends Options as task defaults, never as text in the message', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    pickOption('Runner', /^Codex$/)
    fireEvent.change(screen.getByPlaceholderText('Default'), { target: { value: ' gpt-5 ' } })
    pickOption('Workflow', /^bugfix$/)
    await sendAndWait()
    expect(api.sendGoalMessage).toHaveBeenCalledWith('alpha', 'login', {
      text: 'Fix the login redirect', idempotencyKey: expect.any(String), taskDefaults: { runner: 'codex', model: 'gpt-5', workflow: 'bugfix' },
    })
  })

  it('first run: goes to a new workspace, and sending makes it', async () => {
    api.workspaces = []
    api.createManager.mockResolvedValue({ id: 'made', name: 'sample-repo' })
    api.createGoal.mockResolvedValue({ goal: { id: 'g1', title: 'Fix the login redirect' } })
    renderModal()
    await open()
    await type('Fix the login redirect')
    expect(api.routeSay).not.toHaveBeenCalled()
    expect(routeLine().textContent).toContain('New workspace›New goal')
    await sendAndWait()
    expect(api.createManager).toHaveBeenCalledWith(expect.objectContaining({ name: 'sample-repo', projects: ['sample'], cronMinutes: 0 }))
    expect(api.sendGoalMessage).toHaveBeenCalledWith('made', 'g1', { text: 'Fix the login redirect' })
    expect(screen.getByTestId('flash').textContent).toBe('made:g1')
  })

  it('heads the input with the destination workspace, and stays neutral without one', async () => {
    api.workspaces = [ws('alpha', 'Alpha'), ws('beta', 'Beta')]
    const client = new QueryClient()
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/w/todos']}><SaySomethingModal /></MemoryRouter></QueryClientProvider>)
    await open()
    expect(document.querySelector('[data-slot="say-heading"]')?.textContent).toBe('What should happen next?')
    await type('Fix the login redirect')
    expect(document.querySelector('[data-slot="say-heading"]')?.textContent).toBe('What should Alpha do next?')
    // The heading is visible text; the textbox keeps its own name.
    expect(input().getAttribute('aria-label')).toBe('What do you want done?')
  })

  it('shows predicted rows for the workspace under the input, never echoing the draft or the last send', async () => {
    api.predictions = { predictions: [fixCi, openGoal], loading: false }
    renderModal()
    await open()
    expect(document.querySelector('[data-slot="say-heading"]')?.textContent).toBe('What should Alpha do next?')
    expect(screen.getAllByRole('button', { name: /failing CI on PR 12/ })).toHaveLength(1)
    expect(screen.getByRole('link', { name: /changes requested on PR 9/ })).toBeTruthy()
    const [workspace, options] = api.predictedFor.at(-1) as [ManagerSummary, { exclude: unknown[] }]
    expect(workspace.id).toBe('alpha')
    expect(options.exclude).toEqual(['', undefined])
    await type('Fix the login redirect')
    await sendAndWait()
    fireEvent.click(screen.getByRole('button', { name: 'Back to suggestions' }))
    expect((api.predictedFor.at(-1) as [unknown, { exclude: unknown[] }])[1].exclude).toEqual(['', 'Fix the login redirect'])
  })

  it('a prefill row fills and focuses the input and sends nothing', async () => {
    api.predictions = { predictions: [fixCi], loading: false }
    renderModal()
    await open()
    fireEvent.click(screen.getByRole('button', { name: /failing CI on PR 12/ }))
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(input().value).toBe('Fix failing CI on PR 12')
    expect(document.activeElement).toBe(input())
    expect(api.sendGoalMessage).not.toHaveBeenCalled()
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    expect(screen.queryByText('Sending shortly…')).toBeNull()
  })

  it('an open row navigates and closes the composer', async () => {
    api.predictions = { predictions: [openGoal], loading: false }
    renderModal()
    await open()
    fireEvent.click(screen.getByRole('link', { name: /changes requested on PR 9/ }))
    expect(screen.getByTestId('location').textContent).toBe('/ws/alpha/goals/login')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders no suggestion section at all when the list is empty or loading', async () => {
    renderModal()
    await open()
    expect(suggestions()).toBeNull()
    expect(screen.queryByText('Suggested from your workspace')).toBeNull()
    cleanup()
    api.predictions = { predictions: [fixCi], loading: true }
    renderModal()
    await open()
    expect(suggestions()).toBeNull()
  })

  it('the answer card: request, headline, Open, Move for a started task, Back to suggestions', async () => {
    api.predictions = { predictions: [fixCi], loading: false }
    api.sendGoalMessage.mockResolvedValue({ routing: { kind: 'assistant', text: 'Started.', sourceTasks: [{ projectId: 'sample', runId: 'r1' }] } })
    api.getGoals.mockImplementation(async () => ({ goals: [{ id: 'login', title: 'Login flow', status: 'active', color: 'teal' }, { id: 'search', title: 'Search speed', status: 'active' }] }))
    renderModal()
    await open()
    await type('Fix the login redirect')
    await sendAndWait()
    const card = document.querySelector<HTMLElement>('[data-slot="say-answer"]')!
    expect(card.textContent).toContain('“Fix the login redirect”')
    expect(within(card).getByRole('status').textContent).toBe('Added to Login flow')
    expect(within(card).getByText('Sent to Alpha › Login flow')).toBeTruthy()
    expect(within(card).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/alpha/goals/login/tasks/sample/r1')
    // The rows give way to the answer.
    expect(suggestions()).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(card.querySelector('.bg-goal-teal')).toBeTruthy()
    api.linkTask.mockResolvedValue({ goal: { id: 'search', title: 'Search speed' } })
    // The menu: the workspace's other open goals, then Quick tasks and a new goal (item-a7bf0f).
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Move this task to another goal' }), { button: 0, ctrlKey: false })
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Search speed', 'Quick tasks', 'New goal'])
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await pickMove(/Search speed/)
    expect(api.linkTask).toHaveBeenCalledWith('alpha', 'search', { projectId: 'sample', runId: 'r1' })
    expect(screen.getByRole('status').textContent).toBe('Moved to Search speed')
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/alpha/goals/search/tasks/sample/r1')
    fireEvent.click(screen.getByRole('link', { name: 'Open' }))
    expect(screen.getByTestId('location').textContent).toBe('/ws/alpha/goals/search/tasks/sample/r1')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Move files the started task in Quick tasks or a new goal named after the request (item-a7bf0f)', async () => {
    api.sendGoalMessage.mockResolvedValue({ routing: { kind: 'assistant', text: 'Started.', sourceTasks: [{ projectId: 'sample', runId: 'r1' }] } })
    api.getGoals.mockImplementation(async () => ({ goals: [{ id: 'login', title: 'Login flow', status: 'active', taskRefs: [] }] }))
    api.linkTask.mockImplementation(async (_ws: string, goalId: string) => ({ goal: { id: goalId, title: goalId } }))
    renderModal()
    await open()
    await type('Fix the login redirect')
    await sendAndWait()
    await pickMove(/Quick tasks/)
    expect(api.linkTask).toHaveBeenLastCalledWith('alpha', 'quick-tasks', { projectId: 'sample', runId: 'r1' })
    expect(screen.getByRole('status').textContent).toBe('Moved to Quick tasks')

    api.createGoal.mockResolvedValue({ goal: { id: 'g-new', title: 'Fix the login redirect' } })
    await pickMove(/New goal/)
    expect(api.createGoal).toHaveBeenCalledWith('alpha', { title: 'Fix the login redirect', kind: 'once' })
    expect(api.linkTask).toHaveBeenLastCalledWith('alpha', 'g-new', { projectId: 'sample', runId: 'r1' })
    expect(screen.getByRole('status').textContent).toBe('Moved to Fix the login redirect')
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/alpha/goals/g-new/tasks/sample/r1')
  })

  it('follows a workspace-chat send until it lands, then says where with an Open link (item-a7bf0f)', async () => {
    routeTo({ target: beta, sure: true, alternative: null })
    api.sendManagerMessage.mockResolvedValue({ ok: true, attachments: 0, messageId: 'u1' })
    const said = { id: 'u1', seq: 1, at: '2026-12-10T10:00:00.000Z', kind: 'user', text: 'Make search faster' }
    api.chat = [said, { id: 'p2', seq: 2, at: said.at, kind: 'action', status: 'pending', reason: 'r', action: { type: 'goal-proposal', proposalKind: 'new-goal', sourceMessageId: 'u1', title: 'Make search faster' } }]
    const view = renderModal()
    await open()
    await type('Make search faster')
    await sendAndWait()
    const card = () => document.querySelector<HTMLElement>('[data-slot="say-answer"]')!
    expect(within(card()).getByRole('status').textContent).toBe('Sent to Beta')
    expect(card().textContent).toContain('It waits for your answer in the workspace chat')
    // The manager's turn files it under a goal it created: the card says so and Open goes there.
    api.chat = [{ ...said, landed: { kind: 'new-goal', goalId: 'search', goalTitle: 'Make search faster', task: { projectId: 'sample', runId: 'r7' } } }]
    view.rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/ws/alpha']}><SaySomethingModal /></MemoryRouter></QueryClientProvider>)
    expect(within(card()).getByRole('status').textContent).toBe('New goal “Make search faster”, tracking it')
    expect(within(card()).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/beta/goals/search/tasks/sample/r7')
  })

  it('offers Move on the task a decided send started at once (item-7fb3fc)', async () => {
    routeTo({ target: beta, sure: true, alternative: null })
    api.sendManagerMessage.mockResolvedValue({ ok: true, attachments: 0, messageId: 'u1' })
    const said = { id: 'u1', seq: 1, at: '2026-12-10T10:00:00.000Z', kind: 'user', text: 'Bump the date library' }
    api.chat = [said, { id: 'p2', seq: 2, at: said.at, kind: 'action', status: 'done', result: 'Started as a quick task', reason: 'r', action: { type: 'goal-proposal', proposalKind: 'quick-task', sourceMessageId: 'u1', title: 'Bump the date library', projectId: 'sample', runId: 'r7', resultGoalId: 'quick-tasks' } }]
    renderModal()
    await open()
    await type('Bump the date library')
    await sendAndWait()
    const card = () => document.querySelector<HTMLElement>('[data-slot="say-answer"]')!
    expect(within(card()).getByRole('status').textContent).toBe('Started as a quick task')
    expect(within(card()).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/beta/goals/quick-tasks/tasks/sample/r7')
    expect(within(card()).getByRole('button', { name: 'Move this task to another goal' })).toBeTruthy()
  })

  it('offers no Move when the send started no task', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    await sendAndWait()
    expect(screen.queryByRole('button', { name: 'Move this task to another goal' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to suggestions' }))
    expect(document.querySelector('[data-slot="say-answer"]')).toBeNull()
    expect(document.activeElement).toBe(input())
  })

  it('keeps the input in place: heading and input lead, the answer and rows only grow below', async () => {
    api.predictions = { predictions: [fixCi], loading: false }
    renderModal()
    await open()
    const modal = document.querySelector<HTMLElement>('[data-slot="say-modal"]')!
    // Anchored from the top, so content below can never push the input.
    expect(modal.className).toContain('top-[13vh]')
    expect(modal.className).not.toMatch(/(^|\s)(top-1\/2|-translate-y-1\/2|bottom-)/)
    const box = input()
    const order = () => [...modal.querySelectorAll('[data-slot="say-heading"], [data-slot="say-input"], [data-slot="say-below"]')].map((el) => el.getAttribute('data-slot'))
    expect(order()).toEqual(['say-heading', 'say-input', 'say-below'])
    expect(modal.querySelector('[data-slot="say-below"]')!.contains(suggestions())).toBe(true)
    await type('Fix the login redirect')
    await sendAndWait()
    // The same textbox stays mounted above the answer card.
    expect(input()).toBe(box)
    expect(order()).toEqual(['say-heading', 'say-input', 'say-below'])
    expect(modal.querySelector('[data-slot="say-below"]')!.contains(document.querySelector('[data-slot="say-answer"]'))).toBe(true)
  })
})

describe('SaySomethingModal Add a repo shortcut (item-5b4756)', () => {
  const shortcut = () => document.querySelector<HTMLElement>('[data-slot="say-add-repo"]')

  it('stays hidden for ordinary requests', async () => {
    renderModal()
    await open()
    await type('Fix the login redirect')
    expect(shortcut()).toBeNull()
  })

  it('shows when the draft asks to add a repo, opening the add choices for the target workspace', async () => {
    renderModal()
    await open()
    await type('add the payments repo')
    expect(shortcut()?.textContent).toContain('Adding a repo?')
    fireEvent.pointerDown(within(shortcut()!).getByRole('button', { name: 'Add a repo' }), { button: 0, ctrlKey: false })
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByText('Add a repo to Alpha')).toBeTruthy()
    expect(document.querySelector('[data-slot="add-project-local"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="add-project-clone"]')).not.toBeNull()
  })

  it('offers it up front when the workspace has no repos', async () => {
    api.connected = []
    renderModal()
    await open()
    expect(shortcut()?.textContent).toContain('Alpha has no repos yet.')
  })
})
