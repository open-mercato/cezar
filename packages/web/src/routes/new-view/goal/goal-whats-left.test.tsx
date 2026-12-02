import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { managerFixture } from '@/routes/manager/manager-fixtures'

import type { GoalSummary, GoalTask } from './goal-data'
import { deriveWhatsLeftItems, GoalWhatsLeftControl } from './goal-whats-left'

const mocks = vi.hoisted(() => ({
  updateGoal: vi.fn(),
  updateGoalAsync: vi.fn(),
}))

vi.mock('./goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateGoal: () => ({ mutate: mocks.updateGoal, mutateAsync: mocks.updateGoalAsync, isPending: false }),
}))
vi.mock('@/api/queries', () => ({
  useReferenceStatuses: () => () => ({ state: 'idle' }),
  useRunsIndex: () => ({ data: { runs: [] } }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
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
    expect(mocks.updateGoal).toHaveBeenCalledWith(
      expect.objectContaining({
        checklist: expect.objectContaining({
          mine: [expect.objectContaining({ title: 'Check metrics', done: false })],
        }),
      }),
      expect.anything(),
    )

    fireEvent.click(document.querySelector('[data-slot="whats-left-done-anyway"]')!)
    expect(onMarkDone).toHaveBeenCalledWith(['Failed: Fix checkout crash', 'Drop old feature flag'])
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
})
