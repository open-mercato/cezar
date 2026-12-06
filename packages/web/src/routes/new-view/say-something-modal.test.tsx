import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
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
}))


// Options are the repo's Radix Select (design guardian: no native <select>); jsdom has no scrollIntoView.
Element.prototype.scrollIntoView = () => {}
function pickOption(name: string, option: RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

vi.mock('@/api/say-route', () => ({ routeSay: api.routeSay }))
vi.mock('./new-view-sidebar', () => ({ useWorkspaces: () => ({ workspaces: api.workspaces, loading: false, confirmedEmpty: api.workspaces.length === 0 }) }))
vi.mock('@/api/goals', async (original) => ({
  ...await original<typeof import('@/api/goals')>(),
  getGoals: api.getGoals,
  sendGoalMessage: api.sendGoalMessage,
  createGoal: api.createGoal,
}))
vi.mock('@/api/managers', async (original) => ({
  ...await original<typeof import('@/api/managers')>(),
  sendManagerMessage: api.sendManagerMessage,
  createManager: api.createManager,
  useSetManagerActive: () => ({ mutate: api.setActive, isPending: false }),
}))
vi.mock('@/api/queries', async (original) => ({
  ...await original<typeof import('@/api/queries')>(),
  useProjects: () => ({ data: { bootProject: 'sample', projects: [{ id: 'sample', name: 'sample-repo', status: 'ok' }] } }),
  useProviderStatus: () => ({ data: { providers: [{ provider: 'codex', status: 'connected' }] } }),
}))
vi.mock('./use-workspace-workflows', () => ({ resolveWorkspaceProjects: () => [], useWorkspaceWorkflows: () => ({ allItems: [{ workflow: { name: 'bugfix' } }] }) }))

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

function renderModal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/ws/alpha']}><SaySomethingModal /><FlashProbe /></MemoryRouter></QueryClientProvider>)
}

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
    expect(screen.getByRole('status').textContent).toBe('Added to “Login flow” in Alpha')
    expect(screen.getByTestId('flash').textContent).toBe('alpha:login')
    fireEvent.click(screen.getByRole('button', { name: 'Say something else' }))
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
})
