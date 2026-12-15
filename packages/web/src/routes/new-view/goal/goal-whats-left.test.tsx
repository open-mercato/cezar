import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { applyGoalChange, goalQueryKeys } from '@/api/goals'

import type { GoalRoutineItem } from '@open-mercato/cezar-api-client'
import type { GoalSummary, GoalTask } from './goal-data'
import { caughtUpLine, deriveItemLinks, deriveWhatsLeftItems, GoalWhatsLeftControl, itemStatusText } from './goal-whats-left'

const mocks = vi.hoisted(() => ({
  updateGoal: vi.fn(),
  updateGoalAsync: vi.fn(),
  runs: [] as unknown[],
  prStatus: {} as Record<string, string>,
}))

vi.mock('./goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateGoal: () => ({ mutate: mocks.updateGoal, mutateAsync: mocks.updateGoalAsync, isPending: false }),
}))
vi.mock('@/api/queries', () => ({
  useReferenceStatuses: () => (ref: { projectId: string; number: number }) =>
    mocks.prStatus[`${ref.projectId}#${ref.number}`] ? { state: 'ready', status: mocks.prStatus[`${ref.projectId}#${ref.number}`] } : { state: 'idle' },
  useRunsIndex: () => ({ data: { runs: mocks.runs } }),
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

function renderControl(props: { goal: GoalSummary; tasks: GoalTask[]; phone?: boolean; routineStatus?: 'pending' | 'paused' | 'failed' | 'inactive' | 'active' }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  const onMarkDone = vi.fn<(openChecklistItems?: readonly string[]) => void>()
  const onShowChecklist = vi.fn()
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalWhatsLeftControl
          goal={props.goal}
          view={{ tasks: props.tasks, prStatuses: new Map() }}
          phone={props.phone ?? false}
          markingDone={false}
          {...(props.routineStatus ? { routineStatus: props.routineStatus } : {})}
          onMarkDone={onMarkDone}
          onShowChecklist={onShowChecklist}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onMarkDone, onShowChecklist, unmount }
}

describe('deriveWhatsLeftItems', () => {
  it('does not reintroduce finished routine runs through the generic linked-run fallback', () => {
    const briefs = Array.from({ length: 24 }, (_, i) => task({
      runId: `brief-${i}`,
      title: 'compiling daily tasks brief',
      taskState: 'done',
      status: 'done',
      viaRoutine: true,
    }))
    const live = task({ runId: 'fix-copy', title: 'Update the confirmation copy', taskState: 'failed' })
    const referenced = task({
      runId: 'brief-pr', title: 'compiling daily tasks brief', prNumber: 9, viaRoutine: true, taskState: 'done', status: 'done',
    })
    expect(deriveWhatsLeftItems(baseGoal(), [...briefs, referenced, live]).map((item) => item.id)).toEqual(['task:shop/fix-copy'])
    expect(deriveWhatsLeftItems(baseGoal({
      routineItems: briefs.map((entry, i) => ({
        id: `routine:p1/task:brief-${i}`,
        title: 'Routine run completed',
        task: { projectId: entry.projectId, runId: entry.runId },
        state: 'done' as const,
        doneAt: entry.createdAt,
      })),
    }), briefs).filter((item) => !item.done)).toEqual([])
  })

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

  it('uses the PR outcome in both sections even when the only task is a review', () => {
    const review = task({
      prNumber: 2616,
      prTitle: 'fix(checkout): Keep the cart when a payment times out (#2616)',
      title: 'Review PR #2616 and send the draft',
      workflow: 'review',
    })
    const key = 'shop#2616'
    const links = new Map([[key, '/goal#merge']])
    const title = 'Keep the cart when a payment times out'
    expect(deriveWhatsLeftItems(baseGoal(), [review], links, null, new Map([[key, 'draft']]))[0])
      .toMatchObject({ id: `pr:${key}`, title, sub: 'Draft pull request', done: false, task: { projectId: 'shop', runId: 'r1' } })
    expect(deriveWhatsLeftItems(baseGoal(), [review], links, null, new Map([[key, 'merged']]))[0])
      .toMatchObject({ id: `pr:${key}`, title, sub: 'Merged', done: true, href: '/w/tasks/shop/r1/changes' })
    expect(deriveWhatsLeftItems(baseGoal({ checklist: { ticked: { [`pr:${key}`]: false } } }), [review], links, null, new Map([[key, 'merged']]))[0]?.done).toBe(false)
  })

  it('keeps a finished reviewer’s merge item open when forge status is unresolved', () => {
    const review = task({ prNumber: 2616, title: 'Review PR #2616', workflow: 'review' })
    expect(deriveWhatsLeftItems(baseGoal(), [review])[0])
      .toMatchObject({ title: 'Ship checkout', sub: 'Pull request status unavailable', done: false })
    expect(deriveWhatsLeftItems(baseGoal({ checklist: { ticked: { 'pr:shop#2616': true } } }), [review])[0]?.done).toBe(true)
  })

  it('uses a short task outcome when the forge title is missing or generic', () => {
    const [item] = deriveWhatsLeftItems(baseGoal(), [task({
      prNumber: 42, prTitle: 'Merged PR 42', title: 'Task',
      taskOutcome: 'Retry checkout after a timeout so shoppers can finish their interrupted payment',
    })])
    expect(item?.title).toBe('Retry checkout after a timeout so shoppers can finish their')
  })

  it('omits a bare task reference without borrowing a title from a different repository', () => {
    const [item] = deriveWhatsLeftItems(baseGoal(), [
      task({ prNumber: 42, prUrl: 'https://github.com/acme/shop/pull/42', title: '42: Retain checkout form values' }),
      task({
        runId: 'review', prNumber: 42, prUrl: 'https://github.com/elsewhere/shop/pull/42',
        title: 'Review PR #42', workflow: 'review', prTitle: 'An unrelated change',
      }),
    ])
    expect(item?.title).toBe('Retain checkout form values')
  })
})

describe('deriveWhatsLeftItems: closed pull requests', () => {
  it('drops a PR closed unmerged instead of listing it', () => {
    const review = task({ prNumber: 2616, workflow: 'review', prStatus: 'closed' })
    const items = deriveWhatsLeftItems(baseGoal(), [review], new Map([['shop#2616', '/goal#merge']]))
    expect(items).toEqual([])
  })
})

it('projects completion evidence independently of task activity and keeps historical ticks', () => {
  const doneAt = '2026-11-02T10:00:00.000Z'
  const endedAt = '2026-11-05T10:00:00.000Z'
  const goal = baseGoal({
    checklist: {
      ticked: { 'task:shop/historical': true, 'pr:shop#4': true },
      tickedAt: { 'task:shop/historical': doneAt },
      gaps: [{ id: 'gap', title: 'Fill missing tests', taskRef: { projectId: 'shop', runId: 'gap', linkedAt: doneAt } }],
    },
    routineItems: [
      { id: 'routine-verifiable', title: 'Check the review', task: { projectId: 'shop', runId: 'verify' }, state: 'done', doneAt },
      { id: 'routine-incomplete', title: 'Review again', task: { projectId: 'shop', runId: 'retry' }, state: 'unconfirmed' },
    ],
  })
  expect(deriveWhatsLeftItems(goal, [
    task({ runId: 'historical' }),
    task({ runId: 'gap', landed: true, landedAt: endedAt }),
    task({ runId: 'merged', prNumber: 1, prStatus: 'merged', prEndedAt: endedAt }),
    task({ runId: 'closed', prNumber: 2, prStatus: 'closed', prEndedAt: endedAt }),
    task({ runId: 'legacy-tick', prNumber: 4, prStatus: 'merged', prEndedAt: endedAt }),
  ]).filter((item) => item.done).map((item) => [item.id, item.doneAt])).toEqual(expect.arrayContaining([
    ['task:shop/historical', doneAt],
    ['gap:gap', endedAt],
    ['pr:shop#1', endedAt],
    ['pr:shop#2', endedAt],
    ['pr:shop#4', undefined],
    ['routine-verifiable', doneAt],
  ]))
})

describe('deriveWhatsLeftItems: item-linked children', () => {
  it('counts a child the rail shows only through its item once, as that item', () => {
    const goal = baseGoal({ checklist: { mine: [{ id: 'a', title: 'Fix the header', done: false, task: { projectId: 'shop', runId: 'kid' } }] } })
    const kid = task({ runId: 'kid', prNumber: 31, taskState: 'in_progress', viaItem: true, items: [{ id: 'a', title: 'Fix the header' }] })
    expect(deriveWhatsLeftItems(goal, [kid]).map((item) => item.id)).toEqual(['a'])
  })

  it('attaches the PR and merge gate to the linked open item instead of adding a duplicate pr: item', () => {
    const goal = baseGoal({
      checklist: {
        mine: [{ id: 'item-a', title: 'Fix shipping estimates', done: false, task: { projectId: 'shop', runId: 'r-linked' } }],
      },
    })
    const linked = task({
      runId: 'r-linked',
      title: 'Fix shipping estimates',
      prNumber: 301,
      prUrl: 'https://github.com/acme/shop/pull/301',
      prStatus: 'ready',
      taskState: 'done',
    })
    const standalone = task({
      runId: 'r-standalone',
      title: 'Add tax rounding tests',
      prNumber: 302,
      prUrl: 'https://github.com/acme/shop/pull/302',
      prStatus: 'open',
      taskState: 'in_progress',
    })
    const mergeLinks = new Map([['shop#301', '/ws/ws/goals/g1#decision-merge-301']])
    const items = deriveWhatsLeftItems(goal, [linked, standalone], mergeLinks, { workspaceId: 'ws', goalId: 'g1' })
    expect(items.map((item) => item.id)).toEqual(['pr:shop#302', 'item-a'])
    expect(items.find((item) => item.id === 'item-a')).toMatchObject({
      finalRole: 'merge',
      pr: { projectId: 'shop', number: 301, url: 'https://github.com/acme/shop/pull/301' },
      href: '/ws/ws/goals/g1#decision-merge-301',
      decisionHref: '/ws/ws/goals/g1#decision-merge-301',
      sub: 'Ready to merge · in the chat',
    })
    expect(items.find((item) => item.id === 'pr:shop#302')).toMatchObject({
      finalRole: 'merge',
      pr: { projectId: 'shop', number: 302 },
    })
  })

  it('keeps the standalone pr: row when only a review run is linked to the PR, before and after merge', () => {
    const goal = baseGoal({
      checklist: {
        mine: [{ id: 'item-rev', title: 'Check invoice export', done: false, task: { projectId: 'shop', runId: 'r-rev' } }],
      },
    })
    const openReview = task({
      runId: 'r-rev',
      title: 'Review PR #310',
      workflow: 'review-pr',
      prNumber: 310,
      prUrl: 'https://github.com/acme/shop/pull/310',
      prStatus: 'open',
      taskState: 'in_progress',
    })
    expect(deriveWhatsLeftItems(goal, [openReview]).map(({ id, done }) => [id, done])).toEqual([
      ['pr:shop#310', false],
      ['item-rev', false],
    ])
    const mergedReview = { ...openReview, prStatus: 'merged' as const, prEndedAt: '2026-12-02T10:00:00.000Z', taskState: 'done' as const }
    expect(deriveWhatsLeftItems(goal, [mergedReview]).map(({ id, done }) => [id, done])).toEqual([
      ['pr:shop#310', true],
      ['item-rev', false],
    ])
  })

  it('does not produce an open goal-titled pr: row when a review run lacks prStatus for a PR that already merged', () => {
    const goal = baseGoal({
      title: 'Ship quarterly reports',
      checklist: {
        mine: [{ id: 'item-landed', title: 'Generate CSV export', done: true, doneBy: 'landed', task: { projectId: 'shop', runId: 'r-impl' } }],
      },
      itemWork: {
        'item-landed': { state: 'done', prs: [{ projectId: 'shop', number: 311, url: 'https://github.com/acme/shop/pull/311' }] },
      },
    })
    const reviewWithoutStatus = task({
      runId: 'r-rev',
      title: 'Review PR #311',
      workflow: 'review-pr',
      prNumber: 311,
      taskState: 'done',
    })
    const open = deriveWhatsLeftItems(goal, [reviewWithoutStatus]).filter((item) => !item.done)
    expect(open).toEqual([])
  })

  it('keeps the parent PR row and ticks it on merge when an open item links a dispatched child', () => {
    const goal = baseGoal({
      checklist: {
        mine: [{ id: 'item-child', title: 'Fix billing edge case', done: false, task: { projectId: 'shop', runId: 'r-child' } }],
      },
      itemWork: {
        'item-child': { state: 'working', prs: [{ projectId: 'shop', number: 320, url: 'https://github.com/acme/shop/pull/320' }] },
      },
    })
    const leadOpen = task({
      runId: 'r-lead',
      title: 'Ship billing updates',
      prNumber: 320,
      prUrl: 'https://github.com/acme/shop/pull/320',
      prStatus: 'open',
      taskState: 'in_progress',
    })
    const childTask = task({
      runId: 'r-child',
      title: 'Fix billing edge case',
      viaItem: true,
      leadRunId: 'r-lead',
      taskState: 'in_progress',
    })
    expect(deriveWhatsLeftItems(goal, [leadOpen, childTask]).map(({ id, done }) => [id, done])).toEqual([
      ['pr:shop#320', false],
      ['item-child', false],
    ])
    const leadMerged = { ...leadOpen, prStatus: 'merged' as const, prEndedAt: '2026-12-02T10:00:00.000Z', taskState: 'done' as const }
    expect(deriveWhatsLeftItems(goal, [leadMerged, childTask]).map(({ id, done }) => [id, done])).toEqual([
      ['pr:shop#320', true],
      ['item-child', false],
    ])
  })

  it('keeps an explicitly open PR row visible next to an item landed through fixedIn, and ticks it only on merge', () => {
    const goal = baseGoal({
      checklist: {
        mine: [{
          id: 'item-fixed',
          title: 'Fix rounding',
          done: true,
          doneBy: 'landed',
          fixedIn: { sha: 'abc1234', at: '2026-12-01T10:00:00.000Z' },
          task: { projectId: 'shop', runId: 'r-65' },
        }],
      },
      itemWork: {
        'item-fixed': { state: 'done', prs: [{ projectId: 'shop', number: 325, url: 'https://github.com/acme/shop/pull/325' }] },
      },
    })
    const openPr = task({
      runId: 'r-65',
      title: 'Ship invoice fixes',
      prNumber: 325,
      prUrl: 'https://github.com/acme/shop/pull/325',
      prStatus: 'open',
      taskState: 'done',
    })
    expect(deriveWhatsLeftItems(goal, [openPr]).map(({ id, done }) => [id, done])).toEqual([
      ['pr:shop#325', false],
      ['item-fixed', true],
    ])
    const mergedPr = { ...openPr, prStatus: 'merged' as const, prEndedAt: '2026-12-02T10:00:00.000Z' }
    expect(deriveWhatsLeftItems(goal, [mergedPr]).map(({ id, done }) => [id, done])).toEqual([
      ['pr:shop#325', true],
      ['item-fixed', true],
    ])
  })

  it('drops a pr: row that only mirrors a PR an open item carries, and keeps it when it waits on the user (item-4a914d)', () => {
    const pr = { projectId: 'shop', number: 307, url: 'https://github.com/acme/shop/pull/307' }
    const mirror = (over: Partial<GoalRoutineItem> = {}): GoalRoutineItem => ({
      id: 'pr:shop#307', title: 'Synthetic PR title', state: 'open', routineId: 'auto-1',
      task: { projectId: 'shop', runId: 'r-routine' }, subject: { kind: 'pr', number: 307, url: pr.url }, ...over,
    } as GoalRoutineItem)
    const goal = (routine: GoalRoutineItem) => baseGoal({
      checklist: { mine: [{ id: 'item-c', title: 'Tighten retry copy', done: false }] },
      itemWork: { 'item-c': { state: 'fixed', prs: [pr] } },
      routineItems: [routine],
    })
    expect(deriveWhatsLeftItems(goal(mirror()), []).map((item) => item.id)).toEqual(['item-c'])
    expect(deriveWhatsLeftItems(goal(mirror({ state: 'awaiting-you' })), []).map((item) => item.id)).toEqual(['item-c', 'pr:shop#307'])
    expect(deriveWhatsLeftItems(goal(mirror({ state: 'failed' })), []).map((item) => item.id)).toEqual(['item-c', 'pr:shop#307'])
    expect(deriveWhatsLeftItems(goal(mirror({ decision: { kind: 'task-reply' } })), []).map((item) => item.id)).toEqual(['item-c', 'pr:shop#307'])
    const standalone = baseGoal({ routineItems: [mirror()] })
    expect(deriveWhatsLeftItems(standalone, []).map((item) => item.id)).toEqual(['pr:shop#307'])
  })

  it('does not add a duplicate pr: item when an open item already shows that PR chip via itemWork', () => {
    const goal = baseGoal({
      checklist: {
        mine: [{ id: 'item-b', title: 'Improve retry backoff', done: false, task: { projectId: 'shop', runId: 'r-child' } }],
      },
      itemWork: {
        'item-b': { state: 'working', prs: [{ projectId: 'shop', number: 305, url: 'https://github.com/acme/shop/pull/305' }] },
      },
    })
    const reviewer = task({
      runId: 'r-review',
      title: 'Review PR #305',
      workflow: 'review',
      prNumber: 305,
      prUrl: 'https://github.com/acme/shop/pull/305',
      prStatus: 'open',
    })
    const items = deriveWhatsLeftItems(goal, [reviewer])
    expect(items.map((item) => item.id)).toEqual(['item-b'])
    expect(items[0]?.pr).toMatchObject({ projectId: 'shop', number: 305 })
  })
})

describe('GoalWhatsLeftControl', () => {
  it('shows the checklist on recurring goals, with Mark done left to the ⋯ menu (item-e188be)', () => {
    renderControl({ goal: baseGoal({ kind: 'ongoing' }), tasks: [task({ taskState: 'in_progress' })] })
    expect(document.querySelector('[data-slot="goal-mark-done"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')?.textContent).toContain('1 left')
  })

  it('says when a routine goal with an empty checklist runs next, without "All caught up" or a primary Mark done (item-e188be)', () => {
    renderControl({ goal: baseGoal({ kind: 'ongoing', routineCount: 1, nextRoutineRunAt: '2030-01-01T09:00:00.000Z' }), tasks: [task({ taskState: 'done' })] })
    expect(document.querySelector('[data-slot="goal-mark-done"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')?.textContent).toMatch(/^Next run .*at /)
  })

  it('keeps "All caught up" on a recurring goal no routine serves: no runs will fill its checklist', () => {
    renderControl({ goal: baseGoal({ kind: 'ongoing' }), tasks: [] })
    expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')?.textContent).toBe('All caught up')
  })

  it('formats "All caught up · next run …" for routine headers', () => {
    const now = new Date(2026, 11, 10, 15, 0)
    expect(caughtUpLine(undefined, now)).toBe('All caught up')
    const time = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const tonight = new Date(2026, 11, 10, 18, 30)
    expect(caughtUpLine(tonight.toISOString(), now)).toBe(`All caught up · next run at ${time(tonight)}`)
    const tomorrow = new Date(2026, 11, 11, 9, 0)
    expect(caughtUpLine(tomorrow.toISOString(), now)).toBe(`All caught up · next run tomorrow at ${time(tomorrow)}`)
  })

  it.each([
    ['pending', 'Routine waiting for approval'],
    ['paused', 'Routine paused'],
    ['failed', 'Last run failed'],
    ['inactive', 'Workspace inactive'],
  ] as const)('a %s routine names its state instead of "All caught up"', (routineStatus, text) => {
    renderControl({ goal: baseGoal({ kind: 'ongoing', routineCount: 1, nextRoutineRunAt: '2030-01-01T09:00:00.000Z' }), tasks: [], routineStatus })
    expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')?.textContent).toBe(text)
  })

  it('offers no Mark goal as done on Quick tasks, by pinned id or by title (item-3ce5f2)', () => {
    for (const goal of [baseGoal({ id: 'quick-tasks', title: 'Quick tasks', kind: 'ongoing' }), baseGoal({ id: 'quick-tasks-2', title: 'Quick tasks', kind: 'ongoing' })]) {
      const { unmount } = renderControl({ goal, tasks: [task({ taskState: 'done' })] })
      expect(document.querySelector('[data-slot="goal-mark-done"]')).toBeNull()
      expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')).toBeTruthy()
      unmount()
    }
  })

  it('says "Nothing left" and marks the goal done cleanly', () => {
    const { onMarkDone } = renderControl({ goal: baseGoal(), tasks: [task({ taskState: 'done' })] })
    expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')!.textContent).toContain('Nothing left')
    fireEvent.click(document.querySelector('[data-slot="goal-mark-done"]')!)
    expect(onMarkDone).toHaveBeenCalledWith(undefined)
  })

  it('counts open items, marks done with their titles, and the count is a shortcut to the sidebar checklist', () => {
    const goal = baseGoal({ checklist: { gaps: [{ id: 'flag', title: 'Drop old feature flag' }] } })
    const { onMarkDone, onShowChecklist } = renderControl({ goal, tasks: [task({ taskState: 'failed', title: 'Fix checkout crash' })] })
    const trigger = document.querySelector('[data-slot="goal-whats-left-trigger"]') as HTMLButtonElement
    expect(trigger.textContent).toBe('2 left')
    expect(trigger.getAttribute('aria-controls')).toBe('goal-checklist')
    fireEvent.click(trigger)
    expect(onShowChecklist).toHaveBeenCalledTimes(1)
    // No popover any more: the checklist lives in the sidebar.
    expect(document.querySelector('[data-slot="goal-whats-left-popover"]')).toBeNull()
    fireEvent.click(document.querySelector('[data-slot="goal-mark-done"]')!)
    expect(onMarkDone).toHaveBeenCalledWith(['Fix checkout crash', 'Drop old feature flag'])
  })

  it('keeps a PR only one item lands in on that row', () => {
    const links = deriveItemLinks(
      [
        { id: 'a', work: { state: 'working', prs: [{ projectId: 'p', number: 1 }] } },
        { id: 'b', work: { state: 'working', prs: [{ projectId: 'p', number: 2 }, { projectId: 'p', number: 3 }] } },
      ],
      (pr) => (pr.number === 2 ? 'closed' : undefined),
    )
    expect(links.headerPrs).toEqual([])
    expect(links.rowPr.get('a')?.number).toBe(1)
    expect(links.rowPr.get('b')?.number).toBe(3)
    expect(itemStatusText({ state: 'finished' }, { done: false })).toBe('Finished · not merged yet')
    expect(itemStatusText({ state: 'done' }, { done: true, doneBy: 'goal-pr' })).toBe('Done · in goal PR')
    expect(itemStatusText({ state: 'done' }, { done: true, doneBy: 'landed' })).toBe('Done · its work landed')
  })

  it('renders a compact check icon button with count badge on phone that opens the checklist', () => {
    const { onShowChecklist } = renderControl({
      goal: baseGoal({ checklist: { gaps: [{ id: 'flag', title: 'Drop flag' }] } }),
      tasks: [],
      phone: true,
    })
    const trigger = document.querySelector('[data-slot="goal-whats-left-trigger"]') as HTMLButtonElement
    expect(trigger.getAttribute('aria-label')).toContain('1 left')
    expect(trigger.textContent).toContain('1')
    expect(screen.queryByText('Mark goal as done')).toBeNull()
    fireEvent.click(trigger)
    expect(onShowChecklist).toHaveBeenCalledTimes(1)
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
          goal={data.goal}
          view={{ tasks: data.tasks, prStatuses: new Map() }}
          phone={false}
          markingDone={false}
          onMarkDone={vi.fn()}
          onShowChecklist={vi.fn()}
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
