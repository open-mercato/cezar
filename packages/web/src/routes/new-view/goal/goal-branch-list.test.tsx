import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { branchesNeedingYou } from '@open-mercato/cezar-api-client'
import type { GoalTask } from './goal-data'
import { branchNeed, canProposeMerge } from './goal-branch-action'
import { GoalBranchList, groupGoalBranches, isClosedBranch, openGoalBranches } from './goal-branch-list'
import { branchDeleteText, branchMenuEntries, markOpeningPr, useOpeningPr } from './goal-branch-menu'

const mocks = vi.hoisted(() => ({
  archive: vi.fn(),
  cancel: vi.fn(),
  getRun: vi.fn(),
  getConfig: vi.fn(),
  deleteTaskRun: vi.fn(),
  send: vi.fn(),
  terminal: false,
  getBusyTerminals: vi.fn(),
  askArgs: vi.fn(),
  toast: vi.fn(),
  startRunNow: vi.fn(),
  proposeMerge: vi.fn(),
  mergeMode: undefined as 'off' | 'card' | 'auto' | undefined,
  goalLoading: false,
}))
vi.mock('@/components/ui/toaster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/toaster')>()),
  toast: mocks.toast,
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  archiveProjectRun: mocks.archive,
  cancelProjectRun: mocks.cancel,
  getRun: mocks.getRun,
  getConfig: mocks.getConfig,
  getBusyTerminals: mocks.getBusyTerminals,
  startRunNow: mocks.startRunNow,
}))
vi.mock('@/api/managers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/managers')>()),
  proposeManagerMerge: mocks.proposeMerge,
}))
vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/goals')>()),
  useGoalDetail: () => ({ data: mocks.goalLoading ? undefined : { goal: mocks.mergeMode ? { effectiveMergeProposals: mocks.mergeMode } : {} } }),
}))
vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/queries')>()),
  useHealth: () => ({ data: { capabilities: { terminal: mocks.terminal } } }),
}))
vi.mock('@/routes/task-thread/use-run-actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/routes/task-thread/use-run-actions')>()),
  deleteTaskRun: mocks.deleteTaskRun,
}))
vi.mock('@/routes/task-thread/ask-answer', () => ({
  useAskAnswer: (...args: unknown[]) => (mocks.askArgs(...args), { mode: 'live', providerPending: false, blockedBy: undefined, reason: undefined, isPending: false, error: undefined, send: mocks.send }),
}))

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, extra: Partial<GoalTask>): GoalTask => ({
  projectId: 'alpha', runId, linkedAt: at(0), title: `Task ${runId}`, status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: at(0), createdAt: at(0), ...extra,
}) as GoalTask

beforeEach(() => {
  mocks.archive.mockReset().mockResolvedValue({})
  mocks.cancel.mockReset().mockResolvedValue({ ok: true })
  mocks.getRun.mockReset().mockImplementation(async (id: string) => ({ id, title: `Task ${id}`, task: `Task ${id}`, status: 'done', worktreePath: '/wt', baseBranch: 'main', steps: [] }))
  mocks.getConfig.mockReset().mockResolvedValue({})
  mocks.deleteTaskRun.mockReset().mockResolvedValue({ kind: 'deleted' })
  mocks.send.mockReset().mockResolvedValue(undefined)
  mocks.terminal = false
  mocks.askArgs.mockReset()
  mocks.toast.mockReset()
  mocks.proposeMerge.mockReset().mockResolvedValue({ actionId: 'card-1', status: 'pending' })
  mocks.mergeMode = undefined
  mocks.goalLoading = false
  mocks.getBusyTerminals.mockReset().mockResolvedValue({ runIds: [] })
})
afterEach(cleanup)

/** Where the router is: Propose merge must leave the user on the goal they clicked from. */
let routerAt = ''
function RouterProbe() {
  const location = useLocation()
  routerAt = `${location.pathname}${location.search}${location.hash}`
  return null
}
const renderList = (tasks: GoalTask[], open?: string, extra: { onMove?: (task: GoalTask, target: string) => void; onClosed?: () => void; onGoToMessage?: (id: string) => void; prStatuses?: Map<string, 'merged' | 'closed' | 'ready'> } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>
      <GoalBranchList tasks={tasks} workspaceId="ws" goalId="g1" prStatuses={extra.prStatuses ?? new Map()} open={open} otherGoals={[{ id: 'g2', title: 'Checkout polish' }]} {...extra} />
      {/* After the list, so a test's rerender without it keeps the list mounted. */}
      <RouterProbe />
    </MemoryRouter>
  </QueryClientProvider>,
)
const openMenu = async (row: HTMLElement) => {
  fireEvent.pointerDown(row.querySelector('[data-slot="goal-branch-menu"]')!, { button: 0, ctrlKey: false })
  // The items are drawn again once the row's run has loaded: hand back that menu.
  await waitFor(() => expect(screen.getByRole('menu').textContent).not.toContain('Loading the task…'))
  return screen.getByRole('menu')
}

describe('GoalBranchList (item-879fef)', () => {
  it('dots a branch whose terminal runs a command, read from its own project (item-7bc3d4)', async () => {
    mocks.terminal = true
    mocks.getBusyTerminals.mockImplementation(async (projectId: string) => ({ runIds: projectId === 'beta' ? ['dev'] : [] }))
    renderList([task('dev', { branch: 'cez/dev', projectId: 'beta', hasBranchChanges: true }), task('quiet', { branch: 'cez/quiet', hasBranchChanges: true })])
    await waitFor(() => expect(document.querySelectorAll('[data-slot="goal-branch-terminal-dot"]')).toHaveLength(1))
    const rows = document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')
    const dotted = [...rows].find((row) => row.querySelector('[data-slot="goal-branch-terminal-dot"]'))!
    expect(dotted.textContent).toContain('Task dev')
    expect(mocks.getBusyTerminals.mock.calls.map(([projectId]) => projectId).sort()).toEqual(['alpha', 'beta'])
  })

  it('reads busy terminals once per project, however many branches it lists (#2924 loading)', async () => {
    mocks.terminal = true
    renderList([
      task('one', { branch: 'cez/one', hasBranchChanges: true }),
      task('two', { branch: 'cez/two', hasBranchChanges: true }),
      task('three', { branch: 'cez/three', hasBranchChanges: true }),
    ])
    await waitFor(() => expect(mocks.getBusyTerminals).toHaveBeenCalledWith('alpha'))
    expect(mocks.getBusyTerminals).toHaveBeenCalledTimes(1)
  })

  it('reads no terminal where the host has none', () => {
    renderList([task('dev', { branch: 'cez/dev' })])
    expect(mocks.getBusyTerminals).not.toHaveBeenCalled()
  })

  it('a queued branch says why under its title, with a quiet Start now while a soft cap holds it', async () => {
    mocks.startRunNow.mockReset().mockResolvedValue({ started: true })
    const slots = { kind: 'parallel-slot', running: 3, limit: 3, scope: 'workspace' } as const
    renderList([task('q1', { branch: 'cez/q1', hasBranchChanges: true, status: 'queued', taskState: 'queued', queueWaitReason: slots })])
    expect(document.querySelector('[data-slot="goal-branch-queued"]')!.textContent).toBe('Queued · 3/3 slots busy')
    const start = document.querySelector<HTMLButtonElement>('[data-slot="goal-branch-start-now"]')!
    fireEvent.click(start)
    await waitFor(() => expect(mocks.startRunNow).toHaveBeenCalledWith('q1', 'alpha'))
    await waitFor(() => expect(start.disabled).toBe(true))
    cleanup()
    renderList([task('q2', { branch: 'cez/q2', hasBranchChanges: true, status: 'queued', taskState: 'queued', queueWaitReason: { kind: 'restart-pending' } })])
    expect(document.querySelector('[data-slot="goal-branch-queued"]')!.textContent).toBe('Queued · restart pending')
    expect(document.querySelector('[data-slot="goal-branch-start-now"]')).toBeNull()
  })

  it('lists one row per task branch, newest first; the PR on its own line; no line counts', () => {
    renderList([
      task('old', { branch: 'cez/old', hasBranchChanges: true, lastActivityAt: at(1) }),
      task('review', {}),
      task('shelved', { branch: 'cez/shelved', archived: true, lastActivityAt: at(9) }),
      task('untitled', { branch: 'cez/untitled', title: '', hasBranchChanges: true, lastActivityAt: at(3) }),
      task('new', { branch: 'cez/new', lastActivityAt: at(5), prNumber: 12, prUrl: 'https://github.com/o/r/pull/12' }),
    ], 'alpha/new')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    // One name per branch: the task's title, the git branch only when there is no title. Archived ones are put away.
    expect(rows.map((row) => row.querySelector('[data-slot="goal-branch-name"]')!.textContent)).toEqual(['Task new', 'cez/untitled', 'Task old'])
    expect(document.querySelector('[data-slot="goal-branches"] [data-slot="task-state-dot"]')).toBeNull()
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/alpha/new')
    expect(rows[0]!.hasAttribute('data-selected')).toBe(true)
    // The PR pill sits under the title, outside the row's link; a row without a PR names its branch there.
    const pr = rows[0]!.querySelector('[data-slot="goal-branch-pr"]')!
    expect(pr.textContent).toContain('#12')
    expect(rows[0]!.querySelector('[data-slot="goal-branch-link"]')!.contains(pr)).toBe(false)
    expect(rows[1]!.querySelector('[data-slot="goal-branch-ref"]')!.textContent).toBe('cez/untitled')
    expect(document.querySelector('[data-slot="goal-branch-diff"]')).toBeNull()
    expect(rows.map((row) => row.textContent)).not.toContainEqual(expect.stringMatching(/\+\d/))
    // The ⋯ sits beside the link, never inside it.
    expect(rows[0]!.querySelector('[data-slot="goal-branch-link"] [data-slot="goal-branch-menu"]')).toBeNull()
    expect(rows[0]!.querySelector('[data-slot="goal-branch-menu"]')!.className).toContain('opacity-100')
  })

  it('shows the one step a branch needs on its row, sent to its agent without opening it (item-5a5a86)', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <GoalBranchList
            tasks={[
              task('ci', { branch: 'cez/ci', status: 'review', taskState: 'waiting_on_you', prNumber: 7, lastActivityAt: at(5) }),
              task('nopr', { branch: 'cez/nopr', status: 'done', taskState: 'done', hasBranchChanges: true, lastActivityAt: at(4) }),
              task('live', { branch: 'cez/live', hasBranchChanges: true, lastActivityAt: at(3) }),
              task('green', { branch: 'cez/green', status: 'review', taskState: 'waiting_on_you', prNumber: 8, lastActivityAt: at(2) }),
            ]}
            workspaceId="ws"
            goalId="g1"
            prStatuses={new Map([['alpha#7', 'checks-failing'], ['alpha#8', 'ready']])}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    const fix = await waitFor(() => {
      const node = rows[0]!.querySelector<HTMLElement>('[data-slot="goal-branch-action"]')
      if (!node) throw new Error('no action yet')
      return node
    })
    expect(fix.textContent).toBe('Fix CI')
    expect(rows[0]!.querySelector('[data-slot="goal-branch-pr"]')!.contains(fix)).toBe(true)
    // No PR yet: the row names its branch where the PR goes; Create PR waits in the ⋯ (R7).
    expect(rows[1]!.querySelector('[data-slot="goal-branch-ref"]')?.textContent).toBe('cez/nopr')
    expect(rows[1]!.querySelector('[data-slot="goal-branch-action"]')).toBeNull()
    expect(rows[2]!.querySelector('[data-slot="goal-branch-action"]')).toBeNull()
    expect(rows[3]!.querySelector('[data-slot="goal-branch-action"]')).toBeNull()
    fireEvent.click(fix)
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))
    expect(mocks.send.mock.calls[0]![0]).toMatch(/7/)
  })

  it('a conflict outranks failing checks; a merged, landed or working branch needs nothing', () => {
    const settled = task('a', { branch: 'cez/a', status: 'review', prNumber: 3 })
    expect(branchNeed(settled, { conflicting: true, status: 'checks-failing' })).toBe('resolve-conflicts')
    expect(branchNeed(settled, { status: 'checks-failing' })).toBe('fix-checks')
    expect(branchNeed(settled, { status: 'merged', conflicting: true })).toBeUndefined()
    expect(branchNeed(task('b', { branch: 'cez/b', status: 'done', landed: true }), {})).toBeUndefined()
    expect(branchNeed(task('c', { branch: 'cez/c', prNumber: 3 }), { conflicting: true })).toBeUndefined()
  })

  it('a pointer crossing the keyboard-focused row keeps its warm-up; leaving an unfocused row cancels it', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return new Response(JSON.stringify({ files: [] }), { headers: { 'content-type': 'application/json' } })
    }))
    try {
      const { container } = renderList([task('r1', { hasWorktree: true, branch: 'cez/r1' }), task('r2', { hasWorktree: true, branch: 'cez/r2', createdAt: at(1), lastActivityAt: at(1) })])
      const links = [...container.querySelectorAll<HTMLElement>('[data-slot="goal-branch-link"]')]
      const first = links.find((link) => link.getAttribute('href')?.endsWith('/r1'))
      const second = links.find((link) => link.getAttribute('href')?.endsWith('/r2'))
      // Tabbed to, so it matches :focus-visible whatever the earlier tests clicked.
      fireEvent.keyDown(document.body, { key: 'Tab' })
      act(() => { first!.focus() })
      fireEvent.pointerLeave(first!)
      await waitFor(() => expect(urls.some((url) => url.endsWith('/runs/r1/changes'))).toBe(true))
      fireEvent.pointerEnter(second!)
      fireEvent.pointerLeave(second!)
      // A clicked row is focused but not focus-visible: leaving it cancels too.
      fireEvent.pointerEnter(second!)
      fireEvent.mouseDown(second!)
      act(() => { second!.focus() })
      fireEvent.pointerLeave(second!)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(urls.some((url) => url.endsWith('/runs/r2/changes'))).toBe(false)
    } finally { vi.unstubAllGlobals() }
  })

  it('says so when the goal has no branch yet', () => {
    renderList([task('review', {})])
    expect(document.querySelector('[data-slot="goal-branches-empty"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-branch-row"]')).toBeNull()
  })

  it('a running task’s ⋯: Stop ends it; Update branch, Archive and Delete wait for the stop', async () => {
    renderList([task('live', { branch: 'cez/live', hasBranchChanges: true })])
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    const archive = within(menu).getByRole('menuitem', { name: /Archive/ })
    expect(archive.getAttribute('aria-disabled')).toBe('true')
    expect(archive.textContent).toContain('Stop it first')
    expect(within(menu).getByRole('menuitem', { name: /Delete/ }).getAttribute('aria-disabled')).toBe('true')
    const update = await within(menu).findByRole('menuitem', { name: /Update branch/ })
    expect(update.textContent).toContain('Still working')
    fireEvent.click(within(menu).getByRole('menuitem', { name: /^Stop/ }))
    await waitFor(() => expect(mocks.cancel).toHaveBeenCalledWith('alpha', 'live'))
    // The run is read by the row's own project.
    expect(mocks.getRun).toHaveBeenCalledWith('live', expect.anything(), 'alpha')
  })

  it('a settled branch’s Update branch goes to its agent with the base branch', async () => {
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done', hasBranchChanges: true })])
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    expect(within(menu).queryByRole('menuitem', { name: /^Stop/ })).toBeNull()
    const update = await within(menu).findByRole('menuitem', { name: /Update branch/ })
    expect(update.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(update)
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))
    expect(mocks.send.mock.calls[0]![0]).toMatch(/main/)
    // The git step goes to that row's own run, in its own project.
    expect(mocks.askArgs).toHaveBeenCalledWith(expect.objectContaining({ id: 'done', baseBranch: 'main' }), 'alpha', 'git_step')
  })

  it('Go to the message hands the task’s starting message (the last of its turn) to the page', async () => {
    const onGoToMessage = vi.fn()
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done', hasBranchChanges: true, fromMessageIds: ['m1', 'm2'] })], undefined, { onGoToMessage })
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Go to the message/ }))
    expect(onGoToMessage).toHaveBeenCalledWith('m2')
  })

  it('Create PR from the ⋯ turns the branch line into Opening PR…', async () => {
    renderList([task('nopr', { branch: 'cez/nopr', status: 'done', taskState: 'done', hasBranchChanges: true })])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    const menu = await openMenu(row)
    const create = within(menu).getByRole('menuitem', { name: /^Create PR/ })
    expect(create.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(create)
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))
    expect(row.querySelector('[data-slot="goal-branch-opening-pr"]')?.textContent).toBe('Opening PR…')
    expect(row.querySelector('[data-slot="goal-branch-ref"]')).toBeNull()
  })

  it('a Create PR that never reached the agent offers Create PR again at once (#2924 review)', async () => {
    mocks.send.mockResolvedValue('The agent cannot be reached')
    renderList([task('nopr-fail', { branch: 'cez/nopr-fail', status: 'done', taskState: 'done', hasBranchChanges: true })])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    fireEvent.click(within(await openMenu(row)).getByRole('menuitem', { name: /^Create PR/ }))
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('The agent cannot be reached', { tone: 'danger' }))
    expect(row.querySelector('[data-slot="goal-branch-opening-pr"]')).toBeNull()
    expect(row.querySelector('[data-slot="goal-branch-ref"]')?.textContent).toBe('cez/nopr-fail')
    const again = within(await openMenu(row)).getByRole('menuitem', { name: /^Create PR/ })
    expect(again.getAttribute('aria-disabled')).toBeNull()
  })

  it('Opening PR… ends on its own when no PR shows up, even with nothing re-rendering (#2924 review)', async () => {
    const quiet = task('nopr-idle', { branch: 'cez/nopr-idle', status: 'done', taskState: 'done', hasBranchChanges: true })
    markOpeningPr(quiet, Date.now() - 3 * 60_000 + 150)
    renderList([quiet])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    expect(row.querySelector('[data-slot="goal-branch-opening-pr"]')?.textContent).toBe('Opening PR…')
    await waitFor(() => expect(row.querySelector('[data-slot="goal-branch-opening-pr"]')).toBeNull(), { timeout: 2_000 })
    expect(row.querySelector('[data-slot="goal-branch-ref"]')?.textContent).toBe('cez/nopr-idle')
  })

  it('Opening PR… ends for every reader once one of them sees the PR (#2924 review)', async () => {
    const before = { projectId: 'alpha', runId: 'nopr-landed' }
    markOpeningPr(before)
    const stale = renderHook(() => useOpeningPr(before))
    expect(stale.result.current).toBe(true)
    await act(async () => { renderHook(() => useOpeningPr({ ...before, prNumber: 12 })) })
    expect(stale.result.current).toBe(false)
  })

  it('a finished task archives by its own project and leaves the open branch', async () => {
    const onClosed = vi.fn()
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done', hasBranchChanges: true })], 'alpha/done', { onClosed })
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Archive/ }))
    await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith('alpha', 'done', true, 'sidebar'))
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1))
  })

  it('Delete asks first, with the task page’s own confirmation', async () => {
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done', hasBranchChanges: true })])
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete “Task done”?' })
    expect(dialog.textContent).toContain('the branch cez/done')
    expect(mocks.deleteTaskRun).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: /Delete/ }))
    await waitFor(() => expect(mocks.deleteTaskRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'done' }), 'alpha'))
  })

  it('Delete… whose task cannot be read says so and opens again (#2924 review)', async () => {
    mocks.getRun.mockRejectedValue(new Error('offline'))
    renderList([task('gone', { branch: 'cez/gone', status: 'done', taskState: 'done', hasBranchChanges: true })])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    const pick = async () => {
      fireEvent.pointerDown(row.querySelector('[data-slot="goal-branch-menu"]')!, { button: 0, ctrlKey: false })
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Delete/ }))
    }
    await pick()
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Could not load the task: offline', { tone: 'danger' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    // Delete… is not stuck: the next pick asks again.
    mocks.getRun.mockReset().mockImplementation(async (id: string) => ({ id, title: `Task ${id}`, task: `Task ${id}`, status: 'done', worktreePath: '/wt', baseBranch: 'main', steps: [] }))
    await pick()
    expect(await screen.findByRole('alertdialog', { name: 'Delete “Task gone”?' })).toBeTruthy()
  })

  it('a second Delete… while the failed read retries waits for the retry instead of closing (#2924 re-review)', async () => {
    mocks.getRun.mockRejectedValue(new Error('offline'))
    renderList([task('slow', { branch: 'cez/slow', status: 'done', taskState: 'done', hasBranchChanges: true })])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    const pick = async () => {
      fireEvent.pointerDown(row.querySelector('[data-slot="goal-branch-menu"]')!, { button: 0, ctrlKey: false })
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Delete/ }))
    }
    await pick()
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1))
    let arrive: (run: unknown) => void = () => {}
    mocks.getRun.mockReset().mockImplementation(() => new Promise((resolve) => { arrive = resolve }))
    await pick()
    await waitFor(() => expect(mocks.getRun).toHaveBeenCalled())
    // Still retrying: no second "could not load", and the dialog is still on its way.
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    await act(async () => arrive({ id: 'slow', title: 'Task slow', task: 'Task slow', status: 'done', worktreePath: '/wt', baseBranch: 'main', steps: [] }))
    expect(await screen.findByRole('alertdialog', { name: 'Delete “Task slow”?' })).toBeTruthy()
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })

  it('Move to another goal hands the row’s task over', async () => {
    const onMove = vi.fn()
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done', hasBranchChanges: true })], undefined, { onMove })
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    const trigger = within(menu).getByRole('menuitem', { name: /Move to another goal/ })
    fireEvent.keyDown(trigger, { key: 'ArrowRight' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Checkout polish' }))
    expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ runId: 'done' }), 'g2')
  })

  it('folds review tasks on the same PR into one implementing branch row', () => {
    renderList([
      task('rev-2', { title: 'Review PR 42 widget cache', workflow: 'review-pr', branch: 'cez/rev2', hasBranchChanges: false, prNumber: 42, status: 'done', taskState: 'done', lastActivityAt: at(6) }),
      task('impl', { title: 'Add widget cache', workflow: 'quick-task', branch: 'cez/impl', hasBranchChanges: true, prNumber: 42, prUrl: 'https://github.com/o/r/pull/42', status: 'done', taskState: 'done', lastActivityAt: at(4) }),
      task('rev-1', { title: 'Review PR 42 widget cache', workflow: 'review-pr', branch: 'cez/rev1', hasBranchChanges: false, prNumber: 42, status: 'done', taskState: 'done', lastActivityAt: at(5) }),
    ], 'alpha/rev-2')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.querySelector('[data-slot="goal-branch-name"]')!.textContent).toBe('Add widget cache')
    expect(rows[0]!.querySelector('[data-slot="goal-branch-link"]')!.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/alpha/impl')
    // Opening a folded review task keeps its PR row highlighted, with no sidebar Reviewed badge.
    expect(rows[0]!.hasAttribute('data-selected')).toBe(true)
    expect(rows[0]!.querySelector('[data-slot="goal-branch-review"]')).toBeNull()
  })

  it('shimmers the branch row title when any folded session on the branch is running', () => {
    renderList([
      task('impl-a', { title: 'Add retry backoff', branch: 'cez/a', hasBranchChanges: true, prNumber: 11, status: 'done', taskState: 'done', lastActivityAt: at(5) }),
      task('rev-a', { title: 'Review PR 11', workflow: 'review-pr', branch: 'cez/ra', hasBranchChanges: false, prNumber: 11, status: 'waiting', taskState: 'waiting_on_you', lastActivityAt: at(6) }),
      task('impl-b', { title: 'Add rate limiter', branch: 'cez/b', hasBranchChanges: true, prNumber: 12, status: 'done', taskState: 'done', lastActivityAt: at(3) }),
      task('rev-b', { title: 'Review PR 12', workflow: 'review-pr', branch: 'cez/rb', hasBranchChanges: false, prNumber: 12, status: 'running', taskState: 'in_progress', lastActivityAt: at(4) }),
    ])
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.querySelector('[data-slot="goal-branch-review"]')).toBeNull()
    expect(rows[0]!.querySelector('[data-slot="goal-branch-name"]')!.className).not.toContain('working-shimmer')
    expect(rows[1]!.querySelector('[data-slot="goal-branch-name"]')!.className).toContain('working-shimmer')
  })

  it('omits review-only PRs, empty non-PR tasks, and archived branches with unarchived reviews', () => {
    const grouped = groupGoalBranches([
      task('external-rev', { title: 'Review PR 99 external', workflow: 'review-pr', branch: 'cez/ext', hasBranchChanges: false, prNumber: 99, status: 'done', taskState: 'done', lastActivityAt: at(8) }),
      task('no-changes', { title: 'Inspect config defaults', workflow: 'quick-task', branch: 'cez/empty', hasBranchChanges: false, status: 'done', taskState: 'done', lastActivityAt: at(7) }),
      task('running-rev', { title: 'Review pending PR', workflow: 'review-pr', branch: 'cez/rpend', status: 'running', taskState: 'in_progress', lastActivityAt: at(6) }),
      task('archived-impl', { title: 'Old feature', branch: 'cez/old', hasBranchChanges: true, prNumber: 55, archived: true, lastActivityAt: at(5) }),
      task('orphan-rev', { title: 'Review PR 55 old feature', workflow: 'review-pr', branch: 'cez/rev55', hasBranchChanges: false, prNumber: 55, lastActivityAt: at(5) }),
      task('fix-rev', { title: 'Fix review comments on #70', branch: 'cez/fix70', hasBranchChanges: true, prNumber: 70, lastActivityAt: at(4) }),
      task('impl-70', { title: 'Support batch export', branch: 'cez/impl70', hasBranchChanges: true, prNumber: 70, lastActivityAt: at(3) }),
      task('local-1', { title: 'Draft parser', branch: 'cez/shared', hasBranchChanges: true, lastActivityAt: at(2) }),
      task('local-2', { title: 'Draft parser retry', branch: 'cez/shared', hasBranchChanges: true, lastActivityAt: at(1) }),
    ])
    expect(grouped.map((row) => [row.key, row.task.runId])).toEqual([
      ['alpha#70', 'impl-70'],
      ['alpha:cez/shared', 'local-1'],
    ])
  })

  it('folds dispatched children of this goal into their lead’s row', () => {
    const grouped = groupGoalBranches([
      task('lead', { title: 'Main branch', branch: 'cez/lead', hasBranchChanges: true, lastActivityAt: at(4) }),
      task('child', { title: 'Dispatched child', branch: 'cez/child', hasBranchChanges: true, leadRunId: 'lead', lastActivityAt: at(3) }),
    ])
    expect(grouped.map((row) => row.task.runId)).toEqual(['lead'])
    expect(grouped[0]!.allTasks.map((t) => t.runId)).toEqual(['lead', 'child'])
  })
})

describe('the Closed group (panel variant A)', () => {
  const tasks = [
    task('live', { branch: 'cez/live', hasBranchChanges: true, lastActivityAt: at(5) }),
    task('merged', { branch: 'cez/merged', status: 'done', taskState: 'done', prNumber: 4, lastActivityAt: at(4) }),
    task('closed', { branch: 'cez/closed', status: 'done', taskState: 'done', prNumber: 5, lastActivityAt: at(3) }),
  ]
  const prStatuses = new Map([['alpha#4', 'merged'], ['alpha#5', 'closed']] as const)
  const names = (root: ParentNode) => [...root.querySelectorAll('[data-slot="goal-branch-name"]')].map((node) => node.textContent)

  it('folds merged and closed PRs at the bottom, and unfolds on a click', () => {
    renderList(tasks, undefined, { prStatuses: new Map(prStatuses) })
    expect(names(document)).toEqual(['Task live'])
    const toggle = document.querySelector<HTMLElement>('[data-slot="goal-branches-closed-toggle"]')!
    expect(toggle.textContent).toContain('Closed')
    expect(toggle.textContent).toContain('2')
    fireEvent.click(toggle)
    expect(names(document)).toEqual(['Task live', 'Task merged', 'Task closed'])
  })

  it('folded, it still shows the branch open beside the chat, alone and selected', () => {
    renderList(tasks, 'alpha/closed', { prStatuses: new Map(prStatuses) })
    const group = document.querySelector<HTMLElement>('[data-slot="goal-branches-closed"]')!
    expect(group.querySelector('[data-slot="goal-branches-closed-toggle"]')!.getAttribute('aria-expanded')).toBe('false')
    const shown = group.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')
    expect(names(group)).toEqual(['Task closed'])
    expect(shown[0]!.hasAttribute('data-selected')).toBe(true)
  })

  it('only closed branches: no "No branches yet", just the folded group', () => {
    renderList(tasks.slice(1), undefined, { prStatuses: new Map(prStatuses) })
    expect(document.querySelector('[data-slot="goal-branches-empty"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-branches-closed-toggle"]')!.textContent).toContain('2')
  })

  it('keeps a done live-worktree task with no PR and no diff in open branches, while folding truly finished work into Closed', () => {
    const liveSandbox = task('sandbox', {
      title: 'Sandbox base worktree',
      branch: 'sandbox/main',
      status: 'done',
      taskState: 'done',
      hasBranchChanges: false,
      hasWorktree: true,
      lastActivityAt: at(7),
    })
    const liveUnknownDiff = task('sandbox-2', {
      title: 'Secondary worktree',
      branch: 'sandbox/dev',
      status: 'done',
      taskState: 'done',
      hasWorktree: true,
      lastActivityAt: at(6),
    })
    const reclaimedEmpty = task('reclaimed', {
      title: 'Reclaimed empty task',
      branch: 'cez/reclaimed',
      status: 'done',
      taskState: 'done',
      hasBranchChanges: false,
      lastActivityAt: at(5),
    })
    const failedEmpty = task('failed-wt', {
      title: 'Failed empty task',
      branch: 'cez/failed',
      status: 'failed',
      taskState: 'failed',
      hasBranchChanges: false,
      hasWorktree: true,
      lastActivityAt: at(4),
    })
    const cancelledEmpty = task('cancelled-wt', {
      title: 'Cancelled empty task',
      branch: 'cez/cancelled',
      status: 'cancelled',
      taskState: 'cancelled',
      hasBranchChanges: false,
      hasWorktree: true,
      lastActivityAt: at(4),
    })
    const reviewEmpty = task('review-wt', {
      title: 'Review widget code',
      workflow: 'review-pr',
      branch: 'cez/review',
      status: 'done',
      taskState: 'done',
      hasBranchChanges: false,
      hasWorktree: true,
      lastActivityAt: at(4),
    })
    const landedEmpty = task('landed-empty', {
      title: 'Landed clean worktree',
      branch: 'cez/landed-empty',
      status: 'done',
      taskState: 'done',
      hasBranchChanges: false,
      hasWorktree: true,
      landed: true,
      lastActivityAt: at(4),
    })
    const landedLocal = task('landed', {
      title: 'Landed in place',
      branch: 'cez/landed',
      status: 'done',
      taskState: 'done',
      hasBranchChanges: true,
      landed: true,
      lastActivityAt: at(3),
    })
    const mergedPr = task('merged-pr', {
      title: 'Shipped PR',
      branch: 'cez/shipped',
      status: 'done',
      taskState: 'done',
      prNumber: 19,
      lastActivityAt: at(2),
    })
    const statuses = new Map([['alpha#19', 'merged']] as const)
    const allTasks = [liveSandbox, liveUnknownDiff, reclaimedEmpty, failedEmpty, cancelledEmpty, reviewEmpty, landedEmpty, landedLocal, mergedPr]
    const { rerender } = renderList(allTasks, undefined, { prStatuses: new Map(statuses) })
    expect(names(document)).toEqual(['Sandbox base worktree', 'Secondary worktree'])
    expect([...document.querySelectorAll('[data-slot="goal-branch-ref"]')].map((el) => el.textContent)).toEqual(['sandbox/main', 'sandbox/dev'])
    // Live worktree without diff does not offer create-pr in branchNeed or branchesNeedingYou.
    expect(branchNeed(liveSandbox)).toBeUndefined()
    expect(branchNeed(liveUnknownDiff)).toBeUndefined()
    expect(branchesNeedingYou([liveSandbox, liveUnknownDiff])).toEqual([])
    // Direct isClosedBranch check: landed non-PR folds into Closed; live worktree stays open.
    const rows = groupGoalBranches([liveSandbox, landedLocal])
    expect(isClosedBranch(rows.find((row) => row.task.runId === 'sandbox')!, new Map())).toBe(false)
    expect(isClosedBranch(rows.find((row) => row.task.runId === 'landed')!, new Map())).toBe(true)
    // Truly finished work (merged PR, landed non-PR) stays folded in Closed.
    const toggle = document.querySelector<HTMLElement>('[data-slot="goal-branches-closed-toggle"]')!
    expect(toggle.textContent).toContain('Closed')
    expect(toggle.textContent).toContain('2')
    fireEvent.click(toggle)
    expect(names(document)).toEqual(['Sandbox base worktree', 'Secondary worktree', 'Landed in place', 'Shipped PR'])

    // Live update: once the worktree is reclaimed, it drops out of the branch list immediately.
    const reclaimedNow = { ...liveSandbox, hasWorktree: undefined }
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <GoalBranchList tasks={[reclaimedNow, liveUnknownDiff, mergedPr]} workspaceId="ws" goalId="g1" prStatuses={new Map(statuses)} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(names(document)).toEqual(['Secondary worktree', 'Shipped PR'])
  })

  it('a task continued after its PR merged is live again: open, on its branch, the merged PR kept beside it', () => {
    const resumed = task('again', { branch: 'fix/resumed', hasBranchChanges: true, landed: true, prNumber: 7, prStatus: 'merged', lastActivityAt: at(9) })
    renderList([resumed], undefined, { prStatuses: new Map([['alpha#7', 'merged']]) })
    expect(document.querySelector('[data-slot="goal-branches-closed"]')).toBeNull()
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    expect(row.querySelector('[data-slot="goal-branch-ref"]')!.textContent).toBe('fix/resumed')
    expect(row.querySelector('[data-slot="goal-branch-name"]')!.className).toContain('working-shimmer')
    // No visible pill: the working state is announced through the link only.
    expect(row.querySelector('[data-slot="goal-branch-working"]')!.className).toBe('sr-only')
    expect(row.querySelector('[data-slot="goal-branch-link"]')!.textContent).toContain('working')
    expect(row.querySelector('[data-slot="goal-branch-earlier-pr"]')!.textContent).toContain('7')
  })

  it('the whole card opens the task through one stretched link; its chips and buttons sit above it', () => {
    renderList([task('carded', { branch: 'fix/card', hasBranchChanges: true, prNumber: 8, lastActivityAt: at(9) })])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    const link = row.querySelector<HTMLElement>('[data-slot="goal-branch-link"]')!
    expect(link.className).toContain('after:inset-0')
    expect(row.className).toContain('relative')
    // Chips and the ⋯ menu sit beside the link, never inside it.
    expect(link.contains(row.querySelector('[data-slot="pr-chip"]'))).toBe(false)
    expect(link.contains(row.querySelector('[data-slot="goal-branch-menu"]'))).toBe(false)
    expect(link.querySelectorAll('a, button')).toHaveLength(0)
    const line = row.querySelector<HTMLElement>('[data-slot="goal-branch-pr"]')!
    expect(line.className).toContain('pointer-events-none')
    expect(line.className).toContain('z-10')
    // Only interactive pieces take clicks back; a blanket direct-child re-enable would swallow text.
    expect(line.className).not.toContain('*:pointer-events-auto')
    expect(line.className).toContain('[&_[data-slot=pr-chip]]:pointer-events-auto')
    expect(line.className).toContain('[&_button]:pointer-events-auto')
  })

  it('the branch name and queued text on the line under the title fall through to the card link', () => {
    renderList([task('queued-card', { branch: 'fix/queued-card', hasBranchChanges: true, status: 'queued', taskState: 'queued', lastActivityAt: at(9) })])
    const row = document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!
    for (const slot of ['goal-branch-ref', 'goal-branch-queued']) {
      const el = row.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!
      // Nothing on the chain up to the line re-enables pointer events for a non-interactive piece.
      for (let node: HTMLElement | null = el; node && node.dataset.slot !== 'goal-branch-pr'; node = node.parentElement) {
        expect(node.className).not.toContain('pointer-events-auto')
      }
    }
  })

  it('keeps every PR a task produced: the new one current, the merged one beside it', () => {
    const next = task('again', {
      branch: 'fix/resumed', hasBranchChanges: true, status: 'review', taskState: 'waiting_on_you', prNumber: 9, prStatus: 'ready',
      earlierPrs: [{ number: 7, status: 'merged' }], lastActivityAt: at(9),
    })
    renderList([next], undefined, { prStatuses: new Map([['alpha#9', 'ready'], ['alpha#7', 'merged']]) })
    const line = document.querySelector<HTMLElement>('[data-slot="goal-branch-pr"]')!
    expect(line.textContent).toContain('9')
    expect(line.querySelector('[data-slot="goal-branch-earlier-pr"]')!.textContent).toContain('7')
  })

  it('a wait from before the merge (or with no end recorded) folds into Closed; one that starts after the merge stays open', () => {
    const statuses = new Map([['alpha#7', 'merged']] as const)
    const waiting = { branch: 'fix/resumed', hasBranchChanges: true, status: 'review', taskState: 'waiting_on_you', prNumber: 7, prStatus: 'merged' } as const
    const stale = task('stale', { ...waiting, finishedAt: at(5), prEndedAt: at(6) })
    const unrecorded = task('unrecorded', { ...waiting, finishedAt: at(5) })
    const asking = task('asking', { ...waiting, finishedAt: at(8), prEndedAt: at(6) })
    expect(isClosedBranch(groupGoalBranches([stale])[0]!, statuses)).toBe(true)
    expect(isClosedBranch(groupGoalBranches([unrecorded])[0]!, statuses)).toBe(true)
    expect(isClosedBranch(groupGoalBranches([asking])[0]!, statuses)).toBe(false)
    // A plain `waiting` park has no finishedAt: its waitingSince dates it, as on the server.
    const parked = task('parked', { ...waiting, status: 'waiting', waitingSince: at(8), prEndedAt: at(6) })
    const parkedBefore = task('parked-before', { ...waiting, status: 'waiting', waitingSince: at(5), prEndedAt: at(6) })
    expect(isClosedBranch(groupGoalBranches([parked])[0]!, statuses)).toBe(false)
    expect(isClosedBranch(groupGoalBranches([parkedBefore])[0]!, statuses)).toBe(true)
    renderList([asking], undefined, { prStatuses: new Map(statuses) })
    expect(document.querySelector('[data-slot="goal-branch-ref"]')!.textContent).toBe('fix/resumed')
    expect(document.querySelector('[data-slot="goal-branch-earlier-pr"]')!.textContent).toContain('7')
  })

  it('folds into Closed again once the continued work settles', () => {
    const settled = task('again', { branch: 'fix/resumed', hasBranchChanges: true, status: 'done', taskState: 'done', prNumber: 7, lastActivityAt: at(9) })
    expect(isClosedBranch(groupGoalBranches([settled])[0]!, new Map([['alpha#7', 'merged']]))).toBe(true)
  })
})

describe('Propose merge beside the PR chip', () => {
  it('shows only for an open PR (drafts included), never where merges are off', () => {
    for (const status of ['open', 'ready', 'draft', 'checks-failing'] as const) expect(canProposeMerge(status, 'card')).toBe(true)
    for (const status of ['merged', 'closed', undefined] as const) expect(canProposeMerge(status, 'card')).toBe(false)
    expect(canProposeMerge('ready', 'off')).toBe(false)
    expect(canProposeMerge('ready', 'auto')).toBe(true)
    expect(canProposeMerge('ready', undefined)).toBe(true)
  })

  it('proposes the row PR under this goal and stays on the goal page', async () => {
    const onGoToMessage = vi.fn()
    renderList([
      task('open', { branch: 'cez/open', status: 'review', taskState: 'waiting_on_you', prNumber: 7, lastActivityAt: at(5) }),
      task('done', { branch: 'cez/done', status: 'review', taskState: 'waiting_on_you', prNumber: 8, lastActivityAt: at(4) }),
      task('nopr', { branch: 'cez/nopr', status: 'done', taskState: 'done', hasBranchChanges: true, lastActivityAt: at(3) }),
    ], undefined, { onGoToMessage, prStatuses: new Map([['alpha#7', 'ready'], ['alpha#8', 'merged']]) })
    const buttons = document.querySelectorAll<HTMLButtonElement>('[data-slot="goal-branch-propose-merge"]')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.closest('[data-slot="goal-branch-pr"]')!.textContent).toContain('#7')
    fireEvent.click(buttons[0]!)
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Merge card for #7 is waiting by this goal’s reply box.'))
    expect(mocks.proposeMerge).toHaveBeenCalledWith('ws', { projectId: 'alpha', number: 7, goalId: 'g1' })
    // The card docks by the reply box on its own: no jump to a chat message, no navigation.
    expect(onGoToMessage).not.toHaveBeenCalled()
    expect(routerAt).toBe('/')
  })

  it('a review task row proposes merging its PR, and a refusal speaks of merging', async () => {
    renderList([task('rev', { branch: 'cez/rev', workflow: 'review', hasBranchChanges: true, status: 'review', taskState: 'waiting_on_you', prNumber: 9 })], undefined, { prStatuses: new Map([['alpha#9', 'ready']]) })
    const button = () => document.querySelector<HTMLButtonElement>('[data-slot="goal-branch-propose-merge"]')!
    fireEvent.click(button())
    await waitFor(() => expect(mocks.proposeMerge).toHaveBeenCalledWith('ws', { projectId: 'alpha', number: 9, goalId: 'g1' }))

    mocks.proposeMerge.mockRejectedValueOnce(new Error('Synthetic refusal.'))
    fireEvent.click(button())
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Couldn’t propose merging #9: Synthetic refusal.', { tone: 'danger' }))
  })

  it('says the card comes once checks finish, and jumps to nothing meanwhile', async () => {
    const onGoToMessage = vi.fn()
    mocks.proposeMerge.mockResolvedValue({ actionId: 'hold-1', status: 'pending', waitingOnChecks: true })
    renderList([task('open', { branch: 'cez/open', status: 'review', taskState: 'waiting_on_you', prNumber: 7 })], undefined, { onGoToMessage, prStatuses: new Map([['alpha#7', 'ready']]) })
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-slot="goal-branch-propose-merge"]')!)
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Checks are still running on #7: its merge card comes once they finish.'))
    expect(onGoToMessage).not.toHaveBeenCalled()
  })

  it('hides until the goal has loaded', () => {
    mocks.goalLoading = true
    renderList([task('open', { branch: 'cez/open', status: 'review', taskState: 'waiting_on_you', prNumber: 7 })], undefined, { prStatuses: new Map([['alpha#7', 'ready']]) })
    expect(document.querySelector('[data-slot="goal-branch-propose-merge"]')).toBeNull()
  })

  it('hides where the goal turned merges off', () => {
    mocks.mergeMode = 'off'
    renderList([task('open', { branch: 'cez/open', status: 'review', taskState: 'waiting_on_you', prNumber: 7 })], undefined, { prStatuses: new Map([['alpha#7', 'ready']]) })
    expect(document.querySelector('[data-slot="goal-branch-propose-merge"]')).toBeNull()
  })
})

describe('the branch ⋯ rules (audit R7)', () => {
  const ctx = { hasMessage: true, canMove: true }
  const by = (entries: ReturnType<typeof branchMenuEntries>) => Object.fromEntries(entries.map((entry) => [entry.command, entry]))

  it('Create PR only without a PR: off while working, with no commits, or while one opens', () => {
    expect(by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'done', hasBranchChanges: true }), ctx))['create-pr']).toMatchObject({ disabled: false })
    expect(by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'running', hasBranchChanges: true }), ctx))['create-draft-pr']).toMatchObject({ disabled: true, detail: 'Still working' })
    expect(by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'done', hasBranchChanges: false }), ctx))['create-pr']).toMatchObject({ disabled: true, detail: 'No commits' })
    expect(by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'done', hasBranchChanges: true }), { ...ctx, openingPr: true }))['create-pr']).toMatchObject({ disabled: true, detail: 'Opening PR…' })
    expect(by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'done', prNumber: 3 }), ctx))['create-pr']).toBeUndefined()
  })

  it('Update branch: off once the PR ended or while working; says it fixes conflicts', () => {
    const settled = task('a', { branch: 'cez/a', status: 'review', prNumber: 3 })
    expect(by(branchMenuEntries(settled, { ...ctx, prStatus: 'merged' }))['update-branch']).toMatchObject({ disabled: true, detail: 'Merged' })
    expect(by(branchMenuEntries(settled, { ...ctx, prStatus: 'closed' }))['update-branch']).toMatchObject({ disabled: true, detail: 'Closed' })
    expect(by(branchMenuEntries(settled, { ...ctx, conflicting: true }))['update-branch']).toMatchObject({ disabled: false, detail: 'Fixes conflicts' })
    expect(by(branchMenuEntries(task('b', { branch: 'cez/b', status: 'running', prNumber: 3 }), ctx))['update-branch']).toMatchObject({ disabled: true, detail: 'Still working' })
  })

  it('Stop only while working; Archive and Delete wait for it; Go to the message needs one', () => {
    const live = by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'running' }), ctx))
    expect(live.stop).toMatchObject({ disabled: false })
    expect(live.archive).toMatchObject({ disabled: true, detail: 'Stop it first' })
    expect(live.delete).toMatchObject({ disabled: true, detail: 'Stop it first', destructive: true })
    const settled = by(branchMenuEntries(task('a', { branch: 'cez/a', status: 'done' }), { hasMessage: false, canMove: false }))
    expect(settled.stop).toBeUndefined()
    expect(settled.archive).toMatchObject({ disabled: false })
    expect(settled['go-to-message']).toMatchObject({ disabled: true })
    expect(settled.move).toBeUndefined()
    expect(settled['copy-branch']).toMatchObject({ detail: 'cez/a' })
  })

  it('Delete names the branch and keeps an open PR on GitHub', () => {
    expect(branchDeleteText({ branch: 'cez/a', prNumber: 7, prStatus: 'ready' })).toBe('Removes the task, its worktree and the branch cez/a. PR #7 stays open on GitHub. This can’t be undone.')
    expect(branchDeleteText({ branch: 'cez/a', prNumber: 7 }, 'merged')).toBe('Removes the task, its worktree and the branch cez/a. This can’t be undone.')
  })
})

describe('openGoalBranches (R5)', () => {
  it('names a live PR, a live task, and a branch with commits and no PR; never a merged or closed one', () => {
    const names = openGoalBranches([
      task('pr', { branch: 'cez/pr', status: 'review', taskState: 'waiting_on_you', prNumber: 1, lastActivityAt: at(5) }),
      task('merged', { branch: 'cez/merged', status: 'done', taskState: 'done', prNumber: 2, lastActivityAt: at(4) }),
      task('local', { branch: 'cez/local', status: 'done', taskState: 'done', hasBranchChanges: true, lastActivityAt: at(3) }),
      task('fresh', { title: 'Starting out', branch: 'cez/fresh', hasBranchChanges: false, lastActivityAt: at(2) }),
      task('landed', { branch: 'cez/landed', status: 'done', taskState: 'done', hasBranchChanges: true, landed: true, lastActivityAt: at(1) }),
    ], new Map([['alpha#2', 'merged']]))
    expect(names).toEqual(['cez/pr', 'cez/local', 'Starting out'])
  })
})

describe('branch rows after the checklist removal (regression)', () => {
  const tasks = [
    task('lead', { branch: 'cez/lead', hasBranchChanges: true, taskState: 'done', status: 'done', lastActivityAt: at(5) }),
    task('child', { branch: 'cez/child', hasBranchChanges: true, leadRunId: 'lead', title: 'Running scoped checks' }),
    task('empty', { branch: 'cez/empty', hasBranchChanges: false, taskState: 'done', status: 'done' }),
    task('unknown', { branch: 'cez/unknown', taskState: 'done', status: 'done' }),
    task('fresh', { branch: 'cez/fresh', taskState: 'in_progress' }),
    task('dirty', { branch: 'cez/dirty', hasBranchChanges: true, taskState: 'in_progress', title: 'Only uncommitted edits' }),
    task('impl', { branch: 'cez/impl', hasBranchChanges: true, prNumber: 41, taskState: 'waiting_on_you' }),
    task('review', { branch: 'cez/review', workflow: 'review-pr', hasBranchChanges: false, prNumber: 41, taskState: 'waiting_on_you' }),
  ]

  it('shows a row only for a branch with changes or a PR, folds children and reviews into their row', () => {
    const rows = groupGoalBranches(tasks)
    expect(rows.map((row) => row.task.runId).sort()).toEqual(['dirty', 'impl', 'lead'])
    expect(rows.find((row) => row.task.runId === 'lead')!.allTasks.map((t) => t.runId)).toEqual(['lead', 'child'])
    expect(rows.find((row) => row.task.runId === 'impl')!.reviews.map((t) => t.runId)).toEqual(['review'])
  })

  it('names rows by the task title and renders no empty rows', () => {
    renderList(tasks)
    const names = [...document.querySelectorAll('[data-slot="goal-branch-name"]')].map((el) => el.textContent)
    expect(names.sort()).toEqual(['Only uncommitted edits', 'Task impl', 'Task lead'])
    expect(screen.queryByText('Running scoped checks')).toBeNull()
  })
})

describe('openBranchCount (phone Branches N)', () => {
  it('counts the open rows only: no children, empty tasks or closed PRs', async () => {
    const { openBranchCount } = await import('../goal-branch-needs')
    expect(openBranchCount([
      task('lead', { branch: 'cez/lead', hasBranchChanges: true }),
      task('child', { branch: 'cez/child', hasBranchChanges: true, leadRunId: 'lead' }),
      task('empty', { branch: 'cez/empty', hasBranchChanges: false }),
      task('fresh', { branch: 'cez/fresh' }),
      task('merged', { branch: 'cez/merged', status: 'done', taskState: 'done', prNumber: 9, prStatus: 'merged' }),
    ])).toBe(1)
  })
})
