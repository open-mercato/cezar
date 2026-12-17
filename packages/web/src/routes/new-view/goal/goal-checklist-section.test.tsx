import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { GoalItemRemoval, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { workspaceQueryKeys } from '@/api/queries'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import { GoalChecklistSection } from './goal-checklist-section'
import type { GoalSummary, GoalTask } from './goal-data'
import type { WhatsLeftItem } from './goal-whats-left'

const mocks = vi.hoisted(() => ({
  updateGoal: vi.fn(),
  updateItem: vi.fn(),
  removeItem: vi.fn(),
  requestRemoval: vi.fn(),
  runs: [] as unknown[],
  prStatus: {} as Record<string, ReferenceStatus>,
  scrollInto: vi.fn(),
  reorder: vi.fn(async ({ order }: { order: string[] }) => ({ goal: { checklistOrder: order } })),
}))

vi.mock('@/lib/scroll-within', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scrollIntoOwnContainer: (...args: unknown[]) => mocks.scrollInto(...args),
}))

vi.mock('./goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateGoal: () => ({ mutate: mocks.updateGoal, mutateAsync: vi.fn(), isPending: false }),
  useReorderGoalChecklist: () => ({ mutateAsync: mocks.reorder, isPending: false, variables: undefined }),
}))
vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  updateGoalChecklistItem: mocks.updateItem,
  removeGoalChecklistItem: mocks.removeItem,
  locateChatMessage: vi.fn(async (_managerId: string, messageId: string) => ({
    message: { id: messageId, seq: 1, at: '2026-11-01T00:00:00.000Z', kind: 'user', text: 'Raised in the fixture chat' },
    thread: { kind: 'goal', goalId: 'g1' },
  })),
}))
vi.mock('./goal-checklist-removal', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRequestChecklistRemoval: () => mocks.requestRemoval,
}))
vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useReferenceStatuses: () => (ref: { projectId: string; number: number }) =>
    mocks.prStatus[`${ref.projectId}#${ref.number}`] ? { state: 'ready', status: mocks.prStatus[`${ref.projectId}#${ref.number}`] } : { state: 'idle' },
}))

vi.mock('@/api/new-view-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runReferenceQuery: (projectId: string, target: { runId: string }) => ({
    queryKey: ['run-reference', projectId, target.runId],
    queryFn: async () => ({ runs: mocks.runs }),
    initialData: { runs: mocks.runs },
  }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  mocks.runs = []
  mocks.prStatus = {}
})

const baseGoal = (over: Partial<GoalSummary> = {}): GoalSummary => ({
  id: 'g1',
  title: 'Ship checkout',
  status: 'active',
  kind: 'once',
  routineRefs: [],
  taskRefs: [],
  taskCount: 0,
  routineCount: 0,
  waitingTaskCount: 0,
  effectiveMergeProposals: 'card',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-10T00:00:00.000Z',
  ...over,
} as GoalSummary)

const task = (over: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'shop',
  runId: 'r1',
  linkedAt: '2026-11-01T00:00:00.000Z',
  title: 'Checkout retries',
  status: 'done',
  taskState: 'done',
  workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z',
  createdAt: '2026-11-01T10:00:00.000Z',
  ...over,
})

function renderSection(props: {
  goal: GoalSummary
  tasks?: GoalTask[]
  prStatuses?: ReadonlyMap<string, ReferenceStatus>
  mode?: 'sidebar' | 'done'
  onShowDone?: () => void
  onMarkDone?: (open?: readonly string[]) => void
  focusItem?: { id: string; key: string }
}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  const content = (goal: GoalSummary) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalChecklistSection
          manager={managerFixture({ id: 'ws', connectedProjectIds: ['shop'] })}
          goal={goal}
          view={{ tasks: props.tasks ?? [], prStatuses: props.prStatuses ?? new Map() }}
          scope={{ workspaceId: 'ws', goalId: goal.id }}
          {...(props.mode ? { mode: props.mode } : {})}
          {...(props.onShowDone ? { onShowDone: props.onShowDone } : {})}
          {...(props.onMarkDone ? { onMarkDone: props.onMarkDone } : {})}
          {...(props.focusItem ? { focusItem: props.focusItem } : {})}
        />
      </MemoryRouter>
    </QueryClientProvider>
  )
  const rendered = render(content(props.goal))
  return (goal: GoalSummary) => rendered.rerender(content(goal))
}

const pending = (itemId: string, title: string, over: Partial<GoalItemRemoval> = {}): GoalItemRemoval => ({
  itemId, title, kind: 'saved', done: false, tasks: [],
  attemptId: '23ca2ef0-efa9-4bad-a36b-63912cc0d4c3', status: 'pending', ...over,
})

const mine = (id: string, title: string, done: boolean, over: object = {}) => ({ id, title, done, ...over })

function openRowMenu(title: string) {
  fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${title}` }), { key: 'Enter' })
}

function removalAction(title: string) {
  fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${title}` }), { key: 'Enter' })
  return screen.getByRole('menuitem', { name: 'Remove' })
}

describe('GoalChecklistSection', () => {
  it('paints [[pr:…]] and [[task:…]] markers in open and Done row titles as chips, never raw text', () => {
    const title = 'Follow up on [[pr:shop/466]] after [[task:shop/run-abc12345]]'
    const goal = baseGoal({ checklist: { mine: [
      mine('open', title, false),
      mine('done', title, true, { fromMessageId: 'm1', doneAt: '2026-11-10T00:00:00.000Z' }),
    ] } })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'shop', name: 'Shop', repoUrl: 'https://github.com/o/shop' }], bootProject: null, projectsDir: '' })
    const mount = (mode: 'sidebar' | 'done') => render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GoalChecklistSection manager={managerFixture({ id: 'ws', connectedProjectIds: ['shop'] })} goal={goal} view={{ tasks: [], prStatuses: new Map() }} scope={{ workspaceId: 'ws', goalId: goal.id }} mode={mode} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    for (const [mode, slot] of [['sidebar', 'whats-left-item-open'], ['done', 'whats-left-item-done']] as const) {
      const { container, unmount } = mount(mode)
      const row = container.querySelector(`[data-slot="${slot}"]`)!
      expect(row.textContent).not.toMatch(/\[\[(pr|task):/)
      expect(row.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/o/shop/pull/466')
      expect(row.querySelector('[data-slot="task-marker"]')).toBeTruthy()
      // The chips' links never sit inside the row's own link or button.
      expect(row.querySelector('a [data-slot="pr-chip"], button [data-slot="pr-chip"]')).toBeNull()
      unmount()
    }
  })

  it('selects and scrolls to the item a chat TODO chip opened, open or done', async () => {
    const scrolled: string[] = []
    mocks.scrollInto.mockImplementation((target: HTMLElement) => { scrolled.push(target.getAttribute('data-slot')!) })
    // Only the panel's own scroller moves: scrollIntoView would also shift the page (item-fd376e).
    const native = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = native
    onTestFinished(() => { Element.prototype.scrollIntoView = original })
    const goal = baseGoal({ checklist: { mine: [
      mine('a', 'Titles overlap', false, { fromMessageId: 'm1' }),
      mine('b', 'Toast hides it', false),
      mine('c', 'Shipped fix', true, { fromMessageId: 'm1', doneAt: '2026-11-10T00:00:00.000Z' }),
    ] } })
    renderSection({ goal, focusItem: { id: 'a', key: 'k1' } })
    const row = document.querySelector('[data-slot="whats-left-item-a"]')!
    expect(row.getAttribute('data-highlighted')).toBe('true')
    await waitFor(() => expect(scrolled).toEqual(['whats-left-item-a']))
    cleanup()

    renderSection({ goal, mode: 'done', focusItem: { id: 'c', key: 'k2' } })
    await waitFor(() => expect(scrolled).toEqual(['whats-left-item-a', 'whats-left-item-c']))
    expect(native).not.toHaveBeenCalled()
    expect(document.querySelector('[data-slot="whats-left-item-c"]')!.className).toContain('ring-2')
  })

  it('shows a working indicator for a single running item, without a reorder button', () => {
    const worker = task({ status: 'running', taskState: 'in_progress' })
    renderSection({
      goal: baseGoal({ checklist: { mine: [mine('confirm', 'Confirm the release', false, { task: worker })] } }),
      tasks: [worker],
    })
    // The title opens the item's task; the rest sits in the ⋯ menu (spec 2026-12-11 §4).
    expect(screen.getByRole('link', { name: 'Confirm the release', description: 'Working' }).getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/shop/r1')
    expect(screen.queryByRole('button', { name: 'Details for Confirm the release' })).toBeNull()
    expect(screen.queryByRole('img', { name: 'Working' })).toBeNull()
    expect(document.querySelector('[data-slot="goal-checklist-working-indicator"]')).toBeNull()
    expect(document.querySelector('[data-slot="whats-left-item-confirm"] [data-slot="checklist-item-title"]')!.classList.contains('checklist-shimmer')).toBe(true)
    expect(screen.queryByRole('button', { name: /^Reorder/ })).toBeNull()
  })

  it('shows active routine work after its linked task is done and keeps decisions visible during other work', () => {
    const settled = task({ runId: 'settled' })
    const worker = task({ status: 'running', taskState: 'in_progress' })
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('confirm', 'Confirm the release', false, { task: worker })] },
        itemWork: { confirm: { state: 'waiting' } },
        routineItems: [{ id: 'check-links', title: 'Check the links', state: 'working', task: settled }],
      }),
      tasks: [settled, worker],
    })
    expect(screen.getByRole('button', { name: 'Reorder Check the links' }).getAttribute('title')).not.toContain('Work is running')
    expect(screen.getByRole('link', { name: 'Check the links' }).querySelector('[data-slot="checklist-item-title"]')!.classList.contains('checklist-shimmer')).toBe(true)
    const confirmation = within(document.querySelector('[data-slot="whats-left-item-confirm"]')!)
    expect(confirmation.getByText('Awaiting you').hidden).toBe(false)
    expect(confirmation.getByRole('link', { name: 'Confirm the release', description: 'Awaiting you · work is running' })).toBeTruthy()
    expect(confirmation.queryByRole('checkbox')).toBeNull()
  })

  it('lists open items and the Done shortcut without add-item controls', () => {
    const onShowDone = vi.fn()
    renderSection({
      goal: baseGoal({ checklist: { mine: [mine('a', 'Phone rows too small', true), mine('b', 'Drafts card blocks the view', false), mine('c', 'Badge overlaps', false)] } }),
      onShowDone,
    })
    const section = screen.getByRole('region', { name: 'Checklist 2 left' })
    expect(screen.getByRole('heading', { name: 'Checklist 2 left' })).toBeTruthy()
    expect(section.querySelector('[data-slot="goal-checklist-count"]')!.textContent).toBe('2 left')
    const open = section.querySelector('[data-slot="whats-left-open"]')!
    expect([...open.querySelectorAll('[data-slot="checklist-item-plain"]')].map((el) => el.textContent)).toEqual(['Drafts card blocks the view', 'Badge overlaps'])
    const toggle = section.querySelector('[data-slot="goal-checklist-done-toggle"]')!
    expect(toggle.textContent).toBe('Done (1)')
    expect(section.textContent).not.toContain('Phone rows too small')
    fireEvent.click(toggle)
    expect(onShowDone).toHaveBeenCalledOnce()
    expect(section.textContent).not.toContain('Phone rows too small')
    expect(within(section).queryByRole('textbox')).toBeNull()
    expect(within(section).queryByRole('button', { name: 'Add' })).toBeNull()
    expect(section.querySelector('form')).toBeNull()
    expect(mocks.updateGoal).not.toHaveBeenCalled()
  })

  it('shows the empty checklist without add-item controls', () => {
    renderSection({ goal: baseGoal(), onShowDone: vi.fn() })
    const section = screen.getByRole('region', { name: 'Checklist' })
    expect(within(section).getByText('Nothing on the checklist yet.')).toBeTruthy()
    expect(within(section).queryByRole('textbox')).toBeNull()
    expect(within(section).queryByRole('button', { name: 'Add' })).toBeNull()
    expect(section.querySelector('form')).toBeNull()
  })

  it('a routine goal with an empty checklist says its runs fill it, not "All caught up"', () => {
    renderSection({ goal: baseGoal({ kind: 'ongoing', routineCount: 1, nextRoutineRunAt: '2030-01-01T09:00:00.000Z' }), onShowDone: vi.fn() })
    const section = screen.getByRole('region', { name: 'Checklist' })
    expect(within(section).getByText('Runs add their follow-ups here.')).toBeTruthy()
    expect(within(section).queryByText(/All caught up/)).toBeNull()
  })

  it('never renders a "things need you" summary line under the Checklist heading', () => {
    renderSection({
      goal: baseGoal({
        kind: 'ongoing',
        routineCount: 1,
        nextRoutineRunAt: '2030-01-01T09:00:00.000Z',
        checklist: { mine: [mine('a', 'Fix checkout retry', false, { task: { projectId: 'shop', runId: 'r1' } })] },
        itemWork: { a: { state: 'waiting', worker: { projectId: 'shop', runId: 'r1', title: 'Fix checkout retry', taskState: 'waiting_on_you' }, prs: [{ projectId: 'shop', number: 101 }] } },
        routineItems: [
          {
            id: 'r-await',
            title: 'Follow up on PR 102',
            state: 'awaiting-you',
            task: { projectId: 'shop', runId: 'r2' },
            subject: { kind: 'pr', number: 102 },
            decision: { kind: 'goal-message', messageId: 'card-1' },
          },
        ],
      }),
      onShowDone: vi.fn(),
    })
    const section = screen.getByRole('region', { name: /^Checklist\b/ })
    expect(section.querySelector('[data-slot="goal-needs-you"]')).toBeNull()
    expect(within(section).queryByText(/things? needs? you/i)).toBeNull()
    expect(within(section).queryByText(/act on #/i)).toBeNull()
    expect(within(section).getByText('Fix checkout retry')).toBeTruthy()
    expect(within(section).getByText('Follow up on PR 102')).toBeTruthy()
  })

  it('a recurring goal no routine serves keeps the plain empty checklist', () => {
    renderSection({ goal: baseGoal({ kind: 'ongoing' }), onShowDone: vi.fn() })
    const section = screen.getByRole('region', { name: 'Checklist' })
    expect(within(section).getByText('Nothing on the checklist yet.')).toBeTruthy()
    expect(within(section).queryByText(/Runs add their follow-ups/)).toBeNull()
  })

  it('keeps a completed item and its read-only status while removal is pending in Done', async () => {
    const goal = baseGoal({ checklist: { mine: [mine('a', 'Phone rows too small', true), mine('b', 'Drafts card blocks the view', false)] } })
    const rerender = renderSection({
      mode: 'done',
      goal,
    })
    expect(screen.queryByText('Drafts card blocks the view')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    fireEvent.click(screen.getByRole('img', { name: 'Done' }))
    expect(screen.getByText('Phone rows too small')).toBeTruthy()
    expect(mocks.updateItem).not.toHaveBeenCalled()
    expect(mocks.updateGoal).not.toHaveBeenCalled()
    fireEvent.click(removalAction('Phone rows too small'))
    expect(mocks.requestRemoval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Ask manager to remove' }))
    expect(mocks.requestRemoval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'a', done: true }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    rerender({ ...goal, checklistRemovals: [pending('a', 'Phone rows too small', { done: true })] })
    expect(screen.getByText('Phone rows too small')).toBeTruthy()
    expect(screen.getByText('Removal requested').getAttribute('role')).toBe('status')
    const remove = removalAction('Phone rows too small')
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(remove)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(mocks.removeItem).not.toHaveBeenCalled()
  })

  it('uses the task list day groups for actual ticks and keeps undated history at the end', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 3, 12))
    try {
      const yesterday = new Date(2026, 11, 2, 12).toISOString()
      const today = new Date(2026, 11, 3, 9).toISOString()
      renderSection({
        mode: 'done',
        goal: baseGoal({ checklist: { mine: [
          mine('legacy', 'Legacy tick', true, { addedAt: today }),
          mine('fix', 'Landed yesterday', true, { fixedIn: { at: yesterday } }),
          mine('manual', 'Manually checked today', true, { doneAt: today, fixedIn: { at: yesterday } }),
        ] } }),
      })
      const list = screen.getByRole('region', { name: 'Done checklist items' })
      expect([...list.querySelectorAll('[data-slot="goal-list-day"], [data-slot="goal-list-row-title"]')].map((node) => node.textContent)).toEqual([
        'Today', 'Manually checked today',
        'Yesterday', 'Landed yesterday',
        'Date unavailable', 'Legacy tick',
      ])
      expect(within(list).getByText('Done · 3h')).toBeTruthy()
      expect(within(list).getByText('Done')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('highlights new rows at their saved position and leaves first-load rows alone', () => {
    vi.useFakeTimers()
    try {
      const gate = mine('verify', 'Verify checkout', false)
      const work = mine('work', 'Fix the toast', false)
      const urgent = mine('urgent', 'Restore checkout', false)
      const rerender = renderSection({ goal: baseGoal({ checklist: { mine: [gate, work] } }) })
      const open = document.querySelector('[data-slot="whats-left-open"]')!
      const titles = () => [...open.querySelectorAll('[data-slot="checklist-item-plain"]')].map((el) => el.textContent)
      const highlighted = () => [...open.querySelectorAll('[data-highlighted]')].map((el) => el.getAttribute('data-slot'))
      expect(titles()).toEqual([work.title, gate.title])
      expect(highlighted()).toEqual([])

      rerender(baseGoal({ checklist: { mine: [gate, work, urgent] }, checklistOrder: [urgent.id, work.id, gate.id] }))
      expect(titles()).toEqual([urgent.title, work.title, gate.title])
      expect(highlighted()).toEqual(['whats-left-item-urgent'])
      expect(screen.getByRole('button', { name: 'Reorder Restore checkout' })).toBeTruthy()
      act(() => vi.advanceTimersByTime(1800))
      expect(highlighted()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an item’s project and chat links in its ⋯ menu, never its tasks (item-416b02, spec 2026-12-11 §4)', () => {
    mocks.runs = [{ id: 'child-1', projectId: 'shop', title: 'Fix the drafts card', task: 't', workflow: 'quick-task', status: 'running', createdAt: '2026-11-10T00:00:00.000Z', lastActivityAt: '2026-11-10T00:00:00.000Z' }]
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('item-a', 'Drafts card blocks the view', false, { task: { projectId: 'shop', runId: 'child-1' }, fromMessageId: 'msg 1', addedBy: 'manager' })] },
      }),
    })
    const row = document.querySelector('[data-slot="whats-left-item-item-a"]')!
    expect(row.querySelector('[data-slot="checklist-item-detail"]')).toBeNull()
    expect(row.querySelector('[data-slot="checklist-item-expand"]')).toBeNull()
    expect(row.querySelector('[data-slot="goal-item-task"]')).toBeNull()
    expect(row.querySelector('[data-slot="goal-checklist-project"]')).toBeNull()
    // Its one task is not "more work" the row can open: the panel lists no tasks.
    expect(row.querySelector('[data-slot="goal-checklist-more"]')).toBeNull()
    expect(within(row as HTMLElement).queryByRole('link', { name: /Fix the drafts card/ })).toBeNull()

    openRowMenu('Drafts card blocks the view')
    expect(screen.getByRole('menuitem', { name: 'Tasks in shop' }).getAttribute('href')).toBe('/p/shop/tasks')
    expect(screen.getByRole('menuitem', { name: 'Raised in the chat' }).getAttribute('href')).toMatch(/\/goals\/g1#message-msg%201$/)
    expect(screen.queryByRole('menuitem', { name: /Fix the drafts card/ })).toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(row.querySelector('[data-slot="goal-checklist-working-indicator"]')).toBeNull()
    expect(row.querySelector('[data-slot="checklist-item-title"]')!.classList.contains('checklist-shimmer')).toBe(true)
    expect(mocks.updateItem).not.toHaveBeenCalled()
    fireEvent.click(removalAction('Drafts card blocks the view'))
    expect(screen.getByText('Work may already have started on it.')).toBeTruthy()
    expect(mocks.requestRemoval).not.toHaveBeenCalled()
    expect(mocks.removeItem).not.toHaveBeenCalled()
  })

  it('lists no task rows anywhere in the panel checklist (item-416b02)', () => {
    const lead = task({ runId: 'lead', title: 'Lead task title', prNumber: 70, taskState: 'in_progress', status: 'running', viaItem: true })
    const child = task({ runId: 'child', title: 'Child task title', viaItem: true })
    const prTask = task({ runId: 'pr-task', title: 'PR task title', prNumber: 81 })
    const loose = task({ runId: 'loose', title: 'Loose task title', taskState: 'in_progress', status: 'running' })
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', 'Item with work', false, { task: { projectId: 'shop', runId: 'lead' } })] },
        itemWork: { a: { state: 'working', prs: [{ projectId: 'shop', number: 70 }], children: [child] } },
      }),
      tasks: [lead, child, prTask, loose],
    })
    expect(document.querySelector('[data-slot="checklist-item-detail"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-item-task"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-checklist-more"]')).toBeNull()
    for (const title of ['Lead task title', 'Child task title']) {
      expect(screen.queryByRole('link', { name: new RegExp(title) })).toBeNull()
    }
    // A task's own row title opens it; no other link names it.
    for (const title of ['PR task title', 'Loose task title']) {
      expect(screen.getByRole('link', { name: new RegExp(title) }).getAttribute('data-slot')).toBe('checklist-item-open')
    }
  })

  it('lists no task fold on Done rows, as in the prototype (item-416b02)', () => {
    const lead = task({ runId: 'lead', title: 'Lead task title', viaItem: true })
    const child = task({ runId: 'child', title: 'Child task title', viaItem: true })
    renderSection({
      mode: 'done',
      goal: baseGoal({
        checklist: { mine: [mine('a', 'Shipped item', true, { doneAt: '2026-11-10T00:00:00.000Z', task: { projectId: 'shop', runId: 'lead' } })] },
        itemWork: { a: { state: 'fixed', prs: [], children: [child] } },
      }),
      tasks: [lead, child],
    })
    const list = screen.getByRole('region', { name: 'Done checklist items' })
    expect(within(list).getByText('Shipped item')).toBeTruthy()
    expect(within(list).queryByRole('button', { name: /\d+ tasks/ })).toBeNull()
    expect(within(list).queryByText('Child task title')).toBeNull()
  })

  it('shows the batched PR status even when the checklist PR has no goal task', () => {
    const url = 'https://github.com/acme/checkout/pull/42'
    mocks.prStatus['shop#42'] = 'merged'
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', 'Badge overlaps', false)] },
        itemWork: { a: { state: 'fixed', prs: [{ projectId: 'shop', number: 42, url }] } },
      }),
    })
    expect(screen.getByRole('link', { name: 'Open the pull request for Badge overlaps — Merged' }).getAttribute('href')).toBe(url)
    expect(screen.queryByRole('img', { name: 'Open' })).toBeNull()
    // The chip is the PR's one link: the ⋯ menu does not repeat it.
    openRowMenu('Badge overlaps')
    expect(screen.queryAllByRole('menuitem').filter((entry) => entry.getAttribute('href') === url)).toHaveLength(0)
  })

  it('shows only the latest unmerged PR plus the other PRs, never the item\u2019s tasks', () => {
    const url = (number: number) => `https://github.com/acme/checkout/pull/${number}`
    const pr = (number: number) => ({ projectId: 'shop', number, url: url(number) })
    const title = 'Badge overlaps the long checkout title and presses against the compact row actions'
    const lead = task({ runId: 'lead', title: 'Update checkout', prNumber: 70, taskState: 'in_progress', status: 'running', viaItem: true })
    const child = task({ runId: 'review', title: 'Review checkout', prNumber: 72, viaItem: true })
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', title, false, { task: { projectId: 'shop', runId: 'lead' } })] },
        itemWork: { a: { state: 'working', prs: [pr(73), pr(72), pr(71), pr(72)], children: [child, child] } },
      }),
      tasks: [lead, child],
      prStatuses: new Map([['shop#73', 'merged'], ['shop#72', 'draft'], ['shop#71', 'open']]),
    })
    const row = document.querySelector<HTMLElement>('[data-slot="whats-left-item-a"]')!
    const titleLink = within(row).getByRole('link', { name: title })
    const primary = row.querySelector<HTMLElement>('[data-slot="pr-chip"]')!
    expect(titleLink.getAttribute('title')).toBe(title)
    expect(titleLink.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/shop/lead')
    expect(primary.getAttribute('href')).toBe(url(72))
    expect(primary.getAttribute('data-status')).toBe('draft')
    const more = row.querySelector<HTMLElement>('[data-slot="goal-checklist-more"]')!
    expect(more.textContent).toBe('+2')
    expect(within(row).queryByText('In progress')).toBeNull()
    expect(titleLink.closest('[data-slot="checklist-item-title-line"]')?.nextElementSibling?.contains(primary)).toBe(true)

    // The other PRs, and the project, are in the row's ⋯ menu (spec 2026-12-11 §4).
    openRowMenu(title)
    const prLinks = screen.getAllByRole('menuitem').filter((entry) => entry.textContent?.startsWith('Open PR #'))
    expect(prLinks.map((link) => link.getAttribute('href'))).toEqual([url(73), url(71)])
    expect(screen.getByRole('menuitem', { name: 'Tasks in shop' }).getAttribute('href')).toBe('/p/shop/tasks')
    expect(screen.queryByRole('menuitem', { name: /Update checkout|Review checkout|#70/ })).toBeNull()
  })

  it('shows the latest worked-on PR when every associated PR is merged or closed', () => {
    const pr = (number: number) => ({ projectId: 'shop', number })
    mocks.prStatus = { 'shop#9': 'merged', 'shop#11': 'closed' }
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', 'Check checkout', false)] },
        itemWork: { a: { state: 'finished', prs: [pr(9), pr(11)] } },
      }),
    })
    const row = document.querySelector<HTMLElement>('[data-slot="whats-left-item-a"]')!
    expect(within(row).getByText('#9').getAttribute('data-status')).toBe('merged')
    expect(within(row).queryByText('#11')).toBeNull()
    expect(within(row).getByText('+1')).toBeTruthy()
  })

  it('uses the confirmed open PR when a newer PR has no forge status', () => {
    const pr = (number: number) => ({ projectId: 'shop', number })
    mocks.prStatus = { 'shop#11': 'open' }
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', 'Check checkout', false)] },
        itemWork: { a: { state: 'working', prs: [pr(12), pr(11)] } },
      }),
    })
    const row = document.querySelector<HTMLElement>('[data-slot="whats-left-item-a"]')!
    expect(within(row).getByText('#11').getAttribute('data-status')).toBe('open')
    expect(within(row).queryByText('#12')).toBeNull()
  })

  it.each([
    { status: 'ready', mode: 'sidebar', label: 'Ready to merge', tone: 'text-success-strong' },
    { status: 'merged', mode: 'done', label: 'Merged', tone: 'text-merged' },
  ] as const)('uses the group title, URL and forge state in the $mode layout', ({ status, mode, label, tone }) => {
    const url = 'https://github.com/acme/checkout/pull/2641'
    const title = 'Keep checkout open on retry'
    renderSection({
      goal: baseGoal(),
      mode,
      tasks: [
        task({ runId: 'review', title: 'Re-review PR #2641 after CI', prNumber: 2641, prUrl: url, prTitle: title, workflow: 'review', taskState: 'waiting_on_you' }),
        task({ runId: 'lead', title: 'Change checkout', prNumber: 2641 }),
      ],
      prStatuses: new Map([['shop#2641', status]]),
    })
    const primary = screen.getByRole('link', { name: title })
    const pr = screen.getByRole('link', { name: `Open the pull request for ${title} — ${label}` })
    expect(pr.getAttribute('href')).toBe(url)
    expect(pr.classList.contains(tone)).toBe(true)
    expect(screen.queryByRole('link', { name: 'Tasks in shop' })).toBeNull()
    expect(screen.queryByText('Re-review PR #2641 after CI')).toBeNull()
    if (mode === 'done') expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()
    else expect(screen.getByRole('link', { name: title, description: 'Awaiting you' })).toBeTruthy()
    if (mode === 'done') {
      expect(primary.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/shop/lead')
      // Done rows carry no task fold (item-416b02): the row links its lead task only.
      expect(screen.queryByRole('button', { name: /\d+ tasks/ })).toBeNull()
      expect(screen.queryByRole('link', { name: 'Re-review PR #2641 after CI' })).toBeNull()
      return
    }
    expect(primary.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/shop/lead')
    openRowMenu(title)
    expect(screen.queryByRole('menuitem', { name: /Change checkout/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Tasks in shop' }).getAttribute('href')).toBe('/p/shop/tasks')
    expect(screen.queryByText('Re-review PR #2641 after CI')).toBeNull()
  })

  it('keeps a closed PR chip on a stored item with explicit PR work', () => {
    const url = 'https://github.com/acme/checkout/pull/42'
    mocks.prStatus['shop#42'] = 'closed'
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', 'Badge overlaps', false)] },
        itemWork: { a: { state: 'finished', prs: [{ projectId: 'shop', number: 42, url }] } },
      }),
    })
    const chip = screen.getByRole('link', { name: 'Open the pull request for Badge overlaps — Closed' })
    expect(chip.getAttribute('href')).toBe(url)
    expect(chip.querySelector('.lucide-circle-minus')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /Open the pull request/ })).toHaveLength(1)
  })

  it('keeps forge closure in Done history with a neutral status and the exact PR', () => {
    const prUrl = 'https://github.com/example/sample/pull/13'
    renderSection({
      goal: baseGoal(),
      mode: 'done',
      tasks: [task({ prNumber: 13, prUrl, prStatus: 'closed', prEndedAt: '2026-11-10T10:00:00.000Z', taskState: 'cancelled', status: 'cancelled' })],
      prStatuses: new Map([['shop#13', 'closed']]),
    })
    expect(screen.queryByRole('img', { name: 'Done' })).toBeNull()
    expect(screen.getByRole('img', { name: 'Closed without merging' }).getAttribute('data-task-state')).toBe('queued')
    const chip = screen.getByRole('link', { name: /Open the pull request for .* — Closed/ })
    expect(chip.getAttribute('href')).toBe(prUrl)
    expect(chip.querySelector('.lucide-circle-minus')).toBeTruthy()
  })

  it.each(['sidebar', 'done'] as const)('explains why routine items cannot be removed in %s', (mode) => {
    const title = 'Scheduled review'
    renderSection({
      mode,
      goal: baseGoal({ routineItems: [{
        id: 'routine:review', title, state: mode === 'done' ? 'done' : 'open', task: { projectId: 'shop', runId: 'review' },
      }] }),
    })
    const remove = removalAction(title)
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByText('Items generated by routines can’t be removed individually.')).toBeTruthy()
    fireEvent.click(remove)
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(mocks.requestRemoval).not.toHaveBeenCalled()
  })

  it('shows derived task status and keeps dismissal and gap task actions separate', () => {
    renderSection({
      goal: baseGoal({ checklist: { gaps: [{ id: 'flag', title: 'Drop old feature flag' }] } }),
      tasks: [task({ taskState: 'waiting_on_you', title: 'Fix checkout crash' })],
    })
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.getByRole('link', { name: 'Fix checkout crash', description: 'Awaiting you' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Awaiting you' })).toBeNull()
    expect(mocks.updateGoal).not.toHaveBeenCalled()
    fireEvent.click(removalAction('Drop old feature flag'))
    expect(mocks.updateGoal).not.toHaveBeenCalled()
    expect(mocks.requestRemoval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.querySelector('[data-slot="whats-left-start-flag"]')!.textContent).toBe('Start task')
  })

  it('says Not started on an item with no task, with Start task for a gap and the chat link otherwise (spec 2026-12-11 §4)', () => {
    renderSection({
      goal: baseGoal({ checklist: {
        gaps: [{ id: 'flag', title: 'Drop old feature flag' }],
        mine: [mine('a', 'Readable model switcher', false, { fromMessageId: 'm1' })],
      } }),
    })
    const gap = within(document.querySelector<HTMLElement>('[data-slot="whats-left-item-gap:flag"]')!)
    expect(gap.getByText('Not started')).toBeTruthy()
    // Visible on the row without expanding it, and only once.
    expect(gap.getAllByRole('button', { name: 'Start task' })).toHaveLength(1)
    const item = within(document.querySelector<HTMLElement>('[data-slot="whats-left-item-a"]')!)
    expect(item.getByText('Not started')).toBeTruthy()
    expect(item.queryByRole('button', { name: 'Start task' })).toBeNull()
    expect(item.getByRole('link', { name: 'Raised in the chat' }).getAttribute('href')).toBe('/ws/ws/goals/g1#message-m1')
    // Without a task the title is plain text: nothing expands.
    expect(item.queryByRole('button', { name: 'Readable model switcher' })).toBeNull()
  })

  it('shows the task diff size when its run index row carries one', async () => {
    const worker = task({ status: 'running', taskState: 'in_progress' })
    mocks.runs = [{ projectId: 'shop', id: 'r1', diffStat: { adds: 42, dels: 8, files: 2 } }]
    renderSection({
      goal: baseGoal({ checklist: { mine: [mine('a', 'Unified send button', false, { task: worker })] } }),
      tasks: [worker],
    })
    const diff = await waitFor(() => document.querySelector<HTMLElement>('[data-slot="whats-left-item-a"] [data-slot="goal-checklist-diff"]')!)
    expect(diff.textContent).toBe('+42 −8')
  })

  it('lists a PR once: the item that carries it hides its separate PR row', () => {
    const prTask = task({ runId: 'lead', title: 'Change checkout', prNumber: 2753, prUrl: 'https://github.com/acme/checkout/pull/2753', status: 'running', taskState: 'in_progress' })
    renderSection({
      goal: baseGoal({ checklist: { mine: [mine('a', 'Unified send button', false, { task: { projectId: 'shop', runId: 'lead' } })] } }),
      tasks: [prTask],
      prStatuses: new Map([['shop#2753', 'review-required']]),
    })
    expect(document.querySelector('[data-slot="whats-left-item-pr:shop#2753"]')).toBeNull()
    expect(document.querySelectorAll('[data-slot="pr-chip"]')).toHaveLength(1)
    expect(within(document.querySelector<HTMLElement>('[data-slot="whats-left-item-a"]')!).getByText('#2753')).toBeTruthy()
  })

  it('shows a failed wake without claiming removal is pending', async () => {
    mocks.requestRemoval.mockRejectedValueOnce(new Error('The manager is inactive.'))
    renderSection({ goal: baseGoal({ checklist: { mine: [mine('a', 'Keep the callback', false)] } }) })
    fireEvent.click(removalAction('Keep the callback'))
    fireEvent.click(screen.getByRole('button', { name: 'Ask manager to remove' }))
    expect((await screen.findByRole('alert')).textContent).toBe('The manager is inactive.')
    expect(screen.queryByText('Removal requested')).toBeNull()
    expect(screen.getByText('Keep the callback')).toBeTruthy()
    expect(mocks.removeItem).not.toHaveBeenCalled()
  })

  it('retains a pending derived task after it stops appearing in current work', () => {
    const title = 'Review the fixture'
    renderSection({ goal: baseGoal({
      checklistRemovals: [pending('task:shop/r1', title, { kind: 'task', tasks: [{ projectId: 'shop', runId: 'r1' }] })],
    }) })
    expect(screen.getByText(title)).toBeTruthy()
    expect(screen.getByText('Removal requested').getAttribute('role')).toBe('status')
    expect(removalAction(title).getAttribute('aria-disabled')).toBe('true')
  })

  it('groups open items whose work sits in one open PR under one collapsed row, counting items (item-4a914d)', () => {
    const shared = { projectId: 'shop', number: 81, url: 'https://github.com/acme/checkout/pull/81' }
    mocks.prStatus['shop#81'] = 'ready'
    mocks.prStatus['shop#82'] = 'draft'
    const onMarkDone = vi.fn()
    renderSection({
      goal: baseGoal({
        checklist: { mine: [
          mine('a', 'Fix badge spacing', false),
          mine('b', 'Polish empty state', false),
          mine('c', 'Tidy toolbar', false),
          mine('d', 'Write release notes', false),
          mine('e', 'Separate fix', false),
        ] },
        checklistOrder: ['d', 'b', 'a', 'c', 'e'],
        itemWork: {
          a: { state: 'fixed', prs: [shared] },
          b: { state: 'fixed', prs: [shared] },
          c: { state: 'fixed', prs: [shared] },
          e: { state: 'fixed', prs: [{ projectId: 'shop', number: 82 }] },
        },
      }),
      onMarkDone,
    })
    const open = document.querySelector<HTMLElement>('[data-slot="whats-left-open"]')!
    const group = open.querySelector<HTMLElement>('[data-slot="goal-checklist-pr-group-shop#81"]')!
    // One row stands for the three items, in place of the highest-placed of them.
    expect([...open.children].map((child) => child.firstElementChild?.getAttribute('data-slot'))).toEqual([
      'whats-left-item-d', 'goal-checklist-pr-group-shop#81', 'whats-left-item-e',
    ])
    expect(within(group).getByText('ready to merge · 3 items')).toBeTruthy()
    expect(within(group).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([shared.url])
    expect(group.querySelector('[data-slot^="whats-left-item-"]')).toBeNull()
    expect(within(open).getByText('#82')).toBeTruthy()
    expect(screen.getByText('5 left')).toBeTruthy()

    const toggle = within(group).getByRole('button', { name: 'Pull request #81, ready to merge · 3 items' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const members = group.querySelector<HTMLElement>('[data-slot="goal-checklist-pr-group-items"]')!
    expect([...members.querySelectorAll('[data-slot^="whats-left-item-"]')].map((row) => row.getAttribute('data-slot'))).toEqual([
      'whats-left-item-b', 'whats-left-item-a', 'whats-left-item-c',
    ])
    // The shared PR shows once, on the group, not again on each item.
    expect(members.querySelectorAll('[data-slot="pr-chip"]')).toHaveLength(0)
    fireEvent.click(document.querySelector('[data-slot="whats-left-done-anyway"]')!)
    expect(onMarkDone).toHaveBeenCalledWith(['Fix badge spacing', 'Polish empty state', 'Tidy toolbar', 'Write release notes', 'Separate fix'])
  })

  it('moves a PR group as one, saving every member together past an item between them (item-4a914d)', async () => {
    const shared = { projectId: 'shop', number: 83 }
    mocks.prStatus['shop#83'] = 'ready'
    renderSection({
      goal: baseGoal({
        checklist: { mine: ['a', 'x', 'b', 'y', 'z'].map((id) => mine(id, `Synthetic item ${id}`, false)) },
        checklistOrder: ['a', 'x', 'b', 'y', 'z'],
        itemWork: { a: { state: 'fixed', prs: [shared] }, b: { state: 'fixed', prs: [shared] } },
      }),
    })
    fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder Synthetic item a' }), { key: 'ArrowDown' })
    await waitFor(() => expect(mocks.reorder).toHaveBeenCalledWith({ order: ['x', 'a', 'b', 'y', 'z'] }))
  })

  it('scrolls to a chat TODO\u2019s item once its PR group appears late (item-4a914d)', async () => {
    const scrolled: string[] = []
    mocks.scrollInto.mockImplementation((target: HTMLElement) => { scrolled.push(target.getAttribute('data-slot')!) })
    const shared = { projectId: 'shop', number: 84 }
    const items = { mine: [mine('a', 'Synthetic lead fix', false), mine('b', 'Synthetic follow-up fix', false)] }
    // The item's PR work arrives after the focus request, so its group forms late.
    const rerender = renderSection({ goal: baseGoal({ checklist: items }), focusItem: { id: 'b', key: 'k1' } })
    await waitFor(() => expect(scrolled).toEqual(['whats-left-item-b']))
    rerender(baseGoal({ checklist: items, itemWork: { a: { state: 'fixed', prs: [shared] }, b: { state: 'fixed', prs: [shared] } } }))
    const group = document.querySelector<HTMLElement>('[data-slot="goal-checklist-pr-group-shop#84"]')!
    expect(within(group).getByRole('button', { name: /Pull request #84/ }).getAttribute('aria-expanded')).toBe('true')
    // Rows have no fold of their own in the new view: the item is scrolled to, not focused.
    await waitFor(() => expect(scrolled).toEqual(['whats-left-item-b', 'whats-left-item-b']))
  })

  it('scrolls to a chat TODO’s item when it joins a PR group the user already opened (item-4a914d)', async () => {
    const scrolled: string[] = []
    mocks.scrollInto.mockImplementation((target: HTMLElement) => { scrolled.push(target.getAttribute('data-slot')!) })
    const shared = { projectId: 'shop', number: 85 }
    const items = { mine: [mine('a', 'Synthetic lead fix', false), mine('b', 'Synthetic late fix', false), mine('c', 'Synthetic tail fix', false)] }
    const work = { a: { state: 'fixed' as const, prs: [shared] }, c: { state: 'fixed' as const, prs: [shared] } }
    const rerender = renderSection({ goal: baseGoal({ checklist: items, itemWork: work }), focusItem: { id: 'b', key: 'k1' } })
    await waitFor(() => expect(scrolled).toEqual(['whats-left-item-b']))
    fireEvent.click(screen.getByRole('button', { name: /Pull request #85/ }))
    rerender(baseGoal({ checklist: items, itemWork: { ...work, b: { state: 'fixed', prs: [shared] } } }))
    await waitFor(() => expect(scrolled).toEqual(['whats-left-item-b', 'whats-left-item-b']))
  })

  it('keeps a PR only one open item carries on that item, and never groups merged PRs', () => {
    const pr = (number: number) => ({ projectId: 'shop', number })
    mocks.prStatus = { 'shop#90': 'merged', 'shop#91': 'ready' }
    renderSection({
      goal: baseGoal({
        checklist: { mine: [mine('a', 'First merged fix', false), mine('b', 'Second merged fix', false), mine('c', 'Lone fix', false)] },
        itemWork: { a: { state: 'finished', prs: [pr(90)] }, b: { state: 'finished', prs: [pr(90)] }, c: { state: 'fixed', prs: [pr(91)] } },
      }),
    })
    expect(document.querySelector('[data-slot^="goal-checklist-pr-group-"]')).toBeNull()
    expect(document.querySelectorAll('[data-slot="whats-left-open"] > *')).toHaveLength(3)
  })

  it('on a phone, marks the goal done from the list, anyway with its open titles', () => {
    const onMarkDone = vi.fn()
    renderSection({ goal: baseGoal({ checklist: { mine: [mine('a', 'Badge overlaps', false)] } }), onMarkDone })
    fireEvent.click(document.querySelector('[data-slot="whats-left-done-anyway"]')!)
    expect(onMarkDone).toHaveBeenCalledWith(['Badge overlaps'])
  })
})
