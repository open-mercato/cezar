import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { actionMessage, assistantMessage, managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import { ApiError } from '@/api/client'
import { goalQueryKeys } from '@/api/goals'
import { resetManagerStreams } from '@/api/manager-streams'
import { managerKeys, useManagers, WORKING_RESYNC_MS } from '@/api/managers'
import { scrollWithin } from '@/lib/scroll-within'
import { getApiScope, type ManagerSummary } from '@open-mercato/cezar-api-client'

import type { GoalSummary, GoalTask } from './goal-data'
import type { Decision } from './goal-reply'

const mocks = vi.hoisted(() => ({
  phone: true,
  doneChecklist: false,
  updateGoal: vi.fn(),
  mergeGoal: vi.fn(),
  moveTask: vi.fn(),
  moveToWorkspace: vi.fn(),
  decisions: [] as unknown[],
  messages: [] as unknown[],
  tasks: null as GoalTask[] | null,
  send: vi.fn(async (): Promise<unknown> => ({})),
  detailError: null as ApiError | null,
  detailPending: false,
  listGoals: undefined as GoalSummary[] | undefined,
  refetch: vi.fn(),
  skipped: [] as unknown[],
  messagesPending: false,
  /** Read the chat through the real query instead of `messages`. */
  liveMessages: false,
  refetchMessages: vi.fn(async () => ({})),
  routine: false,
  goalRoutine: false,
  goalProjects: [] as Array<{ id: string; name: string }>,
  goalRoutineWhen: 'Every hour',
  markDone: vi.fn(),
}))

const goal = { id: 'g1', title: 'Ship it', status: 'active', kind: 'one-off', routineRefs: [], effectiveMergeProposals: 'card' } as unknown as GoalSummary
const otherGoal = { id: 'g2', title: 'Checkout polish', status: 'active', kind: 'once', routineRefs: [], effectiveMergeProposals: 'card' } as unknown as GoalSummary
const tasks: GoalTask[] = [{
  projectId: 'alpha', runId: 'r1', linkedAt: 't', title: 'Fix the thing', status: 'done', taskState: 'done', workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z', createdAt: '2026-11-01T10:00:00.000Z',
}]

vi.mock('@/lib/scroll-within', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/scroll-within')>()
  return { ...actual, scrollWithin: vi.fn(actual.scrollWithin) }
})
vi.mock('../new-view-shell', () => ({
  useNewViewPhone: () => mocks.phone,
  NewViewPage: ({ title, subtitle, leading, actions, children, hideHeader }: { title?: ReactNode; subtitle?: ReactNode; leading?: ReactNode; actions?: ReactNode; children?: ReactNode; hideHeader?: boolean }) => <div>{hideHeader ? null : <><span data-slot="page-leading">{leading}</span><h1>{title}</h1>{subtitle}{actions}</>}{children}</div>,
}))
vi.mock('./goal-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./goal-data')>()
  return {
  ...actual,
  useGoalList: () => ({ goals: mocks.listGoals ?? [goal, otherGoal], available: true, loading: false, error: null }),
  useGoalDetail: () => mocks.detailPending ? { isPending: true, isError: false, error: null, isFetching: true, refetch: mocks.refetch, data: undefined } : ({
    isPending: false,
    isError: Boolean(mocks.detailError),
    error: mocks.detailError,
    isFetching: false,
    refetch: mocks.refetch,
    data: mocks.detailError ? undefined : {
      goal: mocks.routine ? {
        ...goal, kind: 'ongoing', routineCount: 1, nextRoutineRunAt: '2030-01-01T09:00:00.000Z',
      } : mocks.doneChecklist ? {
        ...goal,
        checklist: { mine: [{ id: 'todo-1', title: 'Verify the fix', done: true, task: { projectId: 'alpha', runId: 'r1' } }] },
      } : goal,
      tasks: mocks.tasks ?? tasks,
    },
  }),
  useGoalMessages: (...args: Parameters<typeof actual.useGoalMessages>) => mocks.liveMessages ? actual.useGoalMessages(...args) : ({
    data: mocks.messagesPending ? undefined : mocks.messages,
    isPending: mocks.messagesPending, isFetching: mocks.messagesPending, isFetchedAfterMount: !mocks.messagesPending,
    refetch: mocks.refetchMessages,
  }),
  useSendGoalMessage: () => ({ mutateAsync: mocks.send }),
  useGoalDecide: () => vi.fn(),
  useMarkGoalDone: () => ({ mutate: mocks.markDone, isPending: false }),
  useUpdateGoal: () => ({ mutate: mocks.updateGoal, isPending: false }),
  useMergeGoal: () => ({ mutate: mocks.mergeGoal, isPending: false }),
  useMoveGoalTask: () => ({ mutate: mocks.moveTask, isPending: false }),
  useMoveGoalToWorkspace: () => ({ mutate: mocks.moveToWorkspace, isPending: false }),
  undoMoveGoal: vi.fn(),
  }
})
vi.mock('./goal-reply', () => ({
  // The real box is the task composer; a bare textarea is enough to hold a draft and its hint.
  GoalReplyBox: ({ composer, held, onSend }: { composer: ChatComposerBinding; held?: ReactNode; onSend: (text: string, attachments: never[]) => Promise<unknown> }) => (
    <div data-slot="goal-reply-box">
      <textarea aria-label="Reply" value={composer.value} onChange={(event) => composer.onValueChange(event.target.value)} />
      <span data-slot="mock-attachments">{composer.images.length}</span>
      <button type="button" onClick={() => composer.onImagesChange([{ name: 'shot.png', mediaType: 'image/png', data: 'x' } as never])}>Attach</button>
      <button type="button" onClick={() => composer.onImagesChange([])}>Detach</button>
      {/* The composer's optimistic clear, then the send; a failure puts the words back. */}
      <button type="button" onClick={() => {
        const text = composer.value
        composer.onValueChange('')
        void onSend(text, []).catch(() => composer.onValueChange(text))
      }}>Send</button>
      {held}
    </div>
  ),
  isMergeDecision: () => false, useGoalDecisions: () => ({ decisions: mocks.decisions, merges: [] }) }))
vi.mock('./goal-task-view', () => ({
  GoalTaskView: ({ backTo, backText = 'Back to the goal’s chat', onBack, otherGoals, onMoveToGoal, workspace }: ComponentProps<typeof import('./goal-task-view').GoalTaskView>) => (
    <div data-workspace-avatar={workspace?.avatar}>
      {onBack ? <button type="button" onClick={onBack}>{backText}</button> : <Link to={backTo}>{backText}</Link>}
      <p>The task view</p>
      {otherGoals?.length ? (
        <div data-slot="goal-task-move">
          {otherGoals.map((g) => <button key={g.id} type="button" onClick={() => onMoveToGoal?.(g.id)}>Move to {g.title}</button>)}
        </div>
      ) : null}
    </div>
  ),
}))
// The real GoalTaskView's project-list wait (below): a list held by the test, and a workspace stub
// that says which API scope it was mounted under.
const projectList = vi.hoisted(() => ({ held: false, data: undefined as undefined | { projects: unknown[]; bootProject: string } }))
vi.mock('@/api/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/queries')>()
  return {
    ...actual,
    useProjects: (...args: Parameters<typeof actual.useProjects>) => {
      const real = actual.useProjects(...args)
      return projectList.held ? { ...real, data: projectList.data, isError: false } : real
    },
  }
})
vi.mock('@/routes/task-workspace/task-workspace', async () => {
  const { useProjectScope } = await import('@/api/project-scope-context')
  return { TaskWorkspaceRoute: () => <div data-testid="scoped-task" data-scope={useProjectScope().projectId ?? 'unscoped'} /> }
})
vi.mock('@/routes/manager/manager-avatar', () => ({
  ManagerAvatar: ({ avatar }: { avatar: number }) => <span data-slot="manager-avatar" data-avatar={avatar} />,
}))
// Skip's server call (item-cfec0d): recorded, and laid into the skips cache the way the real one does.
vi.mock('@/api/attention-skips', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/api/attention-skips')>()
  return {
    ...real,
    skipCard: vi.fn(async (client: QueryClient, managerId: string, card: { key: string; head?: string }) => {
      mocks.skipped.push(card)
      client.setQueryData(real.attentionSkipKeys.all, (skips: unknown[] = []) => [...skips, { key: card.key, at: '2026-12-10T12:00:00.000Z', managerId, ...(card.head ? { head: card.head } : {}) }])
    }),
    reopenSkippedCard: vi.fn(async (client: QueryClient, key: string) => {
      client.setQueryData(real.attentionSkipKeys.all, (skips: Array<{ key: string }> = []) => skips.filter((skip) => skip.key !== key))
    }),
  }
})
// A routine filed under g1 when mocks.goalRoutine is set; nothing otherwise.
vi.mock('../routines-source', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaceRoutines: () => ({ loading: false, automationsOff: false, projects: mocks.goalProjects, routines: mocks.goalRoutine ? [{
    id: 'job:j1', title: 'Nightly sweep', source: { kind: 'job', managerId: 'ws', job: { id: 'j1', name: 'Nightly sweep', prompt: 'p', everyMinutes: 60, enabled: true } },
    goalId: 'g1', on: true, pausedWithGoal: false, pending: false, when: mocks.goalRoutineWhen, what: { kind: 'ask', prompt: 'p' }, report: 'every',
    whenValue: { k: 'every', minutes: 60 }, raw: 'every 60m', triggerKind: 'schedule', runs7d: 0, runs: [], canRunNow: true,
  }] : [] }),
  useRoutineActions: () => ({ busy: false, setOn: vi.fn(), runNow: vi.fn(), remove: vi.fn(), edit: vi.fn() }),
}))
vi.mock('@/routes/manager/manager-activity', () => ({ useManagerActivityActions: () => ({ reactivate: vi.fn(), dialog: null }) }))

import { HOLD_RELEASE_MS, type ChatComposerBinding } from '@/components/composer/held-draft'
import { forgetWorkspaceDrafts } from '@/lib/chat-drafts'
import { GoalPage, MergeWaitsNote, mergeRunning, replyPager, useAnswered } from './goal-page'

afterEach(() => {
  mocks.phone = true
  mocks.doneChecklist = false
  mocks.decisions = []
  mocks.messages = []
  mocks.detailError = null
  mocks.detailPending = false
  mocks.listGoals = undefined
  mocks.skipped = []
  mocks.messagesPending = false
  mocks.goalRoutine = false
  mocks.goalProjects = []
  mocks.goalRoutineWhen = 'Every hour'
  mocks.refetchMessages.mockClear()
  mocks.refetch.mockReset()
  forgetWorkspaceDrafts('ws')
  localStorage.clear()
  cleanup()
})

const decisions = (...ids: number[]): Decision[] => ids.map((id) => actionMessage(id))

describe('replyPager (#2763)', () => {
  const card = (id: string, status = 'pending') => ({ id, kind: 'action', status, action: { type: 'merge-pr', projectId: 'p', number: 1 } }) as never
  const shown = [card('running', 'running'), card('a'), card('b')]

  it('a running merge is not counted, says how many still wait, and can move on to them', () => {
    expect(replyPager(shown, 0, 0)).toEqual({ position: 1, total: 2, waiting: 2, movable: true })
  })

  it('a waiting card counts only the waiting ones, and can move back to the running merge', () => {
    expect(replyPager(shown, 2, 1)).toEqual({ position: 3, total: 3, waiting: undefined, movable: true })
  })

  it('only a merge being run is left out of the count, never another running action', () => {
    const running = (type: string) => ({ id: type, kind: 'action', status: 'running', action: { type, projectId: 'p', number: 1 } }) as never
    expect(mergeRunning(running('merge-pr'))).toBe(true)
    expect(mergeRunning(running('enable-automation'))).toBe(false)
    expect(replyPager([running('enable-automation'), card('a')], 0, 0)).toEqual({ position: 1, total: 2, waiting: undefined, movable: true })
  })

  it('a running merge alone has nothing to move to', () => {
    expect(replyPager([card('running', 'running')], 0, 0)).toEqual({ position: 1, total: 0, waiting: 0, movable: false })
  })
})

describe('useAnswered', () => {
  it('counts decisions settled while the page is open, so "2 of 2" survives the first answer', () => {
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1'), { initialProps: { list: decisions(1, 2, 3) } })
    expect(result.current).toBe(0)
    rerender({ list: decisions(2, 3) })
    expect(result.current).toBe(1)
    rerender({ list: decisions(3, 4) })
    expect(result.current).toBe(2)
  })

  it('starts over when the queue empties', () => {
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1'), { initialProps: { list: decisions(1, 2) } })
    rerender({ list: decisions(2) })
    expect(result.current).toBe(1)
    rerender({ list: [] })
    expect(result.current).toBe(0)
    rerender({ list: decisions(5) })
    expect(result.current).toBe(0)
  })

  it('does not count a merge question withdrawn by switching merge proposals off', () => {
    const withdrawn = new Set([decisions(2)[0]!.id])
    const { result, rerender } = renderHook(({ list }) => useAnswered(list, 'g1', withdrawn), { initialProps: { list: decisions(1, 2, 3) } })
    rerender({ list: decisions(1, 3) })
    expect(result.current).toBe(0)
  })
})

describe('GoalPage layout (item-937413)', () => {
  it.each([false, true])('fills the column: no cap on the card area, a chat strip that never collapses (phone: %s)', (phone) => {
    mocks.phone = phone
    const manager = managerFixture({ id: 'ws' })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const composer = document.querySelector('[data-slot="goal-composer"]') as HTMLElement
    // The 65% cap stopped a publish card (and the page around it) short of a tall window.
    expect(composer.className).not.toMatch(/max-h-/)
    expect(composer.className).toContain('min-h-0')
    expect((document.querySelector('[data-slot="goal-chat-column"]') as HTMLElement).className).toContain('min-h-28')
    const layout = document.querySelector('[data-slot="goal-page"]') as HTMLElement
    // Its own stacking context: the rail's z-10 chips can never paint over the header.
    expect(layout.className).toContain('isolate')
    // Clipped, never a hidden scroll box that scrollIntoView could move (item-fd376e).
    expect(layout.className).toContain('overflow-clip')
    expect(layout.className).not.toContain('overflow-hidden')
  })
})

describe('GoalPage while its detail still loads', () => {
  afterEach(() => { mocks.tasks = null })
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
        <Routes>
          <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const page = () => render(tree())

  it('draws the header and chat from the workspace list, with the checklist as a skeleton', () => {
    mocks.phone = false
    mocks.detailPending = true
    page()
    expect(screen.getByRole('heading', { name: 'Ship it' })).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-composer"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-checklist-loading"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-checklist"]')).toBeNull()
    expect(screen.queryByRole('status', { name: 'Loading goal…' })).toBeNull()
  })

  it('offers no starter prompts and shows placeholders until it knows which tasks run, then offers them', () => {
    mocks.phone = false
    mocks.detailPending = true
    mocks.tasks = []
    const view = page()
    expect(document.querySelector('[data-slot="goal-waiting-empty"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-starter-chip"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-tasks-loading"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-tasks-count-loading"]')).toBeTruthy()
    // The detail lands with nothing running: the same page now offers the starters.
    mocks.detailPending = false
    view.rerender(tree())
    expect(document.querySelector('[data-slot="goal-tasks-loading"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-waiting-empty"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-slot="goal-starter-chip"]').length).toBeGreaterThan(0)
  })

  it('does not save the panel choice as if the goal had no tasks', () => {
    mocks.phone = false
    mocks.detailPending = true
    page()
    const toggle = document.querySelector('[data-slot="goal-panel-toggle"]') as HTMLElement
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(sessionStorage.getItem('cez-goal-panel:ws:g1')).toBeNull()
  })

  it('holds the goal-completion answer until it knows which items are still open', () => {
    mocks.phone = false
    mocks.detailPending = true
    mocks.decisions = [actionMessage(9, { action: { type: 'complete-goal', goalTitle: 'Ship it', evidence: 'All shipped.' } })]
    page()
    expect((screen.getByRole('button', { name: 'Mark done' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Keep open' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('says the completion buttons wait on the goal, and drops the hint once it loads', () => {
    mocks.phone = false
    mocks.detailPending = true
    mocks.decisions = [actionMessage(9, { action: { type: 'complete-goal', goalTitle: 'Ship it', evidence: 'All shipped.' } })]
    // The list's copy still lists an open item the detail may settle: no warning from it.
    mocks.listGoals = [{ ...goal, checklist: { mine: [{ id: 'todo-open', title: 'Write the synthetic note', done: false }] } } as unknown as GoalSummary]
    const view = page()
    const buttons = document.querySelector('[data-slot="goal-completion-buttons"]') as HTMLElement
    expect(buttons.getAttribute('aria-busy')).toBe('true')
    expect(within(buttons).getByText('Loading…')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-completion-warning"]')).toBeNull()
    expect(within(buttons).getAllByRole('button').map((button) => button.textContent)).toEqual(['Mark done', 'Keep open'])
    mocks.detailPending = false
    view.rerender(tree())
    const loaded = document.querySelector('[data-slot="goal-completion-buttons"]') as HTMLElement
    expect(loaded.hasAttribute('aria-busy')).toBe(false)
    expect(document.querySelector('[data-slot="goal-completion-loading"]')).toBeNull()
    expect((screen.getByRole('button', { name: /Mark done/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('sketches the whole page, never a lone spinner, before the list knows the goal', () => {
    mocks.phone = false
    mocks.detailPending = true
    mocks.listGoals = []
    page()
    expect(document.querySelector('[data-slot="goal-page-skeleton"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-checklist-loading"]')).toBeTruthy()
  })
})

describe('GoalPage overflow (item-e84064)', () => {
  const renderGoal = () => {
    const manager = managerFixture({ id: 'ws' })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it.each([false, true])('lets the chat column, transcript and composer shrink below their content (phone: %s)', (phone) => {
    mocks.phone = phone
    renderGoal()
    const layout = document.querySelector('[data-slot="goal-page"]') as HTMLElement
    const column = document.querySelector('[data-slot="goal-chat-column"]') as HTMLElement
    const transcript = document.querySelector('[data-slot="goal-transcript"]') as HTMLElement
    const composer = document.querySelector('[data-slot="goal-composer"]') as HTMLElement
    // jsdom has no layout: min-w-0 is the shrink-below-content guarantee a 390px phone needs.
    expect(layout.className).toContain('min-w-0')
    expect(column.className).toContain('min-w-0')
    expect(transcript.className).toContain('min-w-0')
    expect(transcript.className).toContain('overflow-x-hidden')
    expect(transcript.querySelector(':scope > div')?.className).toContain('min-w-0')
    expect(composer.className).toContain('min-w-0')
    expect(composer.className).toContain('w-full')
    // Desktop keeps the 860px readable measure; the phone uses the same class and shrinks.
    expect(composer.className).toContain('max-w-[860px]')
  })
})

describe('a caught-up routine goal (item-e188be)', () => {
  afterEach(() => { mocks.routine = false })
  it.each([false, true])('shows the next run instead of a primary Mark done, which sits in the ⋯ menu (phone: %s)', async (phone) => {
    mocks.phone = phone
    mocks.routine = true
    mocks.markDone.mockClear()
    const manager = managerFixture({ id: 'ws' })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={[{ pathname: '/ws/ws/goals/g1', state: phone ? { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } : null }]}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="goal-mark-done"]')).toBeNull()
    expect(document.querySelector('[data-slot="whats-left-mark-done"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Mark goal as done/ })).toBeNull()
    if (!phone) expect(document.querySelector('[data-slot="goal-whats-left-trigger"]')?.textContent).toMatch(/^Next run /)
    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark goal as done' }))
    expect(mocks.markDone).toHaveBeenCalledWith(undefined, expect.anything())
  })
})

describe('GoalPage on a phone', () => {
  it('gives a list-opened task its own pane and restores the list on Back', () => {
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={[{ pathname: '/ws/ws/goals/g1', state: { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } }]}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // The bar's Checklist tab opens the sheet through route state (item-0f5839).
    expect(screen.getByRole('dialog', { name: 'Checklist' })).toBeTruthy()
    // The header names the goal's workspace by its manager's avatar, and so does the task's (item-61b560).
    expect(document.querySelector('[data-slot="page-leading"] [data-slot="manager-avatar"]')?.getAttribute('data-avatar')).toBe(String(manager.avatar))
    // The sheet lists no tasks of its own (item-70e2dc): its pinned See all tasks opens the full list.
    expect(screen.queryByRole('link', { name: 'Fix the thing' })).toBeNull()
    fireEvent.click(document.querySelector('[data-slot="goal-panel-all"]')!)
    fireEvent.click(screen.getByRole('link', { name: 'Fix the thing' }))
    expect(screen.getByText('The task view')).toBeTruthy()
    expect(screen.getByText('The task view').parentElement?.getAttribute('data-workspace-avatar')).toBe(String(manager.avatar))
    expect(screen.queryByRole('dialog', { name: 'Checklist' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Ship it' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Move to Checkout polish' }))
    expect(mocks.moveTask).toHaveBeenCalledWith({ targetGoalId: 'g2', projectId: 'alpha', runId: 'r1' }, expect.anything())
    fireEvent.click(screen.getByRole('button', { name: 'Back to all tasks' }))
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
    expect(screen.queryByText('The task view')).toBeNull()
  })

  it.each([false, true])('retries the same goal in place and leaves 404 distinct (phone: %s)', (phone) => {
    mocks.phone = phone
    mocks.detailError = new ApiError(503, 'Temporarily unavailable')
    function Location() {
      const { pathname, hash } = useLocation()
      return <output>{pathname}{hash}</output>
    }
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    const view = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1#decision-second']}>
          <GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
          <Location />
        </MemoryRouter>
      </QueryClientProvider>
    )
    const { rerender } = render(view())
    expect(screen.getByRole('heading', { name: 'This goal could not load' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mocks.refetch).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toBe('/ws/ws/goals/g1#decision-second')

    mocks.detailError = new ApiError(404, 'Not found')
    rerender(view())
    expect(screen.getByRole('heading', { name: 'This goal is gone' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('offers Add routine from the goal menu without adding an empty Routines section', async () => {
    mocks.goalProjects = [{ id: 'sample', name: 'Sample project' }]
    function Location() {
      const { pathname, search } = useLocation()
      return <output>{pathname}{search}</output>
    }
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter initialEntries={[{ pathname: '/ws/ws/goals/g1', state: { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } }]}>
        <Routes>
          <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          <Route path="/ws/:workspaceId/routines" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>)
    expect(document.querySelector('[data-slot="goal-panel-routines"]')).toBeNull()
    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add routine' }))
    expect(screen.getByRole('status').textContent).toBe('/ws/ws/routines?routine=new&goal=g1')
  })

  it('offers Rename and Merge into… from the goal more menu', async () => {
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={[{ pathname: '/ws/ws/goals/g1', state: { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } }]}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // The bar's Checklist tab opens the sheet through route state (item-0f5839).
    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!)
    const renameBtn = await screen.findByRole('menuitem', { name: /Rename/ })
    fireEvent.click(renameBtn)
    const input = await screen.findByLabelText('Goal name')
    fireEvent.change(input, { target: { value: 'Ship checkout cleanly' } })
    fireEvent.click(document.querySelector('[data-slot="goal-rename-save"]')!)
    expect(mocks.updateGoal).toHaveBeenCalledWith({ title: 'Ship checkout cleanly' }, expect.anything())

    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!)
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Merge into' }), { key: 'ArrowRight' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Checkout polish' }))
    const confirmBtn = await screen.findByRole('button', { name: 'Merge' })
    fireEvent.click(confirmBtn)
    expect(mocks.mergeGoal).toHaveBeenCalledWith('g2', expect.anything())
  })

  // jsdom has no scrollIntoView; the jump calls it.
  beforeEach(() => { Element.prototype.scrollIntoView = () => {} })
  const renderRoutinePage = (phone: boolean) => {
    mocks.phone = phone
    mocks.goalRoutine = true
    mocks.routine = true
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it.each([['desktop', false], ['phone', true]] as const)('%s: the header loop icon opens the routine section and focuses it', async (_name, phone) => {
    try {
      renderRoutinePage(phone)
      // The phone keeps the panel shut until asked; the jump has to open it.
      if (phone) expect(document.getElementById('goal-routines')).toBeNull()
      const jump = document.querySelector<HTMLElement>('[data-slot="goal-routine-jump"]')!
      expect(jump.getAttribute('aria-label')).toMatch(/Runs every hour.*Show its routine$/)
      fireEvent.click(jump)
      await waitFor(() => expect(document.activeElement?.id).toBe('goal-routines'))
      expect(document.querySelector('[data-slot="goal-color-picker"]')).toBeNull()
    } finally {
      mocks.routine = false
    }
  })

  it.each([['When a pull request opens', 'Runs when a pull request opens'], ['Daily at 09:00', 'Runs daily at 09:00']])('the loop icon reads "%s" as a sentence', (when, line) => {
    try {
      mocks.goalRoutineWhen = when
      renderRoutinePage(false)
      expect(document.querySelector('[data-slot="goal-routine-jump"]')?.getAttribute('title')).toBe(line)
    } finally {
      mocks.routine = false
    }
  })

  it('offers Goal color in the ⋯ menu on a routine goal only, and it opens the swatches', async () => {
    try {
      renderRoutinePage(false)
      fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!, { button: 0, pointerType: 'mouse' })
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Goal color' }))
      expect(await screen.findByRole('radiogroup', { name: 'Goal color' })).toBeTruthy()
    } finally {
      mocks.routine = false
    }
    cleanup()
    mocks.goalRoutine = false
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="goal-routine-jump"]')).toBeNull()
    fireEvent.pointerDown(document.querySelector('[data-slot="goal-more-menu"]')!, { button: 0, pointerType: 'mouse' })
    await screen.findByRole('menuitem', { name: /Rename/ })
    expect(screen.queryByRole('menuitem', { name: 'Goal color' })).toBeNull()
  })

  it('opens the full task list from See all tasks even while a task is open, and Back returns to the goal chat', () => {
    mocks.phone = false
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1/tasks/alpha/r1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // Task view is open initially; See all tasks must leave it and show AllTasksView.
    expect(screen.getByText('The task view')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()

    fireEvent.click(document.querySelector('[data-slot="goal-panel-all"]')!)
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
    expect(screen.queryByText('The task view')).toBeNull()

    // Back inside AllTasksView returns to the goal's chat.
    fireEvent.click(screen.getByRole('button', { name: 'Back to the chat' }))
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()
  })

  it.each([false, true])('opens the Done checklist and returns to the chat (phone: %s)', (phone) => {
    mocks.phone = phone
    mocks.doneChecklist = true
    const page = <GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={phone ? ['/ws/ws/goals/g1', { pathname: '/ws/ws/goals/g1', state: { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } }] : ['/ws/ws/goals/g1/tasks/alpha/r1']} initialIndex={phone ? 1 : 0}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // phone: the sheet is already open from the Checklist tab's route state (item-0f5839).
    if (!phone) expect(screen.getByText('The task view')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-panel"]')).toBeTruthy()
    expect(screen.getAllByRole('region', { name: /^Checklist/ })).toHaveLength(1)
    expect(screen.queryByRole('region', { name: 'Done checklist items' })).toBeNull()
    const done = screen.getByRole('button', { name: 'Done (1)' })
    expect(done.hasAttribute('aria-expanded')).toBe(false)
    fireEvent.click(done)

    expect(screen.getByRole('heading', { name: 'Done checklist items' })).toBeTruthy()
    expect(screen.getAllByRole('region', { name: 'Done checklist items' })).toHaveLength(1)
    expect(screen.queryAllByRole('region', { name: /^Checklist/ })).toHaveLength(phone ? 0 : 1)
    const doneRow = document.querySelector<HTMLElement>('[data-slot="whats-left-item-todo-1"]')!
    expect(within(doneRow).getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(within(doneRow).queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText('The task view')).toBeNull()
    expect(Boolean(document.querySelector('[data-slot="goal-panel"]'))).toBe(!phone)
    if (phone) expect(document.querySelector('[data-slot="goal-panel-toggle"]')).toBeNull()
    else expect(screen.getByRole('button', { name: /^Tasks/ }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Back to the chat' }))
    expect(screen.queryByRole('heading', { name: 'Done checklist items' })).toBeNull()
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()
    expect(Boolean(document.querySelector('[data-slot="goal-panel"]'))).toBe(!phone)
  })

  it.each([false, true])('a chat TODO chip for a finished item lands on it in Done, even from a stale open link (phone: %s)', async (phone) => {
    mocks.phone = phone
    mocks.doneChecklist = true
    function Location() {
      const { search } = useLocation()
      return <output>{search}</output>
    }
    const page = <><GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} /><Location /></>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1?item=todo-1']}>
          <Routes><Route path="/ws/:workspaceId/goals/:goalId" element={page} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('status').textContent).toBe('?checklist=done&item=todo-1')
    expect(screen.getByRole('heading', { name: 'Done checklist items' })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('[data-slot="goal-done-checklist"] [data-slot="whats-left-item-todo-1"]')!.className).toContain('ring-2'))
  })

  it('switches between All tasks and Done, and returns to Done from one of its tasks', () => {
    mocks.phone = false
    mocks.doneChecklist = true
    const page = <GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const allTasks = screen.getByRole('button', { name: 'See all tasks' })
    const done = screen.getByRole('button', { name: 'Done (1)' })

    fireEvent.click(allTasks)
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
    fireEvent.click(done)
    expect(screen.getByRole('heading', { name: 'Done checklist items' })).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()
    fireEvent.click(allTasks)
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Done checklist items' })).toBeNull()

    fireEvent.click(done)
    fireEvent.click(screen.getByRole('link', { name: 'Ship it' }))
    expect(screen.queryByRole('heading', { name: 'Done checklist items' })).toBeNull()
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()

    fireEvent.click(done)
    const completed = screen.getByRole('region', { name: 'Done checklist items' })
    fireEvent.click(within(completed).getByRole('link', { name: 'Verify the fix' }))
    expect(screen.getByText('The task view')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Done checklist items' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to done items' }))
    expect(screen.getByRole('heading', { name: 'Done checklist items' })).toBeTruthy()
    expect(document.activeElement).toBe(within(completed).getByRole('link', { name: 'Verify the fix' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back to the chat' }))
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()
  })

  it.each([false, true])('a direct task entry goes back to the phone goals list or desktop goal chat (phone: %s)', (phone) => {
    mocks.phone = phone
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1/tasks/alpha/r1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals" element={<p>Workspace goals</p>} />
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByText('The task view')).toBeTruthy()
    // The Back link names where it goes: the goals list on a phone, the goal's chat on desktop.
    const back = screen.getByRole('link', { name: phone ? 'Back to goals' : 'Back to the goal’s chat' })
    expect(back.getAttribute('href')).toBe(phone ? '/ws/ws/goals' : '/ws/ws/goals/g1')
    expect(screen.queryByRole('link', { name: phone ? 'Back to the goal’s chat' : 'Back to goals' })).toBeNull()
    const title = phone ? back : screen.getByRole('link', { name: 'Ship it' })
    expect(Boolean(title.closest('h1'))).toBe(!phone)
    expect(title.getAttribute('href')).toBe(phone ? '/ws/ws/goals' : '/ws/ws/goals/g1')
    fireEvent.click(title)
    expect(screen.queryByText('The task view')).toBeNull()
    if (phone) expect(screen.getByText('Workspace goals')).toBeTruthy()
    else expect(document.querySelector('[data-slot="goal-transcript"]')).toBeTruthy()
  })

  it.each([false, true])('toggles Done twice without moving the original transcript (phone: %s)', (phone) => {
    mocks.phone = phone
    mocks.doneChecklist = true
    const page = <GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={phone ? ['/ws/ws/goals/g1', { pathname: '/ws/ws/goals/g1', state: { phoneGoalList: { kind: 'rail' }, phoneChecklistFrom: true } }] : ['/ws/ws/goals/g1']} initialIndex={phone ? 1 : 0}>
          <Routes><Route path="/ws/:workspaceId/goals/:goalId" element={page} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const transcript = document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!
    transcript.scrollTop = 137
    // phone: the sheet is already open from the Checklist tab's route state (item-0f5839).
    fireEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
    expect(screen.getByRole('heading', { name: 'Done checklist items' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
    expect(screen.queryByRole('heading', { name: 'Done checklist items' })).toBeNull()
    expect(document.querySelector('[data-slot="goal-transcript"]')).toBe(transcript)
    expect(transcript.scrollTop).toBe(137)
    expect(document.activeElement).toBe(phone ? transcript : screen.getByRole('button', { name: 'Done (1)' }))
  })

  it('the header title leaves the full task list for the chat', () => {
    mocks.phone = false
    const manager = managerFixture({ id: 'ws' })
    const page = <GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(document.querySelector('[data-slot="goal-panel-all"]')!)
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
    fireEvent.click(document.querySelector('[data-slot="goal-title-link"]')!)
    expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()
  })

  describe('Ask for status lands on the chat once (item-fd376e)', () => {
    let go: ReturnType<typeof useNavigate>
    let state: unknown
    function Navigator() {
      go = useNavigate()
      state = useLocation().state
      return null
    }
    const askStatus = () => act(() => { void go('/ws/ws/goals/g1', { state: { toChatEnd: true } }) })
    const renderPage = () => {
      const page = <GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
          <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
            <Navigator />
            <Routes>
              <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
              <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
    }
    afterEach(() => vi.restoreAllMocks())

    it('closes the open All tasks list so the chat shows', () => {
      mocks.phone = false
      renderPage()
      fireEvent.click(document.querySelector('[data-slot="goal-panel-all"]')!)
      expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeTruthy()
      askStatus()
      expect(document.querySelector('[data-slot="goal-all-tasks"]')).toBeNull()
      expect(document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!.closest('[hidden]')).toBeNull()
    })

    it('from an open task, lands at the chat end instead of the remembered position', () => {
      mocks.phone = false
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
      renderPage()
      const transcript = () => document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!
      transcript().scrollTop = 137
      fireEvent.scroll(transcript())
      act(() => { void go('/ws/ws/goals/g1/tasks/alpha/r1') })
      expect(screen.getByText('The task view')).toBeTruthy()
      askStatus()
      expect(screen.queryByText('The task view')).toBeNull()
      expect(transcript().scrollTop).toBe(900)
    })

    it('jumps once: no later history entry carries the flag forward', () => {
      mocks.phone = false
      mocks.doneChecklist = true
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
      renderPage()
      const transcript = () => document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!
      askStatus()
      expect(transcript().scrollTop).toBe(900)
      expect(state).toEqual({ toChatEnd: true })
      transcript().scrollTop = 137
      fireEvent.scroll(transcript())
      // Done is a new entry built from the current state: it must not jump the chat again.
      fireEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
      expect(screen.getByRole('heading', { name: 'Done checklist items' })).toBeTruthy()
      expect(state).toEqual({ doneFromChat: '/ws/ws/goals/g1' })
      fireEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
      expect(transcript().scrollTop).toBe(137)
    })
  })

  it('moves a goal to another workspace at once when projects match, and confirms when missing projects must be added', async () => {
    mocks.phone = false
    const current = managerFixture({ id: 'ws', name: 'Delivery', projects: ['alpha'], connectedProjectIds: ['alpha'] })
    const sameProj = managerFixture({ id: 'ws-same', name: 'Mobile', projects: ['alpha'], connectedProjectIds: ['alpha'] })
    const diffProjRo = managerFixture({ id: 'ws-ro', name: 'Reviews', projects: ['beta'], connectedProjectIds: ['beta'], projectAccess: { beta: 'read' } })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <GoalPage manager={current} workspaces={[current, sameProj, diffProjRo]} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    // 1. Same project → moves immediately without confirmation dialog
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for this goal' }), { button: 0, ctrlKey: false })
    await pickWorkspace('Mobile')
    expect(mocks.moveToWorkspace).toHaveBeenCalledWith('ws-same', expect.anything())
    expect(document.querySelector('[data-slot="goal-move-workspace-dialog"]')).toBeNull()

    // 2. Missing project on a read-only workspace → opens confirmation dialog first
    mocks.moveToWorkspace.mockClear()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'More for this goal' }), { button: 0, ctrlKey: false })
    await pickWorkspace('Reviews')
    expect(mocks.moveToWorkspace).not.toHaveBeenCalled()
    const desc = await screen.findByText(/alpha isn’t in Reviews yet/)
    expect(desc.textContent).toContain('(read-only)')
    fireEvent.click(screen.getByRole('button', { name: /Move and add alpha/ }))
    expect(mocks.moveToWorkspace).toHaveBeenCalledWith('ws-ro', expect.anything())
  })
})

async function pickWorkspace(name: string) {
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Move to workspace' }), { key: 'ArrowRight' })
  fireEvent.click(await screen.findByRole('menuitem', { name }))
}

describe('MergeWaitsNote', () => {
  it('names the waiting pull request with cezar’s chip, not a bare “#212”', () => {
    const merge = { ...actionMessage(1), action: { type: 'merge-pr', projectId: 'alpha', number: 212, title: 'Fix the thing' } } as Parameters<typeof MergeWaitsNote>[0]['merge']
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter><MergeWaitsNote merge={merge} task={{ ...tasks[0]!, prNumber: 212, prUrl: 'https://github.com/acme/alpha/pull/212' }} href="/x" /></MemoryRouter>
      </QueryClientProvider>,
    )
    const note = document.querySelector('[data-slot="goal-merge-note"]')!
    expect(note.querySelector('[data-slot="pr-chip"]')?.textContent).toBe('#212')
    expect(note.textContent).toContain('Propose merge')
    expect(note.textContent).toContain('waits in the chat.')
  })
})

describe('the question in the reply box', () => {
  const question = (id: string, text: string, at: string) => ({
    id, seq: 1, at, kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: `Words of ${id}.`,
    ask: { questions: [{ header: 'Pick', question: text, options: [{ label: 'Yes' }, { label: 'No' }] }] },
  })

  it('is not repeated as an "Asked you" line above it; a later one waiting its turn keeps its line', async () => {
    mocks.phone = false
    mocks.decisions = [question('q1', 'Ship the first one?', '2026-12-03T08:00:00.000Z'), question('q2', 'Ship the second one?', '2026-12-03T08:05:00.000Z')]
    const manager = managerFixture({ id: 'ws' })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe('q1')
    const asked = [...document.querySelectorAll('[data-slot="goal-asked"]')].map((node) => node.getAttribute('data-decision'))
    expect(asked).toEqual(['q2'])
    expect(screen.getAllByText('Ship the first one?')).toHaveLength(1)
    // Its words stay in the stream, and links to it still land.
    expect(screen.getByText('Words of q1.')).toBeTruthy()
    expect(document.getElementById('decision-q1')).toBeTruthy()

    const sends = mocks.send.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /^Skip$/ }))
    await waitFor(() => expect(document.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe('q2'))
    // Skip is "not now" (item-cfec0d): q1 left the stack and waits under Skipped; nothing was sent.
    expect(screen.queryByRole('button', { name: 'Previous question' })).toBeNull()
    expect(screen.getByRole('button', { name: /Skipped \(1\)/ })).toBeTruthy()
    expect(mocks.send).toHaveBeenCalledTimes(sends)
  })
})

describe('opening a question while the chat still loads (item-845533)', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const question = { id: 'q1', seq: 1, at: '2026-12-03T08:00:00.000Z', kind: 'assistant', turn: 'chat', streaming: false, commands: [],
    text: 'Words of q1.', ask: { questions: [{ header: 'Pick', question: 'Post the review?', options: [{ label: 'Yes' }, { label: 'No' }] }] } }
  const page = (entry: string) => {
    // jsdom has no CSS.escape; the chat's anchor lookup needs one.
    if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (value: string) => value })
    const manager = managerFixture({ id: 'ws' })
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={manager} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('shows a skeleton, never the waiting-on-you empty state, until the history arrives', () => {
    mocks.phone = false
    mocks.messagesPending = true
    const view = page('/ws/ws/goals/g1')
    expect(document.querySelector('[data-slot="goal-chat-loading"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-waiting-empty"]')).toBeNull()
    view.unmount()
    mocks.messagesPending = false
    page('/ws/ws/goals/g1')
    expect(document.querySelector('[data-slot="goal-chat-loading"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-waiting-empty"]')).toBeTruthy()
    expect(screen.getByText(/Nothing is running for this goal yet/i)).toBeTruthy()
    expect(document.querySelectorAll('[data-slot="goal-starter-chip"]').length).toBeGreaterThan(0)
  })

  it('holds the linked card’s place with a skeleton at once, then "Still loading… Retry" after 8s', () => {
    vi.useFakeTimers()
    try {
      mocks.phone = false
      mocks.messagesPending = true
      page('/ws/ws/goals/g1#decision-q1')
      expect(document.querySelector('[data-slot="question-opening"]')).toBeTruthy()
      expect(document.querySelector('[data-slot="goal-reply-box"]')).toBeNull()
      act(() => { vi.advanceTimersByTime(8_000) })
      expect(document.querySelector('[data-slot="question-opening"]')).toBeNull()
      expect(screen.getByText('Still loading…')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(mocks.refetchMessages).toHaveBeenCalled()
      // Retry starts the wait over: the skeleton is back.
      expect(document.querySelector('[data-slot="question-opening"]')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('opens the card in the reply line once it is read', () => {
    mocks.phone = false
    mocks.decisions = [question]
    page('/ws/ws/goals/g1#decision-q1')
    expect(document.querySelector('[data-slot="question-opening"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')).toBe('q1')
  })
})

describe('Skip sticks (item-cfec0d)', () => {
  const HEAD_A = 'a'.repeat(40)
  const HEAD_B = 'b'.repeat(40)
  const review = (id: string, head: string, text = 'Post the #41 review?') => ({
    id, seq: 1, at: '2026-12-10T08:00:00.000Z', kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: `Words of ${id}.`,
    ask: {
      id: 'review-41',
      questions: [{ header: 'Review', question: text, options: [{ label: 'Approve' }, { label: 'Not yet' }] }],
      preview: { kind: 'other', summary: 'Two nits', reviewHeadSha: head },
    },
  })
  const plain = (id: string) => ({
    id, seq: 2, at: '2026-12-10T08:05:00.000Z', kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: `Words of ${id}.`,
    ask: { questions: [{ header: 'Scope', question: 'Ship the docs too?', options: [{ label: 'Yes' }, { label: 'No' }] }] },
  })
  const selected = () => document.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')
  const page = (client: QueryClient) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
        <Routes>
          <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const client = (skips: unknown[] = []) => {
    const made = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    made.setQueryData(['workspace', 'attention', 'skips'], skips)
    return made
  }

  it('records the skip against the card and its head, and the card leaves the stack', async () => {
    mocks.phone = false
    mocks.decisions = [review('r1', HEAD_A), plain('p1')]
    render(page(client()))
    expect(selected()).toBe('r1')
    fireEvent.click(screen.getByRole('button', { name: /^Skip$/ }))
    await waitFor(() => expect(selected()).toBe('p1'))
    expect(mocks.skipped).toEqual([{ key: 'ask:ws:id:review-41', head: HEAD_A }])
    expect(screen.getByRole('button', { name: /Skipped \(1\)/ })).toBeTruthy()
  })

  it('stays skipped on reload and on a same-id re-ask, comes back on a new head', () => {
    mocks.phone = false
    const skips = [{ key: 'ask:ws:id:review-41', at: '2026-12-10T09:00:00.000Z', head: HEAD_A }]
    // A reload: the server's skips, the manager's re-ask with the same id under a new message.
    mocks.decisions = [review('r2', HEAD_A, 'Post the #41 review now?'), plain('p1')]
    const view = render(page(client(skips)))
    expect(selected()).toBe('p1')
    expect(screen.queryByText('Post the #41 review now?')).toBeNull()
    expect(screen.getByRole('button', { name: /Skipped \(1\)/ })).toBeTruthy()
    // A new PR head is a material change: the card is back.
    mocks.decisions = [review('r3', HEAD_B), plain('p1')]
    view.rerender(page(client(skips)))
    expect(screen.queryByRole('button', { name: /Skipped/ })).toBeNull()
    expect(document.querySelector('[data-decision="r3"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Next question' })).toBeTruthy()
  })

  it('skips a merge proposal and a lone plain question too', async () => {
    mocks.phone = false
    mocks.decisions = [actionMessage(7, { action: { type: 'merge-pr', projectId: 'alpha', number: 41, headSha: HEAD_A } })]
    const view = render(page(client()))
    fireEvent.click(screen.getByRole('button', { name: /^Skip$/ }))
    await waitFor(() => expect(mocks.skipped).toEqual([{ key: 'merge:ws:alpha#41', head: HEAD_A }]))
    await waitFor(() => expect(document.querySelector('[data-slot="goal-reply"]')).toBeNull())
    view.unmount()
    mocks.decisions = [plain('p1')]
    render(page(client()))
    fireEvent.click(screen.getByRole('button', { name: /^Skip$/ }))
    await waitFor(() => expect(mocks.skipped.at(-1)).toEqual({ key: 'ask:ws:h:scope=ship-the-docs-too' }))
  })
})

describe('goal decision links', () => {
  const third = 'q3'
  const path = '/ws/ws/goals/g1'
  const selected = () => document.querySelector('[data-slot="goal-reply"]')?.getAttribute('data-decision')
  const question = (id: string, seq: number) => ({
    id, seq, at: `2026-12-03T08:0${seq}:00.000Z`, kind: 'assistant', turn: 'chat', streaming: false, commands: [],
    text: `Words of ${id}.`,
    ask: { questions: [{ header: 'Pick', question: `Ship ${id}?`, options: [{ label: 'Yes' }, { label: 'No' }] }] },
  })
  const stack = [question('q1', 1), question('q2', 2), question(third, 3)]

  function HistoryControls() {
    const navigate = useNavigate()
    return (
      <>
        <Link to="#decision-q2">Link to second</Link>
        <Link to="#decision-missing">Link to missing</Link>
        <button type="button" onClick={() => void navigate(-1)}>History back</button>
        <button type="button" onClick={() => void navigate(1)}>History forward</button>
      </>
    )
  }

  const page = (hash = '#decision-q3') => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter initialEntries={[`${path}${hash}`]}>
        <HistoryControls />
        <Routes>
          <Route path={path} element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )

  // jsdom does not implement scrolling or CSS.escape.
  const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  beforeEach(() => {
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  })

  it('opens the third card from a direct link and lets the pager move away', () => {
    mocks.decisions = stack
    render(page('#decision-q%33'))
    expect(selected()).toBe(third)
    expect(screen.getByText('Needs your answer · 3 of 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(selected()).toBe('q1')
  })

  it('scrolls only the transcript to a linked chat message, never the page around it (item-fd376e)', () => {
    mocks.messages = [{ id: 'u1', seq: 1, at: '2026-12-03T08:00:00.000Z', kind: 'user', text: 'A synthetic question.' }]
    render(page('#message-u1'))
    const row = document.querySelector('[data-message-id="u1"]')!
    expect(row).toBeTruthy()
    expect(row.className).toContain('ring-2')
    // scrollIntoView also scrolls the shell's clipped boxes, which shifted the whole app.
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled()
  })

  it('lands on a linked chat message once, then a new message does not pull the reader back to it', () => {
    vi.mocked(scrollWithin).mockClear()
    mocks.messages = [{ id: 'u1', seq: 1, at: '2026-12-03T08:00:00.000Z', kind: 'user', text: 'A synthetic question.' }]
    const view = render(page('#message-u1'))
    expect(scrollWithin).toHaveBeenCalledTimes(1)
    mocks.messages = [...mocks.messages, { id: 'u2', seq: 2, at: '2026-12-03T08:01:00.000Z', kind: 'user', text: 'A follow-up.' }]
    view.rerender(page('#message-u1'))
    expect(scrollWithin).toHaveBeenCalledTimes(1)
  })

  it('waits for a late card and advances normally when that card closes', () => {
    mocks.decisions = stack.slice(0, 2)
    const view = render(page())
    expect(selected()).toBe('q1')
    mocks.decisions = stack
    view.rerender(page())
    expect(selected()).toBe(third)
    mocks.decisions = stack.slice(0, 2)
    view.rerender(page())
    expect(selected()).toBe('q1')
  })

  it('selects new hashes on the same goal and on history back and forward', () => {
    mocks.decisions = stack
    render(page())
    fireEvent.click(screen.getByRole('link', { name: 'Link to second' }))
    expect(selected()).toBe('q2')
    fireEvent.click(screen.getByRole('link', { name: 'Link to missing' }))
    expect(selected()).toBe('q2')
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(selected()).toBe(third)
    fireEvent.click(screen.getByRole('button', { name: 'History back' }))
    expect(selected()).toBe('q2')
    fireEvent.click(screen.getByRole('button', { name: 'History back' }))
    expect(selected()).toBe(third)
    fireEvent.click(screen.getByRole('button', { name: 'History forward' }))
    expect(selected()).toBe('q2')
  })

  it('opens the exact late linked card and keeps an unsent draft', () => {
    const view = render(page())
    const draft = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' })
    fireEvent.change(draft(), { target: { value: 'half a thought' } })
    mocks.decisions = stack
    view.rerender(page())
    expect(selected()).toBe(third)
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(selected()).toBe('q1')
    fireEvent.click(screen.getByRole('button', { name: 'Back to your draft' }))
    expect(draft().value).toBe('half a thought')
  })
})

describe('a typed reply holds an incoming question (user, 3 Dec)', () => {
  const question = (id: string, text: string) => ({
    id, seq: 1, at: '2026-12-03T08:00:00.000Z', kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: `Words of ${id}.`,
    ask: { questions: [{ header: 'Pick', question: text, options: [{ label: 'Yes' }, { label: 'No' }] }] },
  })
  const page = (goalId = 'g1') => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
        <Routes>
          <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId={goalId} back={{ to: '/ws/ws', label: 'Back' }} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const box = () => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Reply' })
  const card = () => document.querySelector('[data-slot="goal-reply"][data-decision]')
  const typeThenAsk = () => {
    mocks.phone = false
    const view = render(page())
    fireEvent.change(box()!, { target: { value: 'half a thought' } })
    mocks.decisions = [question('q1', 'Ship it now?')]
    view.rerender(page())
    return view
  }

  it('keeps the words and the box, with a quiet hint instead of the card', () => {
    typeThenAsk()
    expect(box()?.value).toBe('half a thought')
    expect(card()).toBeNull()
    expect(screen.getByRole('button', { name: '1 question waiting' })).toBeTruthy()
    // The stream still says it was asked.
    expect(document.querySelector('[data-slot="goal-asked"][data-decision="q1"]')?.textContent).toContain('waits until you send your draft')
  })

  it('shows the card once the reply is sent', async () => {
    typeThenAsk()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(card()?.getAttribute('data-decision')).toBe('q1'))
    expect(screen.queryByRole('button', { name: '1 question waiting' })).toBeNull()
  })

  it('phone: a folded card stays folded; the next one waits behind a draft and then arrives unfolded (item-f45f3b)', async () => {
    mocks.decisions = [question('q1', 'Ship it now?')]
    const view = render(page())
    fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
    expect(card()?.getAttribute('data-folded')).toBe('true')
    mocks.decisions = []
    view.rerender(page())
    fireEvent.change(box()!, { target: { value: 'half a thought' } })
    mocks.decisions = [question('q2', 'And this one?')]
    view.rerender(page())
    expect(card()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(card()?.getAttribute('data-decision')).toBe('q2'))
    expect(card()?.hasAttribute('data-folded')).toBe(false)
  })

  it('phone: words typed in a folded card answer it and never hold it behind the draft (item-42de31)', async () => {
    mocks.decisions = [question('q1', 'Ship it now?')]
    mocks.messages = mocks.decisions
    render(page())
    fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
    const folded = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Answer: Needs your answer' })
    fireEvent.change(folded(), { target: { value: 'Only after the demo' } })
    // A moment past the hold's release: still the folded card with its question, no "waiting" hint.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    expect(card()?.getAttribute('data-folded')).toBe('true')
    expect(document.querySelector('[data-slot="goal-reply-folded-question"]')?.textContent).toBe('Ship it now?')
    expect(screen.queryByRole('button', { name: '1 question waiting' })).toBeNull()
    const sends = mocks.send.mock.calls.length
    await act(async () => fireEvent.keyDown(folded(), { key: 'Enter' }))
    expect(mocks.send.mock.calls.length).toBe(sends + 1)
    expect(JSON.stringify(mocks.send.mock.calls.at(-1))).toContain('Pick: Only after the demo')
  })

  it('keeps holding while the send is in flight, and a failed send keeps the box with its words', async () => {
    let fail: (error: Error) => void = () => {}
    mocks.send.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    typeThenAsk()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    // Emptied by the send, but the message is still on its way: the box stays mounted.
    expect(box()?.value).toBe('')
    expect(card()).toBeNull()
    await act(async () => fail(new Error('offline')))
    expect(box()?.value).toBe('half a thought')
    expect(card()).toBeNull()
  })

  it('shows the card a moment after the box is cleared by hand, not mid-edit', () => {
    vi.useFakeTimers()
    try {
      typeThenAsk()
      fireEvent.change(box()!, { target: { value: '' } })
      // A select-all and delete is often followed by new words: the box stays a moment.
      expect(card()).toBeNull()
      fireEvent.change(box()!, { target: { value: 'better words' } })
      act(() => { vi.advanceTimersByTime(HOLD_RELEASE_MS + 10) })
      expect(card()).toBeNull()
      fireEvent.change(box()!, { target: { value: '' } })
      act(() => { vi.advanceTimersByTime(HOLD_RELEASE_MS + 10) })
      expect(card()?.getAttribute('data-decision')).toBe('q1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('an attachment alone is a draft: it holds the question', () => {
    mocks.phone = false
    const view = render(page())
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }))
    mocks.decisions = [question('q1', 'Ship it now?')]
    view.rerender(page())
    expect(card()).toBeNull()
    expect(screen.getByRole('button', { name: '1 question waiting' })).toBeTruthy()
    expect(document.querySelector('[data-slot="mock-attachments"]')?.textContent).toBe('1')
  })

  it('opens the card early from the hint, and the draft comes back', () => {
    typeThenAsk()
    fireEvent.click(screen.getByRole('button', { name: '1 question waiting' }))
    expect(card()?.getAttribute('data-decision')).toBe('q1')
    expect(box()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to your draft' }))
    expect(box()?.value).toBe('half a thought')
    expect(card()).toBeNull()
  })

  it('brings the draft back when the opened card closes', () => {
    const view = typeThenAsk()
    fireEvent.click(screen.getByRole('button', { name: '1 question waiting' }))
    mocks.decisions = []
    view.rerender(page())
    expect(box()?.value).toBe('half a thought')
  })

  it('keeps each goal\'s draft across a remount and a goal switch', () => {
    const view = render(page('g1'))
    fireEvent.change(box()!, { target: { value: 'for the first goal' } })
    view.rerender(page('g2'))
    expect(box()?.value).toBe('')
    view.unmount()
    render(page('g1'))
    expect(box()?.value).toBe('for the first goal')
  })
})

describe('GoalPage your-messages navigator (item-131d7d)', () => {
  // Where each row sits in the transcript's content; the box shows 500 of 3000.
  const at: Record<string, number> = { m1: 100, m2: 300, m3: 900, m4: 1500, m5: 1800 }

  function renderChat() {
    mocks.phone = false
    // The chat sorts by time: one minute apart, in seq order.
    mocks.messages = [
      userMessage(1, 'First ask'),
      assistantMessage(2),
      userMessage(3, 'Second ask'),
      assistantMessage(4, { text: 'One thing first.', ask: { questions: [{ header: 'Ship', question: 'Ship it now?', options: [{ label: 'Yes' }, { label: 'No' }] }] } }),
      userMessage(5, 'Third ask'),
    ].map((message, index) => ({ ...message, at: `2026-10-31T09:1${index}:00.000Z` }))
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } })
    const tree = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={managerFixture({ id: 'ws' })} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
    const view = render(tree())
    rerenderPage = () => view.rerender(tree())
    const box = document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!
    Object.defineProperty(box, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 500, configurable: true })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.messageId ?? this.dataset.decision
      const top = this === box ? 0 : id !== undefined && id in at ? at[id]! - box.scrollTop : 0
      const height = this === box ? 500 : 100
      return { top, bottom: top + height, left: 0, right: 800, width: 800, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect
    })
    return box
  }
  const scrollTo = (box: HTMLElement, top: number) => {
    box.scrollTop = top
    fireEvent.scroll(box)
  }
  const pill = () => document.querySelector('[data-slot="my-messages"]')
  let rerenderPage = () => {}
  const arrive = (box: HTMLElement, text: string, user = false) => {
    Object.defineProperty(box, 'scrollHeight', { value: box.scrollHeight + 400, configurable: true })
    const seq = mocks.messages.length + 1
    const message = user ? userMessage(seq, text) : assistantMessage(seq, { text })
    mocks.messages = [...mocks.messages, { ...message, at: `2026-10-31T09:2${seq}:00.000Z` }]
    rerenderPage()
  }
  const latest = () => document.querySelector<HTMLElement>('[data-slot="goal-chat-scroll-bottom"]')

  afterEach(() => vi.restoreAllMocks())

  it('shows off the bottom and hides back at it', async () => {
    const box = renderChat()
    await waitFor(() => expect(box.querySelector('[data-message-id="m5"]')).toBeTruthy())
    expect(pill()).toBeNull()
    scrollTo(box, 1000)
    await waitFor(() => expect(pill()).toBeTruthy())
    scrollTo(box, 2500)
    await waitFor(() => expect(pill()).toBeNull())
  })

  it('steps over your messages and the question card, jumps from the list, and Latest scrolls down', async () => {
    const box = renderChat()
    await waitFor(() => expect(box.querySelector('[data-message-id="m5"]')).toBeTruthy())
    scrollTo(box, 1000)
    await waitFor(() => expect(pill()).toBeTruthy())

    // ▲ lands on "Second ask" (top -100), parked 24px below the top.
    fireEvent.click(screen.getByRole('button', { name: 'Previous message of yours' }))
    await waitFor(() => expect(box.scrollTop).toBe(876))
    // ▼ lands on the question card, not the assistant reply above it.
    await waitFor(() => expect((screen.getByRole('button', { name: 'Next message of yours' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Next message of yours' }))
    await waitFor(() => expect(box.scrollTop).toBe(1476))

    fireEvent.click(screen.getByRole('button', { name: 'Your messages' }))
    const options = await screen.findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      expect.stringContaining('First ask'),
      expect.stringContaining('Second ask'),
      expect.stringContaining('Asked you: Ship it now?'),
      expect.stringContaining('Third ask'),
    ])
    fireEvent.click(options[0]!)
    await waitFor(() => expect(box.scrollTop).toBe(76))

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="goal-chat-scroll-bottom"]')!)
    expect(box.scrollTop).toBe(3000)
    await waitFor(() => expect(pill()).toBeNull())
  })
  it('stays put when a message arrives while scrolled up, and Latest says New message', async () => {
    const box = renderChat()
    await waitFor(() => expect(box.querySelector('[data-message-id="m5"]')).toBeTruthy())
    scrollTo(box, 1000)
    await waitFor(() => expect(pill()).toBeTruthy())
    arrive(box, 'Tests are green.')
    await waitFor(() => expect(box.querySelector('[data-message-id="m6"]')).toBeTruthy())
    expect(box.scrollTop).toBe(1000)
    await waitFor(() => expect(latest()?.dataset.fresh).toBe('1'))
    expect(latest()!.getAttribute('aria-label')).toBe('Scroll to bottom, New message')
    fireEvent.click(latest()!)
    expect(box.scrollTop).toBe(3400)
    await waitFor(() => expect(pill()).toBeNull())
  })

  it('follows a message that arrives at the bottom', async () => {
    const box = renderChat()
    await waitFor(() => expect(box.querySelector('[data-message-id="m5"]')).toBeTruthy())
    scrollTo(box, 2500)
    arrive(box, 'Tests are green.')
    await waitFor(() => expect(box.querySelector('[data-message-id="m6"]')).toBeTruthy())
    expect(box.scrollTop).toBe(3400)
    expect(pill()).toBeNull()
  })
})

describe('GoalPage — a turn whose end-of-turn events were missed', () => {
  beforeEach(() => {
    resetManagerStreams()
    mocks.liveMessages = true
    mocks.tasks = []
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    mocks.liveMessages = false
    mocks.tasks = null
  })

  it('shows the reply and stops working on the next resync, from the chat and the manager list', async () => {
    vi.useFakeTimers()
    const working = managerFixture({ id: 'ws', status: 'working', workingGoalIds: ['g1'] })
    const settled = { messages: [userMessage(1, 'Sample request'), assistantMessage(2, { text: 'All set.' })], hasMore: false }
    const reads: string[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname
      const body = path.endsWith('/workspace/managers') ? { managers: [managerFixture({ id: 'ws' })] }
        : path.endsWith('/goals/g1/messages') ? settled : undefined
      if (!body) return new Promise<Response>(() => {})
      reads.push(path.split('/').at(-1)!)
      return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }))
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(managerKeys.list, { managers: [working] })
    client.setQueryData(goalQueryKeys.messages('ws', 'g1'), {
      messages: [userMessage(1, 'Sample request'), assistantMessage(2, { text: '', streaming: true })], hasMore: false,
    })
    const Page = () => <GoalPage manager={useManagers().data!.managers[0]!} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes><Route path="/ws/:workspaceId/goals/:goalId" element={<Page />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="goal-working-footer"]')).toBeTruthy()
    expect(reads).toEqual([])

    await act(() => vi.advanceTimersByTimeAsync(WORKING_RESYNC_MS + 100))
    expect(reads.sort()).toEqual(['managers', 'messages'])
    expect(screen.getByText('All set.')).toBeTruthy()
    // Both the streaming row and the stale `workingGoalIds` would keep this line up.
    expect(document.querySelector('[data-slot="goal-working-footer"]')).toBeNull()
  })
})

describe('GoalPage — new goal start Variant A', () => {
  beforeEach(() => {
    mocks.phone = false
    mocks.messages = []
    mocks.decisions = []
    mocks.tasks = []
    mocks.messagesPending = false
    mocks.send.mockReset().mockResolvedValue({})
  })

  afterEach(() => {
    mocks.tasks = null
  })

  const baseManager = {
    id: 'ws',
    name: 'Demo Workspace',
    status: 'idle',
    connectedProjectIds: ['proj-a'],
    unread: 0,
    important: 0,
    pendingActions: 0,
    pendingQuestions: 0,
    costUsd: 0,
    followedTasks: [],
    jobs: [],
  } as unknown as ManagerSummary

  function renderGoalPage(managerOverrides: Partial<ManagerSummary> = {}) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const m = { ...baseManager, ...managerOverrides }
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1']}>
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={<GoalPage manager={m} goalId="g1" back={{ to: '/ws/ws', label: 'Back' }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('shows shimmering planning state, quiet working footer, and header pulsing dot when workingGoalIds includes the goal', () => {
    renderGoalPage({ status: 'working', workingGoalIds: ['g1'] })
    const planning = document.querySelector('[data-slot="goal-planning"]')!
    expect(planning).toBeTruthy()
    const shimmer = planning.querySelector('.shimmer.checklist-shimmer')
    expect(shimmer?.textContent).toBe('Planning the first step')
    expect(planning.querySelectorAll('.animate-pulse')).toHaveLength(0)

    const footer = document.querySelector('[data-slot="goal-working-footer"]')!
    expect(footer).toBeTruthy()
    expect(footer.textContent).toContain('Planning the first step')
    expect(footer.querySelector('[data-slot="goal-working-view-task"]')).toBeNull()

    const tasksToggle = document.querySelector('[data-slot="goal-panel-toggle"]')!
    expect(tasksToggle.querySelector('[data-slot="task-state-dot"]')).toBeTruthy()
  })

  it('shows phone Working indicator in subtitle when working on 390px phone', () => {
    mocks.phone = true
    renderGoalPage({ status: 'working', workingGoalIds: ['g1'] })
    const phoneWorking = document.querySelector('[data-slot="goal-phone-working"]')
    expect(phoneWorking?.textContent).toContain('Working')
    expect(document.querySelector('[data-slot="goal-working-footer"]')).toBeTruthy()
  })

  it('opens with the request where it was said and a calm planning line, without the purpose box (variant B)', () => {
    const shown = goal as unknown as { purpose?: string }
    shown.purpose = 'Leads get a short Monday digest.'
    try {
      const view = renderGoalPage()
      expect(document.querySelector('[data-slot="goal-purpose"]')?.textContent).toBe('Leads get a short Monday digest.')
      view.unmount()

      mocks.messages = [{ id: 'req-1', seq: 1, at: '2026-10-31T10:00:00Z', kind: 'user', sourceTasks: [], text: 'Send leads a weekly digest', via: 'the workspace chat' }]
      const queued = renderGoalPage({ workingGoalIds: ['g1'] })
      expect(document.querySelector('[data-slot="manager-user-via"]')?.textContent).toBe('You, in the workspace chat')
      expect(document.querySelector('[data-slot="goal-planning"]')?.textContent).toContain('Planning the first step')
      // No summary yet: the purpose still says what the goal is.
      expect(document.querySelector('[data-slot="goal-purpose"]')).toBeTruthy()
      queued.unmount()

      // A kickoff lost to a restart: nothing claims to be planning, and the purpose stays.
      const lost = renderGoalPage()
      expect(document.querySelector('[data-slot="manager-user-via"]')?.textContent).toBe('You, in the workspace chat')
      expect(document.querySelector('[data-slot="goal-planning"]')).toBeNull()
      expect(document.querySelector('[data-slot="goal-purpose"]')?.textContent).toBe('Leads get a short Monday digest.')
      lost.unmount()

      // The summary arrived: it carries the goal, so the purpose box steps aside.
      mocks.messages = [
        ...mocks.messages,
        { id: 'reply-1', seq: 2, at: '2026-10-31T10:01:00Z', kind: 'assistant', turn: 'chat', sourceTasks: [], text: '**Goal:** Leads get a short Monday digest.', streaming: false, commands: [] },
      ]
      renderGoalPage()
      expect(document.querySelector('[data-slot="goal-purpose"]')).toBeNull()
    } finally {
      delete shown.purpose
    }
  })

  it('renders opening brief startedTasks as live clickable chips and shows View task in quiet working footer', () => {
    mocks.tasks = [
      { projectId: 'proj-a', runId: 'r-start-1', linkedAt: 't', title: 'Build CSV export route', status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: '2026-10-31T10:01:00Z', createdAt: '2026-10-31T10:01:00Z' },
    ]
    mocks.messages = [
      {
        id: 'brief-1',
        seq: 1,
        at: '2026-10-31T10:01:00Z',
        kind: 'assistant',
        turn: 'chat',
        sourceTasks: [],
        text: 'Understood — adding a streaming CSV export. Started the serializer task.\n\nI will report back once tests pass.',
        streaming: false,
        commands: [],
        startedTasks: [{ projectId: 'proj-a', runId: 'r-start-1', title: 'Build CSV export route' }],
      },
    ]
    renderGoalPage()
    const chip = document.querySelector<HTMLAnchorElement>('[data-slot="chat-task-update"]')!
    expect(chip).toBeTruthy()
    expect(chip.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/proj-a/r-start-1')
    expect(chip.textContent).toContain('Build CSV export route')
    expect(chip.querySelector('[data-slot="task-state-dot"]')).toBeTruthy()

    const footer = document.querySelector('[data-slot="goal-working-footer"]')!
    expect(footer.textContent).toContain('Working · Build CSV export route')
    const viewLink = footer.querySelector<HTMLAnchorElement>('[data-slot="goal-working-view-task"]')!
    expect(viewLink.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/proj-a/r-start-1')
  })

  it('hides the working footer once tasks settle or when an open decision sits in the reply line', () => {
    mocks.tasks = [
      { projectId: 'proj-a', runId: 'r-done-1', linkedAt: 't', title: 'Build CSV export route', status: 'done', taskState: 'done', workflow: 'quick-task', lastActivityAt: '2026-10-31T10:01:00Z', createdAt: '2026-10-31T10:01:00Z' },
    ]
    const settledView = renderGoalPage()
    expect(document.querySelector('[data-slot="goal-working-footer"]')).toBeNull()
    settledView.unmount()

    mocks.tasks = [
      { projectId: 'proj-a', runId: 'r-live-1', linkedAt: 't', title: 'Build CSV export route', status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: '2026-10-31T10:01:00Z', createdAt: '2026-10-31T10:01:00Z' },
    ]
    const openAsk = {
      id: 'ask-1',
      seq: 2,
      at: '2026-10-31T10:02:00Z',
      kind: 'assistant',
      turn: 'chat',
      sourceTasks: [],
      text: 'Need one quick choice.',
      streaming: false,
      commands: [],
      ask: {
        id: 'format-choice',
        questions: [{ header: 'Format', question: 'Which format?', multiSelect: false, options: [{ label: 'Decimal' }, { label: 'Cents' }] }],
      },
    }
    mocks.messages = [openAsk]
    mocks.decisions = [openAsk]
    renderGoalPage()
    expect(document.querySelector('[data-slot="goal-working-footer"]')).toBeNull()
  })

  it('sends a starter prompt when clicked in the waiting-on-you empty start', async () => {
    renderGoalPage()
    const starter = document.querySelector<HTMLButtonElement>('[data-slot="goal-starter-chip"]')!
    expect(starter).toBeTruthy()
    fireEvent.click(starter)
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith({ text: starter.textContent }))
  })
})

describe('a goal task opened while the project list does not load', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    projectList.held = false
    projectList.data = undefined
  })

  async function renderRealTaskView() {
    const { GoalTaskView } = await vi.importActual<typeof import('./goal-task-view')>('./goal-task-view')
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/ws/ws/goals/g1/tasks/proj-a/r-1']}>
          <GoalTaskView projectId="proj-a" view={undefined} backTo="/ws/ws/goals/g1" />
        </MemoryRouter>
      </QueryClientProvider>
    )
    const view = render(tree())
    return { rerender: () => view.rerender(tree()) }
  }

  it('opens the task scoped to its project after the wait, and keeps that scope when the list arrives late', async () => {
    projectList.held = true
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const view = await renderRealTaskView()
    expect(screen.getByText('Loading task…')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    const task = await screen.findByTestId('scoped-task')
    expect(task.getAttribute('data-scope')).toBe('proj-a')
    // The list arrives naming this as the boot project: the open task is not re-scoped under the reader.
    projectList.data = { projects: [], bootProject: 'proj-a' }
    act(() => view.rerender())
    await act(async () => { await vi.advanceTimersByTimeAsync(50) })
    expect(screen.getByTestId('scoped-task')).toBe(task)
    expect(getApiScope()).toBe('proj-a')
  })
})
