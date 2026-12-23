import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import type { Routine, RoutineRun } from '../routines-source'
import { NewViewPhoneProvider } from '../new-view-shell'
import { RoutineMarksProvider, useRoutineMarks } from './goal-routine-marks'
import { approvalOutcome, GoalAttachExisting, GoalRoutines } from './goal-routines'

const state = vi.hoisted(() => ({
  routines: [] as Routine[],
  projects: [] as Array<{ id: string; name: string }>,
  pending: [] as ManagerMessage[],
  decide: vi.fn(async () => ({})),
  settled: { status: 'done', result: 'Added job Nightly digest to Dependency updates' } as { status: string; result?: string },
  setOn: vi.fn(async () => {}),
  runNow: vi.fn(async () => ({})),
  edit: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
  setGoal: vi.fn(async () => {}),
  combine: vi.fn(async () => ({ routineId: 'automation:web:new', projectId: 'web', automationId: 'new', seen: 3 })),
  navigate: vi.fn(),
  toast: vi.fn(),
  registered: [] as Array<{ id: string; name: string; status: string }>,
  outside: {} as Record<string, Array<{ id: string; name: string }>>,
  connect: vi.fn(async () => ({})),
  pendingConnect: false,
}))
vi.mock('../routines-source', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../routines-source')>()),
  useWorkspaceRoutines: () => ({ routines: state.routines, loading: false, automationsOff: false, projects: state.projects }),
  useRoutineActions: () => ({ busy: false, setOn: state.setOn, runNow: state.runNow, remove: state.remove, edit: state.edit, setGoal: state.setGoal }),
}))
vi.mock('react-router', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-router')>()), useNavigate: () => state.navigate }))
vi.mock('@/components/ui/toaster', () => ({ toast: state.toast }))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/goals')>()), combineGoalRoutines: state.combine }))
vi.mock('@/api/managers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/managers')>()),
  getPendingManagerActions: async () => state.pending,
  decideManagerAction: state.decide,
  getManagerActionResult: async () => ({ kind: 'action', ...state.settled }),
  useUpdateManager: () => ({ mutateAsync: state.connect, isPending: state.pendingConnect }),
}))
vi.mock('@/api/queries', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/queries')>()), useProjects: () => ({ data: { projects: state.registered } }) }))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  getProjectAutomations: async (projectId: string) => ({ automations: state.outside[projectId] ?? [] }),
}))

// jsdom has no scrollIntoView; the Radix Select calls it.
Element.prototype.scrollIntoView = () => {}

let workspace = { id: 'm1', name: 'Synthetic', jobs: [], pendingActions: 1 } as unknown as ManagerSummary
const run = (runState: RoutineRun['state'], text: string): RoutineRun => ({ id: `${runState}-${text}`, at: '2026-12-11T08:00:00.000Z', state: runState, text, dest: { label: 'task', to: '/w/tasks/shop/r1' } })
const routine = (over: Partial<Routine> = {}): Routine => ({
  id: 'job:j1', title: 'Dependency updates', source: { kind: 'job', managerId: 'm1', job: { id: 'j1', name: 'Dependency updates', prompt: 'p', everyMinutes: 60, enabled: true } },
  goalId: 'deps', on: true, pausedWithGoal: false, pending: false, when: 'Every hour', what: { kind: 'ask', prompt: 'p' }, report: 'every',
  whenValue: { k: 'every', minutes: 60 }, raw: 'every 60m', triggerKind: 'schedule', runs7d: 1, runs: [], canRunNow: true, ...over,
})
const renderSection = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><GoalRoutines manager={workspace} goalId="deps" /></MemoryRouter>
  </QueryClientProvider>,
)

describe('GoalRoutines routine markers (routine-log-attribution.html)', () => {
  const two = () => [routine({ id: 'job:j1', title: 'Dependency updates' }), routine({ id: 'job:j2', title: 'Docs refresh' })]
  const Focus = () => <span data-testid="focus">{useRoutineMarks().focus ?? 'none'}</span>
  const renderMarked = (routines: Routine[], phone = false) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NewViewPhoneProvider value={phone}>
        <MemoryRouter><RoutineMarksProvider routines={routines} goalId="deps"><GoalRoutines manager={workspace} goalId="deps" /><Focus /></RoutineMarksProvider></MemoryRouter>
      </NewViewPhoneProvider>
    </QueryClientProvider>,
  )
  beforeEach(() => {
    state.pending = []
    workspace = { id: 'm1', name: 'Synthetic', jobs: [], pendingActions: 0 } as unknown as ManagerSummary
  })
  afterEach(cleanup)

  it('letters each card and focuses its routine on a click of the card body', () => {
    state.routines = two()
    const { container } = renderMarked(state.routines)
    const cards = [...container.querySelectorAll<HTMLElement>('[data-slot="goal-panel-routine"]')]
    expect(cards.map((card) => card.querySelector('[data-slot="goal-routine-mark"]')?.textContent)).toEqual(['A', 'B'])
    fireEvent.click(cards[1]!.querySelector('[data-slot="goal-routine-schedule"]')!)
    expect(screen.getByTestId('focus').textContent).toBe('job:j2')
    expect(cards[0]!.className).toContain('opacity-50')
    fireEvent.click(cards[1]!.querySelector('[data-slot="goal-routine-schedule"]')!)
    expect(screen.getByTestId('focus').textContent).toBe('none')
  })

  it('leaves the focus alone for a click on the card’s link, its menu, a portaled menu item or while it asks to remove', async () => {
    state.routines = two()
    const { container } = renderMarked(state.routines)
    const card = () => container.querySelectorAll<HTMLElement>('[data-slot="goal-panel-routine"]')[0]!
    fireEvent.click(within(card()).getByRole('link', { name: 'Dependency updates' }))
    expect(screen.getByTestId('focus').textContent).toBe('none')
    fireEvent.pointerDown(within(card()).getByRole('button', { name: 'More for “Dependency updates”' }), { button: 0, pointerType: 'mouse' })
    expect(screen.getByTestId('focus').textContent).toBe('none')
    const remove = await screen.findByRole('menuitem', { name: 'Remove…' })
    fireEvent.click(remove)
    await screen.findByText('Remove this routine? Its past runs stay in the goal.')
    fireEvent.click(card().querySelector('[data-slot="goal-routine-schedule"]')!)
    expect(screen.getByTestId('focus').textContent).toBe('none')
  })

  it('ignores a tap on the phone menu sheet’s backdrop, which React bubbles through the card from its portal', async () => {
    state.routines = two()
    const { container } = renderMarked(state.routines, true)
    const card = container.querySelectorAll<HTMLElement>('[data-slot="goal-panel-routine"]')[0]!
    fireEvent.click(within(card).getByRole('button', { name: 'More for “Dependency updates”' }))
    await screen.findByRole('dialog')
    const backdrop = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]')!
    expect(card.contains(backdrop)).toBe(false)
    fireEvent.click(backdrop)
    expect(screen.getByTestId('focus').textContent).toBe('none')
  })

  it('keeps a lone routine’s card as before: no marker, no focus', () => {
    state.routines = two().slice(0, 1)
    const { container } = renderMarked(state.routines)
    expect(container.querySelector('[data-slot="goal-routine-mark"]')).toBeNull()
    fireEvent.click(container.querySelector('[data-slot="goal-routine-schedule"]')!)
    expect(screen.getByTestId('focus').textContent).toBe('none')
  })
})

describe('GoalRoutines (variant C)', () => {
  beforeEach(() => {
    state.routines = []
    state.projects = []
    state.pending = []
    state.settled = { status: 'done', result: 'Added job Nightly digest to Dependency updates' }
    workspace = { id: 'm1', name: 'Synthetic', jobs: [], pendingActions: 1 } as unknown as ManagerSummary
    state.registered = []
    state.outside = {}
    state.pendingConnect = false
    vi.clearAllMocks()
  })
  afterEach(cleanup)

  it('renders nothing for a goal without routines or proposals', () => {
    state.projects = [{ id: 'samples', name: 'Samples' }]
    state.routines = [routine({ goalId: 'other' })]
    renderSection()
    expect(document.querySelector('[data-slot="goal-panel-routines"]')).toBeNull()
  })

  it('opens the same project action editor from both goal review links', async () => {
    state.projects = [{ id: 'samples', name: 'Samples' }]
    state.routines = [routine({
      id: 'automation:samples:sample', source: { kind: 'automation', projectId: 'samples', projectName: 'Samples', automationId: 'sample', automationKind: 'schedule' },
      what: { kind: 'task', project: 'Samples', workflow: 'quick-task', prompt: '', prepareMode: 'script' }, pending: false, on: false,
    })]
    renderSection()
    const edit = '/?routine=automation%3Asamples%3Asample&action=edit'
    expect(screen.getByRole('link', { name: 'Review script' }).getAttribute('href')).toBe(edit)
    expect(screen.getByText(/Script only/)).toBeTruthy()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for “Dependency updates”' }), { button: 0, pointerType: 'mouse' })
    expect((await screen.findByRole('menuitem', { name: 'Edit what runs' })).getAttribute('data-slot')).toBe('goal-routine-menu-action')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Review script' }))
    expect(state.navigate).toHaveBeenCalledWith(edit, { state: null })
  })

  it('opens a routine in the goal side card, Optimize included, and keeps Open in Routines for the full page', async () => {
    state.routines = [routine()]
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/ws/m1/goals/deps?tab=all']}><GoalRoutines manager={workspace} goalId="deps" /></MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('link', { name: 'Dependency updates' }).getAttribute('href')).toBe('/ws/m1/goals/deps?tab=all&routine=job%3Aj1')
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for “Dependency updates”' }), { button: 0, pointerType: 'mouse' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Optimize usage' }))
    expect(state.navigate).toHaveBeenCalledWith('/ws/m1/goals/deps?tab=all&routine=job%3Aj1&action=optimize', { state: null })
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for “Dependency updates”' }), { button: 0, pointerType: 'mouse' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in Routines' }))
    expect(state.navigate).toHaveBeenLastCalledWith('/ws/m1/routines?routine=job%3Aj1')
  })

  it('shows schedule, last result linked to its task, state, Run now and the rest under ⋯', () => {
    state.routines = [routine({ runs: [run('done', 'Opened 2 PRs')] })]
    renderSection()
    expect(screen.getByText('Routine')).toBeTruthy()
    expect(screen.getByText('Active')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-routine-schedule"]')?.textContent).toBe('Every hour')
    expect(screen.getByText('Opened 2 PRs')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open task →' }).getAttribute('href')).toBe('/w/tasks/shop/r1')
    expect(screen.getByRole('button', { name: /Run now/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(screen.getByRole('button', { name: 'More for “Dependency updates”' })).toBeTruthy()
  })

  it('a failed last run says so and offers Run again', () => {
    state.routines = [routine({ runs: [{ ...run('failed', 'Run failed'), why: 'Registry timed out' }] })]
    renderSection()
    expect(screen.getByText('Last run failed')).toBeTruthy()
    expect(screen.getByText('Registry timed out')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open failed run →' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Run again/ })).toBeTruthy()
  })

  it('an approved script-change pause reads as resolved, not as a failed last run', () => {
    const why = 'Paused: ~scripts/sample/gate.mts changed since this automation was enabled. Review the new script and enable it again.'
    state.routines = [routine({ on: true, runs: [{ ...run('failed', 'Paused'), why }] })]
    renderSection()
    expect(screen.queryByText('Last run failed')).toBeNull()
    expect(screen.queryByText(why)).toBeNull()
    expect(screen.getByText('Paused: script changed · approved, resumed')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Open failed run →' })).toBeNull()
  })

  it('a paused routine offers Resume and says it is not scheduled', () => {
    state.routines = [routine({ on: false })]
    renderSection()
    expect(screen.getByText('Paused')).toBeTruthy()
    expect(screen.getByText('Every hour · not scheduled')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(state.setOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }), true)
  })

  it('a job proposed for this goal waits here, and Approve and Not now answer its card', async () => {
    state.pending = [{
      id: 'card-1', seq: 3, at: '2026-12-11T08:00:00.000Z', kind: 'action', status: 'pending',
      action: { type: 'add-job', name: 'Nightly digest', prompt: 'Summarize the day', everyMinutes: 1440, goalId: 'deps' },
    } as ManagerMessage]
    renderSection()
    expect(await screen.findByText('Nightly digest')).toBeTruthy()
    expect(screen.getByText('Waiting for your approval')).toBeTruthy()
    expect(screen.getByText('Every day · after approval')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(state.decide).toHaveBeenCalledWith('m1', 'card-1', 'approve'))
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(state.decide).toHaveBeenCalledWith('m1', 'card-1', 'reject'))
  })

  const card = (): ManagerMessage => ({
    id: 'card-1', seq: 3, at: '2026-12-11T08:00:00.000Z', kind: 'action', status: 'pending',
    action: { type: 'add-job', name: 'Nightly digest', prompt: 'Summarize the day', everyMinutes: 1440, goalId: 'deps' },
  } as ManagerMessage)
  const openMenu = async () => {
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for “Dependency updates”' }), { button: 0, pointerType: 'mouse' })
    return screen.findAllByRole('menuitem')
  }

  it('Approve on a pending card says the routine is on when the card settled done', async () => {
    state.pending = [card()]
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('“Nightly digest” is on.'))
  })

  it.each([
    ['failed', { status: 'failed', result: 'a manager holds at most 32 jobs' }, 'a manager holds at most 32 jobs'],
    ['added but not linked', { status: 'done', result: 'Added job Nightly digest, not linked to its goal: that goal no longer exists' }, 'Added job Nightly digest, not linked to its goal: that goal no longer exists'],
  ] as const)('Approve that %s shows the reason as a danger toast, never "is on"', async (_name, settled, reason) => {
    state.pending = [card()]
    state.settled = settled
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith(reason, { tone: 'danger' }))
    expect(state.toast).not.toHaveBeenCalledWith('“Nightly digest” is on.')
  })

  it('approvalOutcome reads the settled card', () => {
    expect(approvalOutcome({ status: 'done', result: 'Added job X to Y' })).toEqual({ ok: true })
    expect(approvalOutcome({ status: 'failed' })).toEqual({ ok: false, reason: 'The routine was not added.' })
  })

  it('the ⋯ menu pauses an active routine', async () => {
    state.routines = [routine({ runs: [run('done', 'Opened 1 PR')] })]
    renderSection()
    const items = await openMenu()
    expect(items.map((item) => item.textContent)).toEqual(['Pause', 'Edit schedule', 'Optimize usage', 'Open in Routines', 'Remove…'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Pause' }))
    expect(state.setOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }), false)
  })

  it('Edit schedule saves a legacy interval on the goal and disables saving until it changes', async () => {
    state.routines = [routine()]
    renderSection()
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit schedule' }))
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save schedule' })
    expect(save.disabled).toBe(true)
    fireEvent.click(save)
    expect(state.edit).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('combobox', { name: 'How often' }))
    fireEvent.click(await screen.findByRole('option', { name: '2 hours' }))
    fireEvent.click(save)
    expect(state.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }), { when: { k: 'every', minutes: 120 } })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save schedule' })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More for “Dependency updates”' })))
  })

  it('edits a saved weekday schedule in Daily directly on the goal, and retries a refused save there', async () => {
    state.edit.mockRejectedValueOnce(new Error('Schedule conflict'))
    state.routines = [routine({ whenValue: { k: 'weekdays', at: '09:00' }, when: 'Weekdays at 09:00' })]
    renderSection()
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit schedule' }))
    expect(screen.getByRole('button', { name: 'Daily', pressed: true })).toBeTruthy()
    const days = within(screen.getByRole('group', { name: 'Days of the week' }))
    expect(days.getAllByRole('button', { pressed: true })).toHaveLength(5)
    fireEvent.click(days.getByRole('button', { name: 'Saturday' }))
    fireEvent.click(days.getByRole('button', { name: 'Sunday' }))
    expect(state.edit).not.toHaveBeenCalled()
    const save = screen.getByRole('button', { name: 'Save schedule' })
    fireEvent.click(save)
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('Schedule conflict', { tone: 'danger' }))
    expect(days.getAllByRole('button', { pressed: true })).toHaveLength(7)
    fireEvent.click(save)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save schedule' })).toBeNull())
    expect(state.edit).toHaveBeenCalledTimes(2)
    expect(state.edit).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'job:j1' }), { when: { k: 'schedule', schedules: [{ type: 'daily', hour: 9, minute: 0 }] } })
    expect(state.navigate).not.toHaveBeenCalled()
  })

  it('edits what runs in the routine sheet without a duplicate Classic menu entry', async () => {
    state.routines = [routine({ source: { kind: 'automation', projectId: 'sample', projectName: 'Sample', automationId: 'a1', automationKind: 'schedule' }, whenValue: { k: 'daily', at: '09:00' } })]
    renderSection()
    await openMenu()
    expect(screen.queryByRole('menuitem', { name: 'Script and agent settings' })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edit what runs' }))
    expect(state.navigate).toHaveBeenCalledWith(expect.stringMatching(/routine=.*&action=edit$/), { state: null })
  })

  it('Remove… asks first: Keep leaves it, Remove removes it', async () => {
    state.routines = [routine()]
    renderSection()
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }))
    expect(state.remove).not.toHaveBeenCalled()
    expect(document.querySelector('[data-slot="goal-routine-remove"]')).toBeNull()
    await openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    expect(state.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }))
  })

  it('a running run says when it started and links its task; a queued one says Queued; neither offers a run button', () => {
    state.routines = [routine({ runs: [run('running', 'Running'), run('done', 'Opened 1 PR')] })]
    const { unmount } = renderSection()
    expect(screen.getByText('Running now')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-routine-last"]')?.textContent).toMatch(/^Started .+Open its task →$/)
    expect(document.querySelector('[data-slot="goal-routine-primary"]')).toBeNull()
    unmount()
    state.routines = [routine({ runs: [run('queued', 'Queued'), run('done', 'Opened 1 PR')] })]
    renderSection()
    expect(document.querySelector('[data-slot="goal-routine-last"]')?.textContent).toMatch(/^Queued/)
  })

  it('a queued run names what it waits for', () => {
    state.routines = [routine({ runs: [{ ...run('queued', 'Queued'), queueWaitReason: { kind: 'account-busy' } }] })]
    renderSection()
    expect(document.querySelector('[data-slot="goal-routine-live"]')?.textContent).toBe('Queued · every account busy')
  })

  it('"Last runs (N)" folds the run history open and shut', () => {
    state.routines = [routine({ runs: [run('done', 'Opened 2 PRs'), run('nothing', 'Nothing to do'), run('failed', 'Timed out')] })]
    renderSection()
    const toggle = screen.getByRole('button', { name: 'Last runs (3) ▸' })
    expect(document.querySelector('[data-slot="goal-routine-history"]')).toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelectorAll('[data-slot="goal-routine-history"] li')).toHaveLength(3)
    fireEvent.click(toggle)
    expect(document.querySelector('[data-slot="goal-routine-history"]')).toBeNull()
  })

  it('an enabled job in an inactive workspace says so, with no Resume and no Pause', async () => {
    workspace = { ...workspace, inactive: { since: '2026-12-10T08:00:00.000Z' } } as ManagerSummary
    state.routines = [routine({ on: false })]
    renderSection()
    expect(screen.getByText('Workspace inactive')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-routine-inactive"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
    const items = await openMenu()
    expect(items.map((item) => item.textContent)).toEqual(['Edit schedule', 'Optimize usage', 'Open in Routines', 'Remove…'])
  })

  it('Resume on a job paused by hand in an inactive workspace says it runs once the workspace is active again', async () => {
    workspace = { ...workspace, inactive: { since: '2026-12-10T08:00:00.000Z' } } as ManagerSummary
    state.routines = [routine({ on: false, runs: [run('done', 'Opened 1 PR')], source: { kind: 'job', managerId: 'm1', job: { id: 'j1', name: 'Dependency updates', prompt: 'p', everyMinutes: 60, enabled: false } } })]
    renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('“Dependency updates” is on. It runs once the workspace is active again.'))
  })

  it('a queued run reads Queued, not Running now', () => {
    state.routines = [routine({ runs: [run('queued', 'Queued'), run('done', 'Opened 1 PR')] })]
    renderSection()
    expect(document.querySelector('[data-slot="goal-routine-state"]')?.textContent).toBe('Queued')
  })

  it('offers no Edit schedule on an event automation', async () => {
    state.routines = [routine({ source: { kind: 'automation', projectId: 'p', automationId: 'a1', automationKind: 'github' } as unknown as Routine['source'], triggerKind: 'github-event', whenValue: null, when: 'When a pull request opens' })]
    renderSection()
    const items = await openMenu()
    expect(items.map((item) => item.textContent)).not.toContain('Edit schedule')
  })

  it('never renders a non-web run destination as a link', () => {
    state.routines = [routine({ runs: [{ ...run('done', 'Report'), dest: { label: 'x', href: 'javascript:void 0' } }] })]
    renderSection()
    expect(document.querySelector('[data-slot="goal-routine-run-link"]')).toBeNull()
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull()
  })

  describe('attach and combine (spec 2026-12-16-multi-project-automations)', () => {
    const script = (id: string, project: string, over: Partial<Routine> = {}) => routine({
      id: `automation:${project}:${id}`, title: 'Review next ready PR', goalId: null,
      source: { kind: 'automation', projectId: project, projectName: project, automationId: id, automationKind: 'schedule' },
      what: { kind: 'task', project, workflow: 'quick-task', prompt: 'Review {{script.json.pr}}', prepareMode: 'script-agent' },
      prepareRun: 'scripts/next-ready-pr.sh', ...over,
    })
    const renderGoal = () => render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><GoalRoutines manager={workspace} goalId="deps" goal={{ title: 'Review ready PRs', purpose: 'Every ready PR gets a review.' }} /></MemoryRouter>
      </QueryClientProvider>,
    )

    it('suggests routines in no goal that look like its work, and files the picked ones under the goal', async () => {
      workspace = { ...workspace, pendingActions: 0 } as ManagerSummary
      state.projects = [{ id: 'web', name: 'web' }]
      state.routines = [script('a', 'web'), script('b', 'api', { title: 'Dependency audit', prepareRun: 'scripts/audit.sh', what: { kind: 'task', project: 'api', workflow: 'quick-task', prompt: 'Audit', prepareMode: 'script-agent' } })]
      renderGoal()
      fireEvent.click(await screen.findByRole('button', { name: /1 routine in this workspace looks like this goal’s work/ }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText('Review next ready PR')).toBeTruthy()
      expect(within(dialog).queryByText('Dependency audit')).toBeNull()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add to this goal' }))
      await waitFor(() => expect(state.setGoal).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:web:a' }), 'deps'))
    })

    it('offers Combine for two routines of the goal doing the same work in two projects', async () => {
      workspace = { ...workspace, pendingActions: 0 } as ManagerSummary
      state.routines = [script('a', 'web', { goalId: 'deps' }), script('b', 'api', { goalId: 'deps' })]
      renderGoal()
      fireEvent.click(await screen.findByRole('button', { name: /These two do the same thing in web and api/ }))
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText('At most 2 tasks a round, as before.')).toBeTruthy()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Combine' }))
      await waitFor(() => expect(state.combine).toHaveBeenCalledWith('m1', 'deps', { routineIds: ['automation:web:a', 'automation:api:b'], script: 'template' }))
      await waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.stringContaining('3 PRs that already had a task')))
    })

    it('offers "Keep my script" only for the same JSON script, and shows what Combine did not finish', async () => {
      workspace = { ...workspace, pendingActions: 0 } as ManagerSummary
      state.routines = [script('a', 'web', { goalId: 'deps' }), script('b', 'api', { goalId: 'deps' })]
      state.combine.mockResolvedValueOnce({ routineId: 'automation:web:new', projectId: 'web', automationId: 'new', seen: 0, warnings: ['“Review next ready PR” in api is paused but not marked as replaced.'] } as never)
      renderGoal()
      fireEvent.click(await screen.findByRole('button', { name: /These two do the same thing/ }))
      const dialog = await screen.findByRole('dialog')
      const keep = within(dialog).getByRole('radio', { name: /Keep my script/ })
      expect(keep.hasAttribute('disabled')).toBe(true)
      expect(keep.textContent).toContain('prints text, not JSON items')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Combine' }))
      await waitFor(() => expect(state.toast).toHaveBeenCalledWith(expect.stringContaining('paused but not marked as replaced'), { tone: 'danger' }))
    })

    it('enables "Keep my script" when every original prints JSON from the same command', async () => {
      workspace = { ...workspace, pendingActions: 0 } as ManagerSummary
      state.routines = [script('a', 'web', { goalId: 'deps', prepareJson: true }), script('b', 'api', { goalId: 'deps', prepareJson: true })]
      renderGoal()
      fireEvent.click(await screen.findByRole('button', { name: /These two do the same thing/ }))
      const keep = within(await screen.findByRole('dialog')).getByRole('radio', { name: /Keep my script/ })
      expect(keep.hasAttribute('disabled')).toBe(false)
    })

    const renderAttach = () => render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/goal?addRoutine=existing']}><GoalAttachExisting manager={workspace} goalId="deps" goalTitle="Review ready PRs" /></MemoryRouter>
      </QueryClientProvider>,
    )

    it('opens "Add an existing routine" from the page with nothing picked', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = [script('a', 'web')]
      renderAttach()
      const dialog = await screen.findByRole('dialog')
      const row = within(dialog).getByRole('checkbox', { name: /Review next ready PR/ })
      expect(row.getAttribute('aria-checked')).toBe('false')
      const add = within(dialog).getByRole('button', { name: 'Add to this goal' })
      expect(add.hasAttribute('disabled')).toBe(true)
      fireEvent.click(row)
      fireEvent.click(add)
      await waitFor(() => expect(state.setGoal).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:web:a' }), 'deps'))
    })

    it('lists a routine of a project outside the workspace as not pickable, with Connect it', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = []
      state.registered = [{ id: 'web', name: 'web', status: 'ok' }, { id: 'mobile', name: 'acme/mobile', status: 'ok' }]
      state.outside = { mobile: [{ id: 'm1', name: 'Nightly smoke test' }] }
      renderAttach()
      const dialog = await screen.findByRole('dialog')
      const row = await within(dialog).findByText('Nightly smoke test')
      expect(row.closest('[data-slot="goal-routine-attach-outside"]')?.textContent).toContain('acme/mobile is not in this workspace')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Connect it' }))
      await waitFor(() => expect(state.connect).toHaveBeenCalledWith({ projects: ['web', 'mobile'] }))
    })

    it('says every routine here is in a goal and keeps an outside project with no routines connectable', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = [script('a', 'web', { goalId: 'deps' })]
      state.registered = [{ id: 'web', name: 'web', status: 'ok' }, { id: 'mobile', name: 'acme/mobile', status: 'ok' }]
      state.outside = { mobile: [] }
      renderAttach()
      const dialog = await screen.findByRole('dialog')
      expect(await within(dialog).findByText('Every routine here is already in a goal. Connecting a project below lets you add its routines.')).toBeTruthy()
      const row = (await within(dialog).findByText('acme/mobile')).closest('[data-slot="goal-routine-attach-outside-project"]') as HTMLElement
      expect(row.textContent).toContain('Not in this workspace, no routines yet')
      fireEvent.click(within(row).getByRole('button', { name: 'Connect it' }))
      await waitFor(() => expect(state.connect).toHaveBeenCalledWith({ projects: ['web', 'mobile'] }))
    })

    it('says when more outside projects exist than it read', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = []
      state.registered = [{ id: 'web', name: 'web', status: 'ok' }, ...Array.from({ length: 10 }, (_, index) => ({ id: `p${index}`, name: `acme/p${index}`, status: 'ok' }))]
      renderAttach()
      const dialog = await screen.findByRole('dialog')
      expect(within(dialog).getByText(/2 more projects outside this workspace are not listed/)).toBeTruthy()
    })

    it('disables Connect it while a connect is saving', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = []
      state.pendingConnect = true
      state.registered = [{ id: 'web', name: 'web', status: 'ok' }, { id: 'mobile', name: 'acme/mobile', status: 'ok' }]
      state.outside = { mobile: [{ id: 'm1', name: 'Nightly smoke test' }] }
      renderAttach()
      const dialog = await screen.findByRole('dialog')
      await within(dialog).findByText('Nightly smoke test')
      expect(within(dialog).getByRole('button', { name: 'Connect it' }).hasAttribute('disabled')).toBe(true)
    })

    it('offers "Add an existing routine" when every routine here is in a goal but a project outside the workspace exists', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = [script('a', 'web', { goalId: 'deps' })]
      state.registered = [{ id: 'web', name: 'web', status: 'ok' }, { id: 'mobile', name: 'acme/mobile', status: 'ok' }]
      renderGoal()
      fireEvent.pointerDown(await screen.findByRole('button', { name: /Routine/ }))
      const item = await screen.findByRole('menuitem', { name: /Add an existing routine/ })
      expect(item.getAttribute('aria-disabled')).not.toBe('true')
    })

    it('does not offer "Add an existing routine" with nothing to add or connect', async () => {
      workspace = { ...workspace, pendingActions: 0, projects: ['web'] } as unknown as ManagerSummary
      state.routines = [script('a', 'web', { goalId: 'deps' })]
      state.registered = [{ id: 'web', name: 'web', status: 'ok' }, { id: 'gone', name: 'acme/gone', status: 'missing' }]
      renderGoal()
      await screen.findByText('Review next ready PR')
      // No new routine to make here either, so the + Routine menu is not shown at all.
      expect(document.querySelector('[data-slot="goal-routine-add"]')).toBeNull()
    })
  })
})
