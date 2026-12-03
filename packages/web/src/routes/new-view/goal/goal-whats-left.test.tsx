import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyGoalChange, goalQueryKeys } from '@/api/goals'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import type { GoalSummary, GoalTask } from './goal-data'
import { deriveWhatsLeftItems, GoalWhatsLeftControl } from './goal-whats-left'

const mocks = vi.hoisted(() => ({
  updateGoal: vi.fn(),
  updateGoalAsync: vi.fn(),
  addItem: vi.fn(),
  updateItem: vi.fn(),
  removeItem: vi.fn(),
  runs: [] as unknown[],
}))

vi.mock('./goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateGoal: () => ({ mutate: mocks.updateGoal, mutateAsync: mocks.updateGoalAsync, isPending: false }),
  useGoalChecklistItems: () => ({ add: { mutate: mocks.addItem }, update: { mutate: mocks.updateItem }, remove: { mutate: mocks.removeItem } }),
}))
vi.mock('@/api/queries', () => ({
  useReferenceStatuses: () => () => ({ state: 'idle' }),
  useRunsIndex: () => ({ data: { runs: mocks.runs } }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  mocks.runs = []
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

function renderControl(props: { goal: GoalSummary; tasks: GoalTask[]; phone?: boolean; onMarkDone?: (openChecklistItems?: readonly string[]) => void }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  const onMarkDone = props.onMarkDone ?? vi.fn<(openChecklistItems?: readonly string[]) => void>()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalWhatsLeftControl
          manager={managerFixture({ id: 'ws', connectedProjectIds: ['shop'] })}
          goal={props.goal}
          view={{ tasks: props.tasks, prStatuses: new Map() }}
          scope={{ workspaceId: 'ws', goalId: props.goal.id }}
          phone={props.phone ?? false}
          markingDone={false}
          onMarkDone={onMarkDone}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onMarkDone }
}

describe('deriveWhatsLeftItems', () => {
  it('combines open PRs, live/failed tasks, uncovered gaps, and user items, respecting ticked & dismissed', () => {
    const goal = baseGoal({
      checklist: {
        gaps: [{ id: 'gap1', title: 'Remove old feature flag' }],
        mine: [{ id: 'm1', title: 'Update release notes', done: false }],
        dismissed: { 'task:shop/r-dismissed': true },
      },
    })
    const items = deriveWhatsLeftItems(
      goal,
      [
        task({ runId: 'r1', title: 'Add retry logic', prNumber: 2318, taskState: 'done' }),
        task({ runId: 'r2', title: 'Fix timeout', taskState: 'failed' }),
        task({ runId: 'r-dismissed', title: 'Ignored failure', taskState: 'failed' }),
      ],
      undefined,
      { workspaceId: 'ws', goalId: 'g1' },
      new Map([['shop#2318', 'ready']]),
    )
    expect(items.map((i) => ({ id: i.id, done: i.done, gap: Boolean(i.gap) }))).toEqual([
      { id: 'pr:shop#2318', done: false, gap: false },
      { id: 'task:shop/r2', done: false, gap: false },
      { id: 'gap:gap1', done: false, gap: true },
      { id: 'm1', done: false, gap: false },
    ])
  })
})

describe('GoalWhatsLeftControl', () => {
  it('omits the checklist on recurring goals', () => {
    renderControl({ goal: baseGoal({ kind: 'ongoing' }), tasks: [task({ taskState: 'in_progress' })] })
    expect(document.querySelector('[data-slot="goal-mark-done"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')).toBeNull()
  })

  it('shows "Nothing left" when all items are done and lets you mark done cleanly', () => {
    const { onMarkDone } = renderControl({ goal: baseGoal(), tasks: [task({ taskState: 'done' })] })
    const trigger = document.querySelector('[data-slot="goal-whats-left-trigger"]') as HTMLButtonElement
    expect(trigger.textContent).toContain('Nothing left')
    fireEvent.click(trigger)
    expect(document.querySelector('[data-slot="whats-left-empty"]')?.textContent).toContain('Nothing left')
    fireEvent.click(document.querySelector('[data-slot="whats-left-mark-done"]')!)
    expect(onMarkDone).toHaveBeenCalledWith()
  })

  it('shows open items count, supports adding an item, and allows Mark done anyway with open titles', () => {
    const goal = baseGoal({
      checklist: { gaps: [{ id: 'flag', title: 'Drop old feature flag' }] },
    })
    const { onMarkDone } = renderControl({ goal, tasks: [task({ taskState: 'failed', title: 'Fix checkout crash' })] })
    const trigger = document.querySelector('[data-slot="goal-whats-left-trigger"]') as HTMLButtonElement
    expect(trigger.textContent).toContain('2 left')
    fireEvent.click(trigger)
    expect(document.querySelector('[data-slot="whats-left-start-flag"]')?.textContent).toBe('Start task')

    fireEvent.change(document.querySelector('[data-slot="whats-left-add-input"]')!, { target: { value: 'Check metrics' } })
    fireEvent.click(document.querySelector('[data-slot="whats-left-add-btn"]')!)
    // Through the item route, so a manager's item added meanwhile is never overwritten.
    expect(mocks.addItem).toHaveBeenCalledWith({ title: 'Check metrics', addedBy: 'user' }, expect.anything())
    expect(mocks.updateGoal).not.toHaveBeenCalled()

    fireEvent.click(document.querySelector('[data-slot="whats-left-done-anyway"]')!)
    expect(onMarkDone).toHaveBeenCalledWith(['Failed: Fix checkout crash', 'Drop old feature flag'])
  })

  it('shows a manager-added item with its task chip and a way back to the message that raised it', () => {
    mocks.runs = [{ id: 'child-1', projectId: 'shop', title: 'Fix the drafts card', task: 't', workflow: 'quick-task', status: 'running', createdAt: '2026-11-10T00:00:00.000Z', lastActivityAt: '2026-11-10T00:00:00.000Z' }]
    const goal = baseGoal({
      checklist: {
        mine: [
          { id: 'item-a', title: 'Drafts card blocks the view', done: false, task: { projectId: 'shop', runId: 'child-1' }, fromMessageId: 'msg 1', addedBy: 'manager' },
          { id: 'item-b', title: 'Phone rows too small', done: true, doneBy: 'landed', task: { projectId: 'shop', runId: 'gone' } },
          { id: 'item-c', title: 'Badge overlaps', done: false, task: { projectId: 'shop', runId: 'r9' } },
        ],
      },
    })
    renderControl({ goal, tasks: [task({ runId: 'r9', title: 'Fix the badge', taskState: 'in_progress' })] })
    fireEvent.click(document.querySelector('[data-slot="goal-whats-left-trigger"]')!)
    const row = document.querySelector('[data-slot="whats-left-item-item-a"]')!
    const chip = row.querySelector('[data-slot="whats-left-item-task"]')!
    expect(chip.textContent).toContain('Fix the drafts card')
    expect(chip.getAttribute('href')).toMatch(/\/goals\/g1\/tasks\/shop\/child-1$/)
    expect(row.querySelector('[data-slot="whats-left-item-message"]')!.getAttribute('href')).toMatch(/\/goals\/g1#message-msg%201$/)
    const landed = document.querySelector('[data-slot="whats-left-item-item-b"]')!
    expect(landed.textContent).toContain('Its task landed')
    expect(landed.querySelector('[data-slot="whats-left-item-task"]')!.textContent).toContain('Task gone')
    // Not in the runs index yet: the goal's own task names it.
    expect(document.querySelector('[data-slot="whats-left-item-item-c"] [data-slot="whats-left-item-task"]')!.textContent).toContain('Fix the badge')
    // That task has no row of its own beside the item.
    expect(document.querySelector('[data-slot="whats-left-item-task:shop/r9"]')).toBeNull()

    fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Drafts card blocks the view done' }))
    expect(mocks.updateItem).toHaveBeenCalledWith({ itemId: 'item-a', done: true, by: 'user' }, expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Phone rows too small' }))
    expect(mocks.removeItem).toHaveBeenCalledWith('item-b', expect.anything())
    expect(mocks.updateGoal).not.toHaveBeenCalled()
  })

  it('renders a compact check icon button with count badge on phone', () => {
    renderControl({
      goal: baseGoal({ checklist: { gaps: [{ id: 'flag', title: 'Drop flag' }] } }),
      tasks: [],
      phone: true,
    })
    const trigger = document.querySelector('[data-slot="goal-whats-left-trigger"]') as HTMLButtonElement
    expect(trigger.getAttribute('aria-label')).toContain('1 left')
    expect(trigger.textContent).toContain('1')
    expect(screen.queryByText('Mark goal as done')).toBeNull()
  })

  it('ticks a landed item live when the server announces a goal change, with no reload', async () => {
    const open = baseGoal({ checklist: { mine: [{ id: 'i1', title: 'Fix the badge', done: false, task: { projectId: 'shop', runId: 'r9' } }] } })
    const landed = baseGoal({
      checklist: { mine: [{ id: 'i1', title: 'Fix the badge', done: true, doneBy: 'landed', task: { projectId: 'shop', runId: 'r9' } }] },
    })
    const read = vi.fn().mockResolvedValueOnce({ goal: open, tasks: [] }).mockResolvedValue({ goal: landed, tasks: [] })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    function LiveGoal() {
      const { data } = useQuery({ queryKey: goalQueryKeys.detail('ws', 'g1'), queryFn: read })
      if (!data) return null
      return (
        <GoalWhatsLeftControl
          manager={managerFixture({ id: 'ws', connectedProjectIds: ['shop'] })}
          goal={data.goal}
          view={{ tasks: data.tasks, prStatuses: new Map() }}
          scope={{ workspaceId: 'ws', goalId: 'g1' }}
          phone={false}
          markingDone={false}
          onMarkDone={vi.fn()}
        />
      )
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <LiveGoal />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const trigger = () => document.querySelector('[data-slot="goal-whats-left-trigger"]')
    await waitFor(() => expect(trigger()?.textContent).toContain('1 left'))
    applyGoalChange(client, JSON.stringify({ managerId: 'ws' }))
    await waitFor(() => expect(trigger()?.textContent).toContain('Nothing left'))
    expect(read).toHaveBeenCalledTimes(2)
  })
})
