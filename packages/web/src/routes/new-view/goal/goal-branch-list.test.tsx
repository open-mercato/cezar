import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GoalTask } from './goal-data'
import { branchNeed } from './goal-branch-action'
import { GoalBranchList, groupGoalBranches } from './goal-branch-list'

const mocks = vi.hoisted(() => ({
  archive: vi.fn(),
  getRun: vi.fn(),
  getConfig: vi.fn(),
  deleteTaskRun: vi.fn(),
  send: vi.fn(),
  terminal: false,
  getRunTerminal: vi.fn(),
}))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  archiveProjectRun: mocks.archive,
  getRun: mocks.getRun,
  getConfig: mocks.getConfig,
  getRunTerminal: mocks.getRunTerminal,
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
  useAskAnswer: () => ({ mode: 'live', providerPending: false, blockedBy: undefined, reason: undefined, isPending: false, error: undefined, send: mocks.send }),
}))

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, extra: Partial<GoalTask>): GoalTask => ({
  projectId: 'alpha', runId, linkedAt: at(0), title: `Task ${runId}`, status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: at(0), createdAt: at(0), ...extra,
}) as GoalTask

beforeEach(() => {
  mocks.archive.mockReset().mockResolvedValue({})
  mocks.getRun.mockReset().mockImplementation(async (id: string) => ({ id, title: `Task ${id}`, task: `Task ${id}`, status: 'done', worktreePath: '/wt', baseBranch: 'main', steps: [] }))
  mocks.getConfig.mockReset().mockResolvedValue({})
  mocks.deleteTaskRun.mockReset().mockResolvedValue({ kind: 'deleted' })
  mocks.send.mockReset().mockResolvedValue(undefined)
  mocks.terminal = false
  mocks.getRunTerminal.mockReset().mockResolvedValue({ available: true, sessions: [] })
})
afterEach(cleanup)

const renderList = (tasks: GoalTask[], open?: string, extra: { onMove?: (task: GoalTask, target: string) => void; onClosed?: () => void } = {}) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>
      <GoalBranchList tasks={tasks} workspaceId="ws" goalId="g1" prStatuses={new Map()} open={open} otherGoals={[{ id: 'g2', title: 'Checkout polish' }]} {...extra} />
    </MemoryRouter>
  </QueryClientProvider>,
)
const openMenu = (row: HTMLElement) => {
  fireEvent.pointerDown(row.querySelector('[data-slot="goal-branch-menu"]')!, { button: 0, ctrlKey: false })
  return screen.findByRole('menu')
}

describe('GoalBranchList (item-879fef)', () => {
  it('dots a branch whose terminal runs a command, read from its own project (item-7bc3d4)', async () => {
    mocks.terminal = true
    mocks.getRunTerminal.mockImplementation(async (runId: string) => ({
      available: true,
      sessions: runId === 'dev' ? [{ id: 't', runId, exitCode: null, label: 'yarn dev', busy: true }] : [{ id: 't', runId, exitCode: null, label: 'Terminal 1', busy: false }],
    }))
    renderList([task('dev', { branch: 'cez/dev', projectId: 'beta' }), task('quiet', { branch: 'cez/quiet' })])
    await waitFor(() => expect(document.querySelectorAll('[data-slot="goal-branch-terminal-dot"]')).toHaveLength(1))
    const rows = document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')
    const dotted = [...rows].find((row) => row.querySelector('[data-slot="goal-branch-terminal-dot"]'))!
    expect(dotted.textContent).toContain('Task dev')
    expect(mocks.getRunTerminal).toHaveBeenCalledWith('dev', 'beta')
  })

  it('reads no terminal where the host has none', () => {
    renderList([task('dev', { branch: 'cez/dev' })])
    expect(mocks.getRunTerminal).not.toHaveBeenCalled()
  })

  it('lists one row per task branch, newest first; the PR on its own line; no line counts', () => {
    renderList([
      task('old', { branch: 'cez/old', lastActivityAt: at(1) }),
      task('review', {}),
      task('shelved', { branch: 'cez/shelved', archived: true, lastActivityAt: at(9) }),
      task('untitled', { branch: 'cez/untitled', title: '', lastActivityAt: at(3) }),
      task('new', { branch: 'cez/new', lastActivityAt: at(5), prNumber: 12, prUrl: 'https://github.com/o/r/pull/12' }),
    ], 'alpha/new')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    // One name per branch: the task's title, the git branch only when there is no title. Archived ones are put away.
    expect(rows.map((row) => row.querySelector('[data-slot="goal-branch-name"]')!.textContent)).toEqual(['Task new', 'cez/untitled', 'Task old'])
    expect(document.querySelector('[data-slot="goal-branches"] [data-slot="task-state-dot"], [data-slot="goal-branches"] svg.lucide-git-branch')).toBeNull()
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/alpha/new')
    expect(rows[0]!.hasAttribute('data-selected')).toBe(true)
    // The PR pill sits under the title, outside the row's link; a row without a PR has no second line.
    const pr = rows[0]!.querySelector('[data-slot="goal-branch-pr"]')!
    expect(pr.textContent).toContain('#12')
    expect(rows[0]!.querySelector('[data-slot="goal-branch-link"]')!.contains(pr)).toBe(false)
    expect(rows[1]!.querySelector('[data-slot="goal-branch-pr"]')).toBeNull()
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
              task('nopr', { branch: 'cez/nopr', status: 'done', taskState: 'done', lastActivityAt: at(4) }),
              task('live', { branch: 'cez/live', lastActivityAt: at(3) }),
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
    await waitFor(() => expect(rows[1]!.querySelector('[data-slot="goal-branch-action"]')?.textContent).toBe('Create PR'))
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

  it('says so when the goal has no branch yet', () => {
    renderList([task('review', {})])
    expect(document.querySelector('[data-slot="goal-branches-empty"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-branch-row"]')).toBeNull()
  })

  it('a running task’s ⋯: git steps go to its agent; Archive and Delete wait for it to stop', async () => {
    renderList([task('live', { branch: 'cez/live' })])
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    const archive = within(menu).getByRole('menuitem', { name: /Archive/ })
    expect(archive.getAttribute('aria-disabled')).toBe('true')
    expect(archive.textContent).toContain('Stop the task first')
    expect(within(menu).getByRole('menuitem', { name: /Delete/ }).getAttribute('aria-disabled')).toBe('true')
    const update = await within(menu).findByRole('menuitem', { name: /Update branch/ })
    await waitFor(() => expect(update.getAttribute('aria-disabled')).toBeNull())
    fireEvent.click(update)
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1))
    expect(mocks.send.mock.calls[0]![0]).toMatch(/main/)
    // The run is read by the row's own project.
    expect(mocks.getRun).toHaveBeenCalledWith('live', expect.anything(), 'alpha')
  })

  it('a finished task archives by its own project and leaves the open branch', async () => {
    const onClosed = vi.fn()
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done' })], 'alpha/done', { onClosed })
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Archive/ }))
    await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith('alpha', 'done', true, 'sidebar'))
    await waitFor(() => expect(onClosed).toHaveBeenCalledTimes(1))
  })

  it('Delete asks first, with the task page’s own confirmation', async () => {
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done' })])
    const menu = await openMenu(document.querySelector<HTMLElement>('[data-slot="goal-branch-row"]')!)
    fireEvent.click(within(menu).getByRole('menuitem', { name: /Delete/ }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete this task?' })
    expect(mocks.deleteTaskRun).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: /Delete/ }))
    await waitFor(() => expect(mocks.deleteTaskRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'done' }), 'alpha'))
  })

  it('Move to another goal hands the row’s task over', async () => {
    const onMove = vi.fn()
    renderList([task('done', { branch: 'cez/done', status: 'done', taskState: 'done' })], undefined, { onMove })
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
    // Opening a folded review task keeps its PR row highlighted.
    expect(rows[0]!.hasAttribute('data-selected')).toBe(true)
    const reviewLink = rows[0]!.querySelector<HTMLAnchorElement>('[data-slot="goal-branch-review"]')!
    expect(reviewLink.textContent).toBe('2 reviews')
    expect(reviewLink.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/alpha/rev-2')
  })

  it('surfaces live or waiting review status on the PR row', () => {
    renderList([
      task('impl-a', { title: 'Add retry backoff', branch: 'cez/a', hasBranchChanges: true, prNumber: 11, status: 'done', taskState: 'done', lastActivityAt: at(5) }),
      task('rev-a', { title: 'Review PR 11', workflow: 'review-pr', branch: 'cez/ra', hasBranchChanges: false, prNumber: 11, status: 'waiting', taskState: 'waiting_on_you', lastActivityAt: at(6) }),
      task('impl-b', { title: 'Add rate limiter', branch: 'cez/b', hasBranchChanges: true, prNumber: 12, status: 'done', taskState: 'done', lastActivityAt: at(3) }),
      task('rev-b', { title: 'Review PR 12', workflow: 'review-pr', branch: 'cez/rb', hasBranchChanges: false, prNumber: 12, status: 'running', taskState: 'in_progress', lastActivityAt: at(4) }),
    ])
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.querySelector('[data-slot="goal-branch-review"]')!.textContent).toBe('Review ready')
    expect(rows[1]!.querySelector('[data-slot="goal-branch-review"]')!.textContent).toBe('Reviewing')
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

  it('keeps dispatched children of this goal and excludes non-child viaItem tasks', () => {
    const grouped = groupGoalBranches([
      task('lead', { title: 'Main branch', branch: 'cez/lead', hasBranchChanges: true, lastActivityAt: at(4) }),
      task('child', { title: 'Dispatched child', branch: 'cez/child', hasBranchChanges: true, viaItem: true, leadRunId: 'lead', lastActivityAt: at(3) }),
      task('unfiled-link', { title: 'Unfiled task', branch: 'cez/unfiled', hasBranchChanges: true, viaItem: true, lastActivityAt: at(2) }),
    ])
    expect(grouped.map((row) => row.task.runId)).toEqual(['lead', 'child'])
  })
})
