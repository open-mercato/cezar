import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, SayRouteResponse, SayTarget } from '@open-mercato/cezar-api-client'
import { ApiError } from '@/api/client'

const api = vi.hoisted(() => ({
  managers: [] as unknown[],
  routeSay: vi.fn(),
  sendManagerMessage: vi.fn(),
  sendGoalMessage: vi.fn(),
  createManager: vi.fn(),
  resume: vi.fn(),
  predictions: { predictions: [] as unknown[], loading: false },
  predictedFor: [] as unknown[],
  connected: [{ id: 'docs' }] as unknown[],
}))


// Options are the repo's Radix Select (design guardian: no native <select>); jsdom has no scrollIntoView.
Element.prototype.scrollIntoView = () => {}
function pickOption(name: string, option: RegExp) {
  fireEvent.click(screen.getByRole('combobox', { name }))
  fireEvent.click(screen.getByRole('option', { name: option }))
}

vi.mock('@/api/say-route', () => ({ routeSay: api.routeSay }))
vi.mock('@/api/goals', async (original) => ({
  ...await original<typeof import('@/api/goals')>(),
  sendGoalMessage: api.sendGoalMessage,
  getGoals: (id: string) => Promise.resolve({ goals: id === 'shop' ? [{ id: 'checkout', title: 'Checkout flow', status: 'active' }] : [] }),
}))
vi.mock('@/api/queries', async (original) => ({
  ...await original<typeof import('@/api/queries')>(),
  useProjects: () => ({ data: { bootProject: 'docs', projects: [] } }),
  useProviderStatus: () => ({ data: { providers: [{ provider: 'codex', status: 'connected' }] } }),
}))
vi.mock('./workspace-predictions', () => ({
  MAX_PREDICTIONS: 3,
  useWorkspacePredictions: (workspace: unknown, options: unknown) => { api.predictedFor.push([workspace, options]); return api.predictions },
}))
vi.mock('./use-workspace-workflows', () => ({ resolveWorkspaceProjects: () => api.connected, useWorkspaceWorkflows: () => ({ allItems: [{ workflow: { name: 'bugfix' } }] }) }))
vi.mock('@/api/managers', async (original) => ({
  ...await original<typeof import('@/api/managers')>(),
  sendManagerMessage: api.sendManagerMessage,
  useManagers: () => ({ data: { managers: api.managers } }),
  useCreateManager: () => ({ mutateAsync: api.createManager, isPending: false }),
  useSetManagerActive: () => ({ mutate: api.resume, isPending: false }),
}))

import { PhoneSay } from './phone-say'

const docs = { id: 'docs', name: 'Docs', inactive: false } as unknown as ManagerSummary
const shop = { id: 'shop', name: 'Storefront', inactive: false } as unknown as ManagerSummary
const target = (fields: Partial<SayTarget> & { workspaceId: string; workspaceName: string }): SayTarget => ({ paused: false, ...fields })
const routed = (response: Omit<SayRouteResponse, 'reason'> & { reason?: string }) => api.routeSay.mockResolvedValue({ reason: '', ...response })

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>
}

function renderSay(workspace: ManagerSummary | undefined = docs) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter><PhoneSay workspace={workspace} /><LocationProbe /></MemoryRouter></QueryClientProvider>)
}

const fixCi = { id: 'ci', icon: 'fix', label: 'Fix', title: 'failing CI on PR 12', detail: 'Prefills the request; you press Send', action: { kind: 'prefill', text: 'Fix failing CI on PR 12' } }
const openGoal = { id: 'pr', icon: 'review', label: 'Review', title: 'changes requested on PR 9', detail: 'Opens the goal', action: { kind: 'open', to: '/ws/docs/goals/guides' } }
const suggestions = () => document.querySelector('[data-slot="ws-suggestions"]')
const heading = () => document.querySelector('[data-slot="say-heading"]')?.textContent

const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'What do you want done?' })
const routeLine = () => document.querySelector('[data-slot="phone-say-route"]')?.textContent ?? ''
const openSheet = () => fireEvent.click(screen.getByRole('button', { name: /Do something/ }))
async function type(text: string) {
  fireEvent.change(box(), { target: { value: text } })
  await act(() => vi.advanceTimersByTimeAsync(400))
  await act(() => vi.advanceTimersByTimeAsync(10))
}
async function sendNow() {
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await act(() => vi.advanceTimersByTimeAsync(4_000))
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  api.managers = [docs, shop]
  api.sendManagerMessage.mockResolvedValue({ ok: true })
  api.sendGoalMessage.mockResolvedValue({ message: {} })
  api.predictions = { predictions: [], loading: false }
  api.predictedFor = []
  api.connected = [{ id: 'docs' }]
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('PhoneSay', () => {
  it('routes to a goal in another workspace and sends to that goal chat after the undo window', async () => {
    routed({ target: target({ workspaceId: 'shop', workspaceName: 'Storefront', goalId: 'checkout', goalTitle: 'Checkout flow' }), sure: true, alternative: null })
    renderSay()
    openSheet()
    await type('The checkout button is grey')
    expect(api.routeSay).toHaveBeenLastCalledWith('The checkout button is grey', 'docs')
    expect(routeLine()).toContain('Goes to')
    expect(routeLine()).toContain('Storefront›Checkout flow')
    expect(routeLine()).not.toContain('best guess')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(screen.getByText('Sending shortly…')).toBeTruthy()
    expect(api.sendGoalMessage).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.sendGoalMessage).toHaveBeenCalledExactlyOnceWith('shop', 'checkout', expect.objectContaining({ text: 'The checkout button is grey' }))
    expect(api.sendGoalMessage.mock.calls[0]![2]).not.toHaveProperty('reactivate')
    expect(api.sendGoalMessage.mock.calls[0]![2]).not.toHaveProperty('taskDefaults')
    const card = document.querySelector<HTMLElement>('[data-slot="say-answer"]')!
    expect(within(card).getByRole('status').textContent).toBe('Added to Checkout flow')
    expect(screen.getByText('Sent to Storefront › Checkout flow')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/shop/goals/checkout')
  })

  it('offers the one alternative when guessing, pins it, and lets cezar choose again', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: false, alternative: target({ workspaceId: 'shop', workspaceName: 'Storefront' }), reason: 'the workspace decides · best guess: the workspace you are in' })
    renderSay()
    openSheet()
    await type('Tidy things up')
    expect(document.querySelector('[data-slot="phone-say-reason"]')?.textContent).toBe('the workspace decides · best guess: the workspace you are in')
    expect(routeLine()).toContain('Docs›Workspace chat')
    expect(routeLine()).toContain('best guess')
    fireEvent.click(screen.getByRole('button', { name: 'Storefront' }))
    expect(routeLine()).toContain('Storefront›Workspace chat')
    expect(routeLine()).toContain('Let cezar choose')
    const calls = api.routeSay.mock.calls.length
    await type('Tidy things up a lot')
    expect(api.routeSay.mock.calls.length).toBe(calls)
    expect(routeLine()).toContain('Storefront')
    fireEvent.click(screen.getByRole('button', { name: 'Let cezar choose' }))
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(routeLine()).toContain('Docs›Workspace chat')
    fireEvent.click(screen.getByRole('button', { name: 'Storefront' }))
    await sendNow()
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('shop', 'Tidy things up a lot', [], undefined, { propose: true, decide: { always: true } })
  })

  it('asks in the sheet when it is unclear where the work goes, and sends only after a pick (item-7fb3fc)', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: true, alternative: null, ask: { question: 'Where should “Improve the dashboard” go?', choices: [
      { label: 'Start a new goal', choice: 'new-goal' },
      { label: 'Add it to “Docs refresh”', choice: 'add-to-goal' },
    ] } })
    renderSay()
    openSheet()
    await type('Improve the dashboard')
    await sendNow()
    // Nothing sent yet: the choices wait in the sheet, and the request stays in the box.
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    expect(box().value).toBe('Improve the dashboard')
    const ask = screen.getByRole('group', { name: 'Where should “Improve the dashboard” go?' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Add it to “Docs refresh”' }))
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('docs', 'Improve the dashboard', [], undefined, { propose: true, decide: { always: true, choice: 'add-to-goal' } })
    expect(screen.queryByRole('group', { name: /Where should/ })).toBeNull()
  })

  it('opens the picker on @, strips the @name and pins the pick', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: true, alternative: null })
    renderSay()
    openSheet()
    await type('Fix the totals @check')
    const picker = document.querySelector('[data-slot="phone-say-picker"]')!
    expect(picker).not.toBeNull()
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter destinations' }).value).toBe('check')
    await act(() => vi.advanceTimersByTimeAsync(10))
    fireEvent.click(await screen.findByRole('option', { name: /Checkout flow/ }))
    expect(box().value).toBe('Fix the totals ')
    expect(routeLine()).toContain('Storefront›Checkout flow')
    expect(routeLine()).toContain('Let cezar choose')
  })

  it('undoes a queued send and gives back the exact draft', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: true, alternative: null })
    renderSay()
    openSheet()
    await type('  Keep the docs current\nevery week  ')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await act(() => vi.advanceTimersByTimeAsync(4_000))
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    expect(box().value).toBe('  Keep the docs current\nevery week  ')
  })

  it('delivers to a paused target with hold, shows Resume and never wakes it', async () => {
    routed({ target: target({ workspaceId: 'shop', workspaceName: 'Storefront', paused: true }), sure: true, alternative: null })
    api.sendManagerMessage.mockResolvedValue({ ok: true, attachments: 0 })
    renderSay()
    openSheet()
    await type('Ship it')
    expect(routeLine()).toContain('Paused.')
    await sendNow()
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('shop', 'Ship it', [], undefined, { propose: true, hold: true })
    expect(screen.getByText('Storefront is paused.')).toBeTruthy()
    expect(api.resume).not.toHaveBeenCalled()
  })

  it('keeps the draft with Resume when an older server refuses a paused target', async () => {
    routed({ target: target({ workspaceId: 'shop', workspaceName: 'Storefront', paused: true }), sure: true, alternative: null })
    api.sendManagerMessage.mockRejectedValue(new ApiError(409, 'manager inactive'))
    renderSay()
    openSheet()
    await type('Ship it')
    await sendNow()
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('shop', 'Ship it', [], undefined, { propose: true, hold: true })
    expect(screen.getByText('Storefront is paused.')).toBeTruthy()
    expect(box().value).toBe('Ship it')
    expect(api.resume).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Resume' })[0]!)
    expect(api.resume).toHaveBeenCalledWith({ id: 'shop', active: true }, expect.anything())
  })

  it('creates the first workspace on send when there is none', async () => {
    api.managers = []
    api.createManager.mockResolvedValue({ id: 'new-ws', name: 'All projects' })
    renderSay(undefined)
    openSheet()
    await type('Set up nightly builds')
    expect(routeLine()).toBe('Sending creates your first workspace.')
    await sendNow()
    expect(api.routeSay).not.toHaveBeenCalled()
    expect(api.createManager).toHaveBeenCalledOnce()
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('new-ws', 'Set up nightly builds', [], undefined, { propose: true })
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/new-ws/chat')
  })

  it('keeps the draft but resets the chosen destination when reopened', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: false, alternative: target({ workspaceId: 'shop', workspaceName: 'Storefront' }) })
    renderSay()
    openSheet()
    await type('Look at this')
    fireEvent.click(screen.getByRole('button', { name: 'Storefront' }))
    expect(routeLine()).toContain('Let cezar choose')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await act(() => vi.advanceTimersByTimeAsync(500))
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(400))
    expect(box().value).toBe('Look at this')
    expect(routeLine()).not.toContain('Let cezar choose')
    expect(routeLine()).toContain('Docs›Workspace chat')
  })

  it('sends Options as task defaults and resets them when reopened', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: true, alternative: null, reason: 'the workspace decides · you wrote @docs' })
    renderSay()
    openSheet()
    await type('Fix the search')
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    pickOption('Runner', /^Codex$/)
    fireEvent.change(screen.getByPlaceholderText('Default'), { target: { value: 'gpt-5' } })
    pickOption('Workflow', /^bugfix$/)
    expect(screen.getByRole('button', { name: /Options/ }).textContent).toBe('Options · Codex · gpt-5 · bugfix')
    await sendNow()
    expect(api.sendManagerMessage).toHaveBeenCalledExactlyOnceWith('docs', 'Fix the search', [], undefined, {
      propose: true, decide: { always: true }, taskDefaults: { runner: 'codex', model: 'gpt-5', workflow: 'bugfix' },
    })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await act(() => vi.advanceTimersByTimeAsync(500))
    openSheet()
    expect(screen.getByRole('button', { name: 'Options' }).textContent).toBe('Options')
  })

  it('heads the input with the workspace and shows its predicted rows; nothing else moves above the input', async () => {
    api.predictions = { predictions: [fixCi, openGoal], loading: false }
    renderSay()
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(heading()).toBe('What should Docs do next?')
    expect(box().getAttribute('aria-label')).toBe('What do you want done?')
    expect(screen.getByRole('button', { name: /failing CI on PR 12/ })).toBeTruthy()
    const [workspace, options] = api.predictedFor.at(-1) as [ManagerSummary, { exclude: unknown[] }]
    expect(workspace.id).toBe('docs')
    expect(options.exclude).toEqual(['', undefined])
    // A fixed-height sheet: it grows from the bottom, so content below must never resize it.
    const sheet = document.querySelector<HTMLElement>('[data-slot="phone-say-sheet"]')!
    expect(sheet.className).toMatch(/(^|\s)h-\[85dvh\]/)
    expect(sheet.className).not.toContain('max-h-')
    const headingEl = document.querySelector('[data-slot="say-heading"]')!
    expect(headingEl.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(box().compareDocumentPosition(suggestions()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a prefill row fills and focuses the input and sends nothing', async () => {
    api.predictions = { predictions: [fixCi], loading: false }
    renderSay()
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(10))
    fireEvent.click(screen.getByRole('button', { name: /failing CI on PR 12/ }))
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(box().value).toBe('Fix failing CI on PR 12')
    expect(document.activeElement).toBe(box())
    expect(api.sendManagerMessage).not.toHaveBeenCalled()
    expect(api.sendGoalMessage).not.toHaveBeenCalled()
  })

  it('an open row navigates and closes the sheet', async () => {
    api.predictions = { predictions: [openGoal], loading: false }
    renderSay()
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(10))
    fireEvent.click(screen.getByRole('link', { name: /changes requested on PR 9/ }))
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(screen.getByTestId('location').textContent).toBe('/ws/docs/goals/guides')
    expect(document.querySelector('[data-slot="phone-say-sheet"]')).toBeNull()
  })

  it('renders no suggestion section when the list is empty or loading', async () => {
    renderSay()
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(suggestions()).toBeNull()
    expect(screen.queryByText('Suggested from your workspace')).toBeNull()
    cleanup()
    api.predictions = { predictions: [fixCi], loading: true }
    renderSay()
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(suggestions()).toBeNull()
  })

  it('shows the answer card under the input, and Back to suggestions brings the rows back', async () => {
    api.predictions = { predictions: [fixCi], loading: false }
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: true, alternative: null })
    renderSay()
    openSheet()
    await type('Tidy the guides')
    await sendNow()
    const card = document.querySelector<HTMLElement>('[data-slot="say-answer"]')!
    expect(card.textContent).toContain('“Tidy the guides”')
    expect(within(card).getByRole('status').textContent).toBe('Sent to Docs')
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/ws/docs/chat')
    expect(box().compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(suggestions()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to suggestions' }))
    expect(document.querySelector('[data-slot="say-answer"]')).toBeNull()
    expect(suggestions()).not.toBeNull()
    expect((api.predictedFor.at(-1) as [unknown, { exclude: unknown[] }])[1].exclude).toEqual(['', 'Tidy the guides'])
  })
})

describe('PhoneSay Add a repo shortcut (item-5b4756)', () => {
  const shortcut = () => document.querySelector<HTMLElement>('[data-slot="phone-say-add-repo"]')

  it('stays hidden for ordinary requests and shows when the draft asks to add a repo', async () => {
    routed({ target: target({ workspaceId: 'docs', workspaceName: 'Docs' }), sure: true, alternative: null })
    renderSay()
    openSheet()
    await type('Fix the broken link on the home page')
    expect(shortcut()).toBeNull()
    await type('clone the design tokens repo')
    expect(shortcut()?.textContent).toContain('Adding a repo?')
    fireEvent.pointerDown(within(shortcut()!).getByRole('button', { name: 'Add a repo' }), { button: 0, ctrlKey: false })
    expect(await screen.findByText('Add a repo to Docs')).toBeTruthy()
  })

  it('offers it up front when the workspace on screen has no repos', async () => {
    api.connected = []
    renderSay()
    openSheet()
    await act(() => vi.advanceTimersByTimeAsync(10))
    expect(shortcut()?.textContent).toContain('Docs has no repos yet.')
  })
})
