import { resetScheduledTasksGate } from '@/lib/scheduled-tasks-gate'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate as useRouterNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { GlobalEventsProvider } from '@/api/global-events'
import { queryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { ProcessUsage, RunRecord } from '@open-mercato/cezar-api-client'
import { ListViewProvider } from '@/components/list-view'
import { RepoBaseContext, TaskQuickListContainer } from '@/components/task-quick-list'
import { TasksOverview, TasksOverviewRoute } from '@/routes/tasks-overview'
import { resetPendingMessages, trackPendingSend } from '@/routes/task-thread/pending-messages'

/** A sign-in park: the wait that still needs the user (a turn-end park is off, `isOffPark`). */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: '2026-07-14T05:00:00.000Z' }


const NOW = Date.parse('2026-07-14T12:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

let seq = 0

function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'default',
    task: `task ${seq}`,
    status: 'done',
    createdAt: ago(60_000),
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

/** Where the router currently is — the probe row-click and don't-hijack assertions read. */
function LocationProbe() {
  const { pathname } = useLocation()
  return <output data-testid="location">{pathname}</output>
}

function renderOverview(props: Partial<ComponentProps<typeof TasksOverview>> = {}) {
  const onViewChange = props.onViewChange ?? vi.fn()
  const onArchiveFinished = props.onArchiveFinished ?? vi.fn()
  const onMarkAllRead = props.onMarkAllRead ?? vi.fn()
  const onRename = props.onRename ?? vi.fn()
  const utils = render(
    <MemoryRouter initialEntries={['/']}>
      <LocationProbe />
      <Routes>
        <Route
          path="/"
          element={
            <TasksOverview
              runs={[]}
              view="active"
              now={NOW}
              // Every column open, so the cell assertions below read the whole row; the Mem
              // default (folded) has its own test.
              expandedColumns={{ branch: true, memory: true }}
              {...props}
              onViewChange={onViewChange}
              onArchiveFinished={onArchiveFinished}
              onMarkAllRead={onMarkAllRead}
              onRename={onRename}
            />
          }
        />
        {/* Row clicks land here; the probe above says where we ended up. */}
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>
  )
  return { ...utils, onViewChange, onArchiveFinished, onMarkAllRead, onRename }
}

const location = () => screen.getByTestId('location').textContent
const tableRow = (id: string) => document.querySelector(`[data-slot="task-table-row"][data-run-id="${id}"]`)
const card = (id: string) => document.querySelector(`[data-slot="task-card"][data-run-id="${id}"]`)
const cellsOf = (id: string): string[] => [...(tableRow(id)?.querySelectorAll('td') ?? [])].map((td) => td.textContent ?? '')

afterEach(cleanup)

describe('TasksOverview — the branch cell', () => {
  it('shows a skeleton while a started isolated run has no branch yet, a dash otherwise', () => {
    renderOverview({
      runs: [
        run({ id: 'forking', status: 'running' }),
        run({ id: 'queued', status: 'queued' }),
        run({ id: 'inplace', status: 'running', worktree: false }),
        run({ id: 'named', status: 'running', branch: 'feature/fix-login' }),
      ],
    })
    const cell = (id: string) => tableRow(id)?.querySelector('td[data-column-id="branch"]')
    expect(cell('forking')?.querySelector('[data-slot="branch-skeleton"]')).not.toBeNull()
    expect(cell('queued')?.querySelector('[data-slot="branch-skeleton"]')).toBeNull()
    expect(cell('queued')?.textContent).toBe('—')
    expect(cell('inplace')?.querySelector('[data-slot="branch-skeleton"]')).toBeNull()
    expect(cell('named')?.textContent).toBe('feature/fix-login')
  })
})

describe('TasksOverview — sorting', () => {
  it('pre-selects the Status facet a link names (the bottom bar\'s quick actions)', () => {
    renderOverview({
      initialStatuses: ['review'],
      runs: [run({ id: 'a', status: 'review' }), run({ id: 'b', status: 'failed' }), run({ id: 'c', status: 'review' })],
    })
    expect([...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) => row.getAttribute('data-run-id')).sort()).toEqual(['a', 'c'])
  })

  it('sorts by recent activity by default, and by creation (Created) from the toolbar', () => {
    renderOverview({
      runs: [
        run({ id: 'new-idle', createdAt: ago(3_600_000), finishedAt: ago(3_000_000) }),
        // Created a week ago, finished a minute ago.
        run({ id: 'old-busy', status: 'failed', createdAt: ago(7 * 86_400_000), finishedAt: ago(60_000) }),
      ],
    })
    const ids = () =>
      [...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) => row.getAttribute('data-run-id'))
    const timeHeader = () => document.querySelector('th[data-column-id="started"]')?.textContent
    const timeCell = (id: string) => tableRow(id)?.querySelector('td[data-column-id="started"]')?.textContent

    const sortBy = within(document.querySelector('[data-slot="sort-by"]') as HTMLElement)
    expect(sortBy.getByRole('button', { name: 'Recent' }).getAttribute('aria-pressed')).toBe('true')
    expect(ids()).toEqual(['old-busy', 'new-idle'])
    expect(timeHeader()).toContain('Updated')
    expect(timeCell('old-busy')).toBe('1m')

    fireEvent.click(sortBy.getByRole('button', { name: 'Created' }))

    expect(ids()).toEqual(['new-idle', 'old-busy'])
    expect(timeHeader()).toContain('Created')
    expect(timeCell('old-busy')).toBe('7d')
  })
})

describe('TasksOverview — the table reads in time order', () => {
  // The review's repro: a status-ranked Recent put a running task above newer finished ones, so
  // the Updated column jumped around. Pins stay on top; below them, time alone decides.
  const mixed = () => [
    run({ id: 'pinned-old', pinned: true, createdAt: ago(9 * 86_400_000), finishedAt: ago(5 * 86_400_000) }),
    run({ id: 'running', status: 'running', createdAt: ago(3 * 3_600_000), startedAt: ago(3 * 3_600_000) }),
    run({ id: 'done-now', createdAt: ago(2 * 86_400_000), finishedAt: ago(60_000) }),
    run({ id: 'waiting', status: 'waiting', parked: SIGN_IN, createdAt: ago(30 * 60_000), startedAt: ago(30 * 60_000) }),
    run({ id: 'failed-old', status: 'failed', createdAt: ago(86_400_000), finishedAt: ago(6 * 3_600_000) }),
  ]
  const ids = () =>
    [...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) => row.getAttribute('data-run-id'))

  it('Recent: pins first, then newest activity — not needs-you or running first', () => {
    renderOverview({ runs: mixed() })
    expect(ids()).toEqual(['pinned-old', 'done-now', 'waiting', 'running', 'failed-old'])
  })

  it('Created: pins first, then newest creation', () => {
    renderOverview({ runs: mixed() })
    fireEvent.click(
      within(document.querySelector('[data-slot="sort-by"]') as HTMLElement).getByRole('button', { name: 'Created' }),
    )
    expect(ids()).toEqual(['pinned-old', 'waiting', 'running', 'failed-old', 'done-now'])
  })
})

describe('TasksOverview — the table', () => {
  it('starts with Branch folded while keeping fixed columns and an in-place restore control', () => {
    const onToggleColumn = vi.fn()
    renderOverview({
      expandedColumns: {},
      onToggleColumn,
      runs: [run({ id: 'fresh', branch: 'feat/fresh-workspace' })],
    })

    const branchHeader = document.querySelector<HTMLElement>('th[data-column-id="branch"]')
    expect(branchHeader?.getAttribute('data-folded')).toBe('true')
    const restore = within(branchHeader as HTMLElement).getByRole('button', {
      name: 'Expand Branch column',
      pressed: false,
    })
    expect(restore.tagName).toBe('BUTTON')
    fireEvent.click(restore)
    expect(onToggleColumn).toHaveBeenCalledWith('branch')
    expect(location()).toBe('/')

    expect(tableRow('fresh')?.querySelector('td[data-column-id="branch"]')?.textContent).toBe('')
    expect(tableRow('fresh')?.querySelector('td[data-column-id="branch"]')?.getAttribute('aria-hidden')).toBe(
      'true',
    )
    expect(document.querySelector('col[data-column-id="branch"]')?.getAttribute('style')).toContain('42px')
    expect(document.querySelector('th[data-column-id="status"] button')).toBeNull()
    expect(document.querySelector('th[data-column-id="task"] button')).toBeNull()
    expect(document.querySelector('[data-slot="tasks-table"] table')?.className).not.toContain('min-w-[1040px]')
    // The floor follows the folded state: Branch folded (42px) is what the default already has.
    expect(document.querySelector<HTMLElement>('[data-slot="tasks-table"] table')?.style.minWidth).toMatch(/^\d+px$/)
  })

  it('floors the fixed table at the Task column minimum instead of collapsing titles to 0px', () => {
    renderOverview({ runs: [run({ id: 'narrow' })] })
    const table = document.querySelector<HTMLElement>('[data-slot="tasks-table"] table')!
    const fixed = [...table.querySelectorAll<HTMLElement>('col')]
      .filter((col) => col.dataset.columnId !== 'task')
      .reduce((sum, col) => sum + Number.parseFloat(col.style.width), 0)
    expect(Number.parseFloat(table.style.minWidth)).toBe(fixed + 220)
    // The wrapper scrolls the table sideways rather than squeezing it.
    expect(table.parentElement?.closest('[data-slot="tasks-table"]')?.className).toContain('overflow-x-auto')
  })

  it('disables optional headers while workspace column state is loading', () => {
    const onToggleColumn = vi.fn()
    renderOverview({
      columnsPending: true,
      onToggleColumn,
      runs: [run({ id: 'pending-columns' })],
    })

    const branch = screen.getByRole('button', { name: 'Fold Branch column', pressed: true })
    expect((branch as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(branch)
    expect(onToggleColumn).not.toHaveBeenCalled()
  })

  it('renders one row per run, in the sidebar order (needs-you first, then recency)', () => {
    renderOverview({
      runs: [
        run({ id: 'done1', title: 'Old done', createdAt: ago(3 * 3_600_000) }),
        run({ id: 'rev1', title: 'Needs review', status: 'review' }),
        run({ id: 'run1', title: 'Running now', status: 'running' }),
      ],
    })
    const ids = [...document.querySelectorAll('[data-slot="task-table-row"]')].map((el) =>
      el.getAttribute('data-run-id')
    )
    expect(ids).toEqual(['rev1', 'run1', 'done1'])
  })

  it('says the run status through the canonical task-state pill', () => {
    renderOverview({
      runs: [
        run({ id: 'w', status: 'waiting', parked: SIGN_IN }),
        run({ id: 'v', status: 'review' }),
        run({ id: 'd', status: 'done' }),
        run({ id: 'f', status: 'failed' }),
      ],
    })
    const pillOf = (id: string) => tableRow(id)?.querySelector('[data-slot="pill"]')
    expect(pillOf('w')?.textContent).toBe('Waiting on you')
    expect(pillOf('v')?.textContent).toBe('Waiting on you')
    expect(pillOf('f')?.textContent).toBe('Failed')
    expect(pillOf('w')?.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('waiting_on_you')
    // The pill already says the word, so its dot is decorative — said once to assistive tech.
    expect(pillOf('w')?.querySelector('[data-slot="task-state-dot"]')?.getAttribute('aria-hidden')).toBe('true')
    // The status grammar (spec: attention-first cockpit, Proposal 7): a finished row wears its
    // dot and no word — the word only where the state is still open.
    expect(pillOf('d')).toBeNull()
    const quiet = tableRow('d')?.querySelector('[data-slot="status-quiet"]')
    expect(quiet?.textContent).toBe('')
    expect(quiet?.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('done')
    expect(quiet?.querySelector('[data-slot="task-state-dot"]')?.getAttribute('aria-label')).toBe('Done')
  })

  it('shows a usage-limit wait as in progress with its time, not as a red failure', () => {
    // The record is `failed`, but the task has an appointment (spec
    // 2026-08-03-auto-resume-after-usage-limit): the canonical rule calls it in progress, and the
    // pill carries the instant the way a queued row carries its position.
    renderOverview({
      runs: [
        run({ id: 'sched', status: 'failed', autoResumeAt: new Date(NOW + 45 * 60_000).toISOString() }),
        run({ id: 'broke', status: 'failed' }),
      ],
    })
    const pillOf = (id: string) => tableRow(id)?.querySelector('[data-slot="pill"]')
    expect(pillOf('sched')?.textContent).toContain('In progress')
    // The time itself, locale-formatted — assert it is there rather than its spelling.
    expect(pillOf('sched')?.querySelector('.tabular-nums')?.textContent).toMatch(/\d{1,2}[:.]\d{2}/)
    expect(pillOf('sched')?.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('in_progress')
    // …and an ordinary failure is untouched.
    expect(pillOf('broke')?.textContent).toBe('Failed')
    expect(pillOf('broke')?.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('failed')
  })

  it('shows a queued issue reference before the agent starts', () => {
    renderOverview({
      runs: [
        run({
          id: 'queued-issue',
          status: 'queued',
          issueNumber: 554,
          referencedIssueUrl: 'https://github.com/open-mercato/cezar/issues/554',
        }),
      ],
    })
    const chip = tableRow('queued-issue')?.querySelector('[data-slot="issue-chip"]')
    expect(chip?.textContent).toBe('Issue #554')
    expect(chip?.getAttribute('href')).toBe('https://github.com/open-mercato/cezar/issues/554')
  })

  it('fills the columns with the run facts, and honest dashes where no fact exists', () => {
    renderOverview({
      runs: [
        run({
          id: 'full',
          title: 'Structured changes endpoint',
          status: 'review',
          workflow: 'feat',
          branch: 'cez/8f31ab02',
          diffStat: { adds: 128, dels: 14, files: 6 },
          tokensUsed: 184_700,
          inputTokens: 184_700,
          outputTokens: 2_400,
          costUsd: 0.31,
          pullRequestUrl: 'https://github.com/o/r/pull/402',
          createdAt: ago(40 * 60_000),
          startedAt: ago(12 * 60_000),
        }),
        run({ id: 'bare', title: 'Bare minimum', status: 'waiting', parked: SIGN_IN, createdAt: ago(26 * 60_000) }),
      ],
    })

    // Status | Task | Workflow | Branch | ± | PR | IN/OUT | Cost | Plan limit (folded) | CPU | Mem | Started
    expect(cellsOf('full')).toEqual([
      'Waiting on you',
      'Structured changes endpoint',
      'feat',
      'cez/8f31ab02',
      '+128 −14', // the ± column (R2 #389) — adds and dels, the mockup's pair
      '#402',
      '184.7k / 2.4k',
      '$0.31',
      '', // Plan limit: optional, folded by default
      '—', // no live sample, CPU has no persisted peak
      '—',
      '12m',
    ])
    // No branch, no PR, no diff recorded, no cost yet — dashes, not zeros (a pre-R2 record has
    // no diffStat, and `+0 −0` would claim a measurement that never happened). Started falls
    // back to createdAt.
    expect(cellsOf('bare')).toEqual(['Waiting on you', 'Bare minimum', 'default', '—', '—', '—', '— / —', '—', '', '—', '—', '26m'])
    // The pair is two colored halves, not one string — green adds, red dels (design tokens).
    const diff = tableRow('full')?.querySelector('[data-slot="diff-stat"]')
    expect(diff?.querySelector('.text-success')?.textContent).toBe('+128')
    expect(diff?.querySelector('.text-danger')?.textContent).toBe('−14')
    expect(diff?.getAttribute('title')).toBe('+128 −14 across 6 files')
    // Nothing was narrowed here, so nothing claims it was (#751).
    expect(diff?.getAttribute('data-repointed')).toBeNull()
  })

  it('annotates the ± column when the stat was measured on a repointed worktree (#751)', () => {
    renderOverview({
      runs: [
        run({
          id: 'reviewer',
          title: 'Review PR 694',
          status: 'review',
          branch: 'cez/d8ff6490',
          diffStat: { adds: 1, dels: 0, files: 1, repointed: true },
          createdAt: ago(20 * 60_000),
        }),
      ],
    })

    const diff = tableRow('reviewer')?.querySelector('[data-slot="diff-stat"]')
    // The numbers stay the numbers — the column still reads as a diff pair.
    expect(diff?.textContent).toBe('+1 −0')
    expect(diff?.getAttribute('data-repointed')).toBe('true')
    expect(diff?.getAttribute('title')).toBe(
      "+1 −0 across 1 file — measured against another branch checked out in this task's worktree, as this task found it"
    )
  })

  it('removes token/cost headers and cells while preserving table and queue semantics', () => {
    renderOverview({
      showTokens: false,
      showCost: false,
      runs: [
        run({ id: 'hidden', title: 'Hidden metrics', tokensUsed: 184_700, costUsd: 0.31 }),
        run({ id: 'queued-hidden', status: 'queued', tokensUsed: 12_000, costUsd: 0.02 }),
      ],
    })

    const headers = [...document.querySelectorAll('[data-slot="tasks-table"] th')].map(
      (cell) => cell.textContent,
    )
    expect(headers).toEqual(['Status', 'Task', 'Workflow', 'Branch', '±', 'Ref', '', 'CPU', 'Mem', 'Updated'])
    expect(cellsOf('hidden')).toEqual([
      '', // done: a dot, no word (Proposal 7)
      'Hidden metricsDone', // + the link's hidden aria-describedby state
      'default',
      '—',
      '—',
      '—',
      '', // Plan limit, folded
      '—',
      '—',
      '1m',
    ])

    const queued = tableRow('queued-hidden') as HTMLElement
    expect(queued.querySelectorAll('td')).toHaveLength(9)
    expect(queued.querySelector('[data-slot="queue-note"]')?.getAttribute('colspan')).toBe('2')
    expect(queued.textContent).not.toContain('12.0k')
    expect(queued.textContent).not.toContain('$0.02')
  })

  it('keeps headers and normal/queued rows logically aligned when several columns are folded', () => {
    renderOverview({
      expandedColumns: { branch: false, workflow: false, cpu: false, memory: false },
      runs: [
        run({ id: 'aligned', branch: 'feat/aligned' }),
        run({ id: 'aligned-queue', status: 'queued', branch: 'feat/queued' }),
      ],
    })

    const headerIds = [...document.querySelectorAll('[data-slot="tasks-table"] th')].map((header) =>
      header.getAttribute('data-column-id'),
    )
    const logicalRowIds = (id: string) =>
      [...(tableRow(id)?.querySelectorAll('td') ?? [])].flatMap((cell) =>
        cell.getAttribute('data-column-id') === 'cpu-memory'
          ? ['cpu', 'memory']
          : [cell.getAttribute('data-column-id')],
      )

    expect(logicalRowIds('aligned')).toEqual(headerIds)
    expect(logicalRowIds('aligned-queue')).toEqual(headerIds)
    // Both live columns folded, so the queued row folds with everyone else — no spanning note.
    expect(tableRow('aligned-queue')?.querySelector('[data-slot="queue-note"]')).toBeNull()
    expect(document.querySelector('th[data-column-id="cpu"]')?.getAttribute('data-folded')).toBe('true')
    expect(document.querySelector('th[data-column-id="memory"]')?.getAttribute('data-folded')).toBe('true')
  })

  it('uses action-oriented names and pressed state on every optional header', () => {
    renderOverview({
      expandedColumns: { workflow: false, branch: true },
      runs: [run({ id: 'accessible' })],
    })

    expect(screen.getByRole('button', { name: 'Expand Workflow column', pressed: false })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Fold Branch column', pressed: true })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Fold CPU column', pressed: true })).not.toBeNull()
    expect(document.querySelectorAll('[data-slot="tasks-table"] thead button')).toHaveLength(10)
    expect(document.querySelector('th[data-column-id="status"]')?.textContent).toBe('Status')
    expect(document.querySelector('th[data-column-id="task"]')?.textContent).toBe('Task')
  })

  it('does not render capability-hidden columns or disturb their saved choices', () => {
    const expandedColumns = { tokens: false, cost: false, branch: true } as const
    renderOverview({
      expandedColumns,
      showTokens: false,
      showCost: false,
      runs: [run({ id: 'capability-hidden', inputTokens: 123, costUsd: 0.42 })],
    })

    expect(document.querySelector('th[data-column-id="tokens"]')).toBeNull()
    expect(document.querySelector('th[data-column-id="cost"]')).toBeNull()
    expect(tableRow('capability-hidden')?.querySelector('td[data-column-id="tokens"]')).toBeNull()
    expect(tableRow('capability-hidden')?.querySelector('td[data-column-id="cost"]')).toBeNull()
    expect(expandedColumns).toEqual({ tokens: false, cost: false, branch: true })
  })

  it('reuses the same folded state for archived rows and filtered results', () => {
    renderOverview({
      view: 'archived',
      expandedColumns: { workflow: false, branch: false },
      runs: [run({ id: 'archived-folded', archived: true, title: 'Needle task', workflow: 'autofix' })],
    })

    expect(screen.getByRole('button', { name: 'Expand Workflow column', pressed: false })).not.toBeNull()
    expect(tableRow('archived-folded')?.querySelector('td[data-column-id="workflow"]')?.textContent).toBe('')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), { target: { value: 'needle' } })
    expect(tableRow('archived-folded')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Expand Workflow column', pressed: false })).not.toBeNull()
  })

  it.each([
    { name: 'both visible', showTokens: true, showCost: true, headers: ['IN / OUT', 'Cost'], tokens: true, cost: true },
    { name: 'tokens only', showTokens: true, showCost: false, headers: ['IN / OUT'], tokens: true, cost: false },
    { name: 'cost only', showTokens: false, showCost: true, headers: ['Cost'], tokens: false, cost: true },
    { name: 'both hidden', showTokens: false, showCost: false, headers: [], tokens: false, cost: false },
  ])('keeps desktop and mobile metrics independent when $name', ({ showTokens, showCost, headers, tokens, cost }) => {
    renderOverview({
      showTokens,
      showCost,
      runs: [
        run({
          id: 'visibility',
          branch: 'cez/visibility',
          inputTokens: 184_700,
          outputTokens: 2_400,
          costUsd: 0.31,
        }),
      ],
    })

    const allHeaders = [...document.querySelectorAll('[data-slot="tasks-table"] th')].map(
      (cell) => cell.textContent,
    )
    expect(allHeaders.filter((header) => header === 'IN / OUT' || header === 'Cost')).toEqual(headers)
    const rowText = tableRow('visibility')?.textContent ?? ''
    const cardText = card('visibility')?.textContent ?? ''
    expect(rowText.includes('184.7k / 2.4k')).toBe(tokens)
    expect(cardText.includes('IN 184.7k · OUT 2.4k')).toBe(tokens)
    expect(rowText.includes('$0.31')).toBe(cost)
    expect(cardText.includes('$0.31')).toBe(cost)
  })

  it('shows the auto-summary title once a turn produced one, falling back to the raw title', () => {
    renderOverview({
      runs: [
        run({
          id: 'sum',
          title: 'fix the login bug plz',
          titleSummary: 'Catch AuthError in the login handler',
        }),
        run({ id: 'raw', title: 'fix the search crash' }),
      ],
    })
    // The displayed name, the link's accessible name and the truncation tooltip all agree.
    const link = within(tableRow('sum') as HTMLElement).getByRole('link', {
      name: 'Catch AuthError in the login handler',
    })
    expect(link.getAttribute('title')).toBe('Catch AuthError in the login handler')
    expect(tableRow('sum')?.textContent).not.toContain('fix the login bug plz')
    expect(
      within(tableRow('raw') as HTMLElement).getByRole('link', { name: 'fix the search crash' })
    ).not.toBeNull()
  })

  it('links the PR chip out without hijacking it, while a row click opens the task', () => {
    renderOverview({
      runs: [run({ id: 'pr1', title: 'Has a PR', status: 'review', pullRequestUrl: 'https://github.com/o/r/pull/7' })],
    })

    const chip = within(tableRow('pr1') as HTMLElement).getByRole('link', {
      name: 'Open the pull request for Has a PR',
    })
    expect(chip.getAttribute('href')).toBe('https://github.com/o/r/pull/7')
    expect(chip.getAttribute('target')).toBe('_blank')
    expect(chip.getAttribute('rel')).toBe('noopener noreferrer')

    // Clicking the chip must not also trigger the row's SPA navigation.
    const stopJsdomNav = (event: Event) => event.preventDefault()
    document.addEventListener('click', stopJsdomNav)
    fireEvent.click(chip)
    document.removeEventListener('click', stopJsdomNav)
    expect(location()).toBe('/')

    fireEvent.click(tableRow('pr1') as HTMLElement)
    expect(location()).toBe('/tasks/pr1')
  })

  it('gives the title a real link, so keyboards and middle-clicks work too', () => {
    renderOverview({ runs: [run({ id: 'k1', title: 'Keyboard reachable' })] })
    expect(
      within(tableRow('k1') as HTMLElement).getByRole('link', { name: 'Keyboard reachable' }).getAttribute('href')
    ).toBe('/tasks/k1')
  })

  it('shows a queued run its place in the queue, spanning the live columns', () => {
    renderOverview({
      runs: [
        run({ id: 'q1', status: 'queued', createdAt: ago(120_000) }),
        run({ id: 'q2', status: 'queued', createdAt: ago(60_000) }),
      ],
    })
    const note = tableRow('q2')?.querySelector('[data-slot="queue-note"]')
    expect(note?.textContent).toBe('#2 in queue')
    expect(note?.getAttribute('colspan')).toBe('2')
    // The note replaces the CPU/Mem cells — a queued run has no process to measure.
    expect(tableRow('q2')?.querySelectorAll('[data-usage]')).toHaveLength(0)
    expect(tableRow('q1')?.querySelector('[data-slot="queue-note"]')?.textContent).toBe('#1 in queue')
  })

  it('lets the fold win over the queue note when both live columns are folded', () => {
    renderOverview({
      expandedColumns: { cpu: false, memory: false },
      runs: [run({ id: 'q1', status: 'queued' })],
    })

    const row = tableRow('q1') as HTMLElement
    // The note's nowrap text would prise both 42px columns back open on an auto-layout table.
    expect(row.querySelector('[data-slot="queue-note"]')).toBeNull()
    expect(row.querySelector('td[data-column-id="cpu"]')?.getAttribute('data-folded')).toBe('true')
    expect(row.querySelector('td[data-column-id="memory"]')?.getAttribute('data-folded')).toBe('true')
    expect(row.textContent).not.toContain('in queue')
  })

  it.each([
    ['CPU', { cpu: true, memory: false }],
    ['Mem', { cpu: false, memory: true }],
  ])('still shows the queue note while %s is expanded to carry it', (_label, expandedColumns) => {
    renderOverview({ expandedColumns, runs: [run({ id: 'q1', status: 'queued' })] })

    const note = tableRow('q1')?.querySelector('[data-slot="queue-note"]')
    expect(note?.textContent).toBe('#1 in queue')
    expect(note?.getAttribute('colspan')).toBe('2')
  })

  it('keeps queue numbers stable under search — the engine does not care what you typed', () => {
    renderOverview({
      runs: [
        run({ id: 'q1', title: 'Alpha', status: 'queued', createdAt: ago(120_000) }),
        run({ id: 'q2', title: 'Beta', status: 'queued', createdAt: ago(60_000) }),
      ],
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), { target: { value: 'beta' } })
    expect(tableRow('q1')).toBeNull()
    expect(tableRow('q2')?.querySelector('[data-slot="queue-note"]')?.textContent).toBe('#2 in queue')
  })
})

describe('TasksOverview — inline rename from the table (spec step 15)', () => {
  const pencilOf = (id: string) =>
    within(tableRow(id) as HTMLElement).getByRole('button', { name: 'Rename task' })
  const openEditor = (id: string) => {
    fireEvent.click(pencilOf(id))
    return within(tableRow(id) as HTMLElement).getByLabelText('Task title') as HTMLInputElement
  }

  it('flips the Task cell into an input seeded with the DISPLAYED title, and Enter commits the trim', () => {
    const { onRename } = renderOverview({
      runs: [run({ id: 'e1', title: 'raw prompt text', titleSummary: 'Displayed summary' })],
    })
    const input = openEditor('e1')
    expect(input.value).toBe('Displayed summary') // never the raw title behind the summary

    fireEvent.change(input, { target: { value: '  Renamed from the table  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    // Enter is typically followed by the blur of the unmounting input — one commit, not two.
    fireEvent.blur(input)

    expect(onRename).toHaveBeenCalledTimes(1)
    expect(onRename).toHaveBeenCalledWith('e1', 'Renamed from the table')
    // Back to the resting cell immediately — the edit UI does not wait for the server.
    expect(within(tableRow('e1') as HTMLElement).queryByLabelText('Task title')).toBeNull()
  })

  it('blur commits like Enter', () => {
    const { onRename } = renderOverview({ runs: [run({ id: 'e2', title: 'Before' })] })
    const input = openEditor('e2')
    fireEvent.change(input, { target: { value: 'After blur' } })
    fireEvent.blur(input)
    expect(onRename).toHaveBeenCalledWith('e2', 'After blur')
  })

  it('Escape abandons the draft — nothing reported, the old title stays', () => {
    const { onRename } = renderOverview({ runs: [run({ id: 'e3', title: 'Keep me' })] })
    const input = openEditor('e3')
    fireEvent.change(input, { target: { value: 'Never sent' } })
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(onRename).not.toHaveBeenCalled()
    expect(within(tableRow('e3') as HTMLElement).getByRole('link', { name: 'Keep me' })).not.toBeNull()
  })

  it('an unchanged or emptied draft is not worth a request', () => {
    const { onRename } = renderOverview({ runs: [run({ id: 'e4', title: 'Same' })] })
    for (const value of ['Same', '   ']) {
      const input = openEditor('e4')
      fireEvent.change(input, { target: { value } })
      fireEvent.keyDown(input, { key: 'Enter' })
    }
    expect(onRename).not.toHaveBeenCalled()
  })

  it('neither the pencil nor the open editor hands the click to the row navigation', () => {
    renderOverview({ runs: [run({ id: 'e5', title: 'Stay here' })] })
    fireEvent.click(pencilOf('e5'))
    expect(location()).toBe('/') // the pencil began an edit, it did not open the task

    fireEvent.click(within(tableRow('e5') as HTMLElement).getByLabelText('Task title'))
    expect(location()).toBe('/') // clicking into the input is editing, not navigating
  })

  it('offers no rename affordance on the mobile cards — hover pencils do not exist on touch', () => {
    renderOverview({ runs: [run({ id: 'e6' })] })
    expect(within(card('e6') as HTMLElement).queryByRole('button', { name: 'Rename task' })).toBeNull()
  })
})

describe('TasksOverview — pinned tasks (#935)', () => {
  it('sorts pinned rows to the top, whatever their status says', () => {
    const onTogglePin = vi.fn()
    renderOverview({
      runs: [
        run({ id: 'waiting', status: 'waiting', parked: SIGN_IN }),
        run({ id: 'kept', status: 'done', pinned: true }),
        run({ id: 'running', status: 'running' }),
      ],
      onTogglePin,
    })
    const order = [...document.querySelectorAll('[data-slot="task-table-row"]')].map((el) =>
      el.getAttribute('data-run-id'),
    )
    expect(order).toEqual(['kept', 'waiting', 'running'])
  })

  it('toggles from the row and from the card, reporting the state asked for', () => {
    const onTogglePin = vi.fn()
    renderOverview({ runs: [run({ id: 'kept', status: 'done', pinned: true })], onTogglePin })

    fireEvent.click(within(tableRow('kept') as HTMLElement).getByRole('button', { name: 'Unpin task' }))
    expect(onTogglePin.mock.calls[0]?.[1]).toBe(false)
    expect(onTogglePin.mock.calls[0]?.[0]).toMatchObject({ id: 'kept' })

    fireEvent.click(within(card('kept') as HTMLElement).getByRole('button', { name: 'Unpin task' }))
    expect(onTogglePin).toHaveBeenCalledTimes(2)
  })

  it('the row pin stays reachable without a pointer (a tablet is >=md and cannot hover)', () => {
    renderOverview({ runs: [run({ id: 'plain', status: 'done' })], onTogglePin: vi.fn() })
    const pin = tableRow('plain')?.querySelector('[data-slot="pin-toggle"]') as HTMLElement
    expect(pin.className).toContain('no-hover:opacity-100')
    expect(pin.className).toContain('opacity-0')
  })

  it('a pin click does not also open the task — the control owns its click', () => {
    renderOverview({ runs: [run({ id: 'kept', status: 'done' })], onTogglePin: vi.fn() })
    fireEvent.click(within(card('kept') as HTMLElement).getByRole('button', { name: 'Pin task' }))
    expect(location()).toBe('/')
  })

  it('the archived view ignores pins — that list is history, in its own order', () => {
    renderOverview({
      view: 'archived',
      runs: [
        run({ id: 'newer', archived: true, createdAt: ago(10_000) }),
        run({ id: 'older-pinned', archived: true, pinned: true, createdAt: ago(90_000) }),
      ],
      onTogglePin: vi.fn(),
    })
    const order = [...document.querySelectorAll('[data-slot="task-table-row"]')].map((el) =>
      el.getAttribute('data-run-id'),
    )
    expect(order).toEqual(['newer', 'older-pinned'])
  })

  it('paints no pin control in the archived view — it would have nowhere to show its result', () => {
    // The thread header already withholds the action on an archived run (`runActionFlags`).
    // Offered here it would be worse than inert: the pin sticks, so un-archiving would drop the
    // task at the top of the active list by a click that looked like it did nothing.
    renderOverview({
      view: 'archived',
      runs: [run({ id: 'gone', archived: true })],
      onTogglePin: vi.fn(),
    })
    expect(document.querySelector('[data-slot="pin-toggle"]')).toBeNull()
  })

  // The divider: one table, `Pinned · N` above the pinned rows and `All tasks · N` before the rest.
  const sectionLabels = (scope: string) =>
    [...document.querySelectorAll(`[data-slot="${scope}"] [data-slot="tasks-section"]`)].map((el) => el.textContent)

  it('divides pinned rows from the rest with header rows, in the table and the cards', () => {
    renderOverview({
      runs: [
        run({ id: 'waiting', status: 'waiting', parked: SIGN_IN }),
        run({ id: 'kept', status: 'done', pinned: true }),
        run({ id: 'running', status: 'running' }),
      ],
      onTogglePin: vi.fn(),
    })
    expect(sectionLabels('tasks-table')).toEqual(['Pinned · 1', 'All tasks · 2'])
    expect(sectionLabels('task-cards')).toEqual(['Pinned · 1', 'All tasks · 2'])
    // The header spans every column, so the one set of columns stays aligned.
    const th = document.querySelector('[data-slot="tasks-table"] [data-slot="tasks-section"] th') as HTMLElement
    expect(th.getAttribute('colspan')).toBe(String(document.querySelectorAll('[data-slot="tasks-table"] col').length))
    const body = [...document.querySelectorAll('[data-slot="tasks-table"] tbody tr')].map(
      (el) => el.getAttribute('data-section') ?? el.getAttribute('data-run-id'),
    )
    expect(body).toEqual(['pinned', 'kept', 'rest', 'waiting', 'running'])
  })

  it('paints no section headers when nothing is pinned', () => {
    renderOverview({ runs: [run({ id: 'plain', status: 'done' })], onTogglePin: vi.fn() })
    expect(document.querySelector('[data-slot="tasks-section"]')).toBeNull()
  })

  it('paints no section headers in the archived view, even over a stale pin', () => {
    renderOverview({
      view: 'archived',
      runs: [run({ id: 'gone', archived: true, pinned: true })],
      onTogglePin: vi.fn(),
    })
    expect(document.querySelector('[data-slot="tasks-section"]')).toBeNull()
  })

  it("keeps a pinned task's subtasks folded under it, not loose in the other section (#1110)", () => {
    renderOverview({
      runs: [
        run({ id: 'p', status: 'done', pinned: true }),
        run({ id: 'c1', status: 'done', dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
        run({ id: 'x', status: 'done' }),
      ],
      onTogglePin: vi.fn(),
    })
    const body = () =>
      [...document.querySelectorAll('[data-slot="tasks-table"] tbody tr')].map(
        (el) => el.getAttribute('data-section') ?? el.getAttribute('data-run-id'),
      )
    // Collapsed by default: the subtask is not on screen at all, and the counts say tasks.
    expect(body()).toEqual(['pinned', 'p', 'rest', 'x'])
    expect(sectionLabels('tasks-table')).toEqual(['Pinned · 1', 'All tasks · 1'])
    // Unfolded, it nests under its parent inside `Pinned`.
    const parent = tableRow('p') as HTMLElement
    fireEvent.click(parent.querySelector('[data-slot="subtask-toggle"]') as HTMLElement)
    expect(body()).toEqual(['pinned', 'p', 'c1', 'rest', 'x'])
    expect(tableRow('c1')?.getAttribute('data-depth')).toBe('1')
  })

  it('lifts a subtask pinned on its own into Pinned as a root of that section', () => {
    renderOverview({
      runs: [
        run({ id: 'p', status: 'done' }),
        run({ id: 'c1', status: 'done', pinned: true, dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
      ],
      onTogglePin: vi.fn(),
    })
    expect(sectionLabels('tasks-table')).toEqual(['Pinned · 1', 'All tasks · 1'])
    expect(tableRow('c1')?.getAttribute('data-depth')).toBe('0')
  })

  it('omits the rest header when every task is pinned', () => {
    renderOverview({ runs: [run({ id: 'kept', status: 'done', pinned: true })], onTogglePin: vi.fn() })
    expect(sectionLabels('tasks-table')).toEqual(['Pinned · 1'])
  })
})

describe('TasksOverview — usage cells', () => {
  const SAMPLE: ProcessUsage = { cpuPct: 38.4, rssBytes: 612 * 1024 ** 2, procCount: 5 }

  /** Just enough EventSource for the provider to hold and for a test to feed one usage tick. */
  class FakeEventSource {
    static last: FakeEventSource | undefined
    readyState = 0
    private listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>()
    constructor(readonly url: string) {
      FakeEventSource.last = this
    }
    addEventListener(name: string, fn: (event: MessageEvent<string>) => void): void {
      const set = this.listeners.get(name) ?? new Set()
      set.add(fn)
      this.listeners.set(name, set)
    }
    removeEventListener(): void {}
    close(): void {
      this.readyState = 2
    }
    emit(name: string, data: string): void {
      for (const fn of this.listeners.get(name) ?? []) fn(new MessageEvent(name, { data }))
    }
  }

  beforeEach(() => {
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    FakeEventSource.last = undefined
  })

  function renderWithUsage(runs: RunRecord[]) {
    const client = createQueryClient()
    // The workspace stream stamps every frame with its owner (step 3.1); unscoped, the filter
    // compares stamps against health's bootProject — seed what the first fetch would establish.
    client.setQueryData(queryKeys.health, { bootProject: 'boot' })
    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <MemoryRouter>
            <TasksOverview
              runs={runs}
              view="active"
              onViewChange={vi.fn()}
              onArchiveFinished={vi.fn()}
              onMarkAllRead={vi.fn()}
              onRename={vi.fn()}
              now={NOW}
              expandedColumns={{ memory: true }}
            />
          </MemoryRouter>
        </GlobalEventsProvider>
      </QueryClientProvider>
    )
  }

  const usageCell = (id: string, column: 'cpu' | 'mem') =>
    tableRow(id)?.querySelector(`[data-usage="${column}"]`)

  it('emphasizes live CPU/Mem for a running run, from the usage stream', () => {
    renderWithUsage([run({ id: 'live1', status: 'running' })])

    // Before the first tick: nothing to say, honestly.
    expect(usageCell('live1', 'cpu')?.textContent).toBe('—')

    act(() => FakeEventSource.last?.emit('usage', JSON.stringify({ project: 'boot', usage: { live1: SAMPLE } })))

    expect(usageCell('live1', 'cpu')?.textContent).toBe('38%')
    expect(usageCell('live1', 'cpu')?.getAttribute('data-usage-kind')).toBe('live')
    expect(usageCell('live1', 'mem')?.textContent).toBe('612 MB')
    expect(usageCell('live1', 'mem')?.getAttribute('data-usage-kind')).toBe('live')
  })

  it('shows a finished run its dimmed peaks, and never a live sample', () => {
    renderWithUsage([run({ id: 'done1', status: 'done', peakRssBytes: 401 * 1024 ** 2, peakProcCount: 7 })])

    // Even a stale tick that still names the run must not paint it live — it is done.
    act(() => FakeEventSource.last?.emit('usage', JSON.stringify({ project: 'boot', usage: { done1: SAMPLE } })))

    expect(usageCell('done1', 'cpu')?.textContent).toBe('—')
    expect(usageCell('done1', 'mem')?.textContent).toBe('peak 401 MB')
    expect(usageCell('done1', 'mem')?.getAttribute('data-usage-kind')).toBe('peak')
    expect(usageCell('done1', 'mem')?.getAttribute('title')).toBe('peak — run finished · 7 procs')
  })
})

describe('TasksOverview — header', () => {
  it('shows the shared tabs with counts and reports a flip', () => {
    const { onViewChange } = renderOverview({
      runs: [run({ status: 'running' }), run({ status: 'done' }), run({ status: 'done', archived: true })],
    })
    const active = screen.getByRole('button', { name: /^Active/ })
    const archived = screen.getByRole('button', { name: /^Archived/ })
    expect(active.textContent).toBe('Active2')
    expect(archived.textContent).toBe('Archived1')
    expect(active.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(archived)
    expect(onViewChange).toHaveBeenCalledWith('archived')
  })

  it('keeps the Active/Archived tabs reachable at phone width, where the rest of the header folds', () => {
    renderOverview({ runs: [run({ status: 'done' }), run({ status: 'done', archived: true })] })
    // No ancestor of the tabs is display:none below `md` — a phone must reach (and restore) archived tasks.
    let el: HTMLElement | null = screen.getByRole('button', { name: /^Archived/ })
    while (el) {
      expect(el.className.split(/\s+/)).not.toContain('hidden')
      el = el.parentElement
    }
    // The desktop-only parts of the band stay off the phone: the shell's top bar already names the page.
    expect(screen.getByRole('heading', { level: 1, name: 'Tasks' }).className.split(/\s+/)).toContain('hidden')
  })


  it('offers Archive finished only while finished runs exist, and only on the Active tab', () => {
    const { onArchiveFinished, unmount } = renderOverview({
      runs: [run({ status: 'done' }), run({ status: 'running' })],
    })
    fireEvent.click(screen.getByRole('button', { name: /Archive finished/ }))
    expect(onArchiveFinished).toHaveBeenCalledTimes(1)
    unmount()

    // Nothing finished → no broom.
    renderOverview({ runs: [run({ status: 'running' }), run({ status: 'waiting', parked: SIGN_IN })] })
    expect(screen.queryByRole('button', { name: /Archive finished/ })).toBeNull()
    cleanup()

    // Archived view → the sweep acts on the other tab; offering it here would be misleading.
    renderOverview({ runs: [run({ status: 'done' })], view: 'archived' })
    expect(screen.queryByRole('button', { name: /Archive finished/ })).toBeNull()
  })

  // Read/unread (#unread-done-items). The rule itself is table-tested in lib/read-state.test.ts;
  // what these cover is the PAINT — that the table actually wears the marker the rule decides,
  // and that the sweep control is offered exactly when there is unread history to sweep.
  it('marks an unread done row by weight, says so to a screen reader, and paints no violet dot', () => {
    const FINISHED = ago(60_000)
    renderOverview({
      runs: [
        run({ id: 'unread', status: 'done', finishedAt: FINISHED }),
        run({ id: 'read', status: 'done', finishedAt: FINISHED, seenAt: ago(30_000) }),
        // Cancelled is never unread — you stopped it yourself.
        run({ id: 'cancelled', status: 'cancelled', finishedAt: FINISHED }),
      ],
    })
    const marker = (id: string) => tableRow(id)?.querySelector('[data-slot="unread-marker"]')
    expect(marker('unread')?.className).toContain('sr-only')
    // Inside the title link, so the link's accessible name carries "unread".
    expect(marker('unread')?.closest('a')).not.toBeNull()
    expect(marker('unread')?.closest('a')?.className).toContain('font-semibold')
    expect(marker('read')).toBeNull()
    expect(marker('cancelled')).toBeNull()
    // The retired trailing dot: violet is the status dot's colour for running / needs review, so a
    // second violet dot meaning "unread" read as the same signal.
    expect(tableRow('unread')?.querySelector('[data-slot="status-dot"][aria-label="unread"]')).toBeNull()
  })

  it('offers Mark all read only while something is unread, and calls back on click', () => {
    const FINISHED = ago(60_000)
    const { onMarkAllRead, unmount } = renderOverview({
      runs: [run({ status: 'done', finishedAt: FINISHED })],
    })
    fireEvent.click(screen.getByRole('button', { name: /Mark all read/ }))
    expect(onMarkAllRead).toHaveBeenCalledTimes(1)
    unmount()

    // Everything already seen → nothing left to sweep, so no control.
    renderOverview({
      runs: [run({ status: 'done', finishedAt: FINISHED, seenAt: ago(30_000) })],
    })
    expect(screen.queryByRole('button', { name: /Mark all read/ })).toBeNull()
  })

  it('filters by title, branch and workflow through the search box', () => {
    renderOverview({
      runs: [
        run({ id: 'a', title: 'Bump zod to v4', branch: 'cez/99aa11bb' }),
        run({ id: 'b', title: 'README tagline', workflow: 'plan-then-do' }),
      ],
    })
    const search = screen.getByRole('textbox', { name: 'Search tasks' })

    fireEvent.change(search, { target: { value: 'zod' } })
    expect(tableRow('a')).not.toBeNull()
    expect(tableRow('b')).toBeNull()

    fireEvent.change(search, { target: { value: 'plan-then' } })
    expect(tableRow('a')).toBeNull()
    expect(tableRow('b')).not.toBeNull()

    fireEvent.change(search, { target: { value: '' } })
    expect(document.querySelectorAll('[data-slot="task-table-row"]')).toHaveLength(2)
  })
})

describe('TasksOverview — empty and loading states', () => {
  it('renders nothing while the run list is unknown — no premature empty state', () => {
    renderOverview({ runs: undefined })
    expect(document.querySelector('[data-slot="tasks-empty"]')).toBeNull()
    expect(document.querySelector('[data-slot="tasks-table"]')).toBeNull()
    // The header is still there: the surface exists, only its data is pending.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Tasks')
  })

  it('celebrates no-tasks-yet: primary tone, the twinkle backdrop, a New-task action', () => {
    renderOverview({ runs: [] })
    const empty = document.querySelector<HTMLElement>('[data-slot="tasks-empty"]')
    if (!empty) throw new Error('no empty state rendered')

    expect(empty.getAttribute('data-empty-kind')).toBe('no-tasks')
    expect(empty.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('primary')
    expect(within(empty).getByRole('heading', { name: 'No tasks yet' })).not.toBeNull()
    expect(within(empty).getByText('Describe a task to get started.')).not.toBeNull()
    // Scoped inside the state — the mobile FAB is also a link named "New task".
    expect(within(empty).getByRole('link', { name: 'New task' }).getAttribute('href')).toBe('/new')
    // The hero moment: this is the one overview state that gets the decorative backdrop.
    expect(empty.querySelector('[data-slot="twinkle-backdrop"]')).not.toBeNull()
  })

  it('says the archive is empty, plainly — neutral, no backdrop', () => {
    renderOverview({ runs: [run({ status: 'done' })], view: 'archived' })
    const empty = document.querySelector<HTMLElement>('[data-slot="tasks-empty"]')
    if (!empty) throw new Error('no empty state rendered')

    expect(empty.getAttribute('data-empty-kind')).toBe('archive')
    expect(empty.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('neutral')
    expect(within(empty).getByRole('heading', { name: 'Nothing archived yet' })).not.toBeNull()
    expect(empty.querySelector('[data-slot="twinkle-backdrop"]')).toBeNull()
  })

  it('says what the search missed, quoting it, with no backdrop', () => {
    renderOverview({ runs: [run({ title: 'Something' })] })
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), { target: { value: 'quaternion' } })
    const empty = document.querySelector<HTMLElement>('[data-slot="tasks-empty"]')
    if (!empty) throw new Error('no empty state rendered')

    expect(empty.getAttribute('data-empty-kind')).toBe('search-miss')
    expect(empty.querySelector('[data-slot="centered-state"]')?.getAttribute('data-tone')).toBe('neutral')
    expect(screen.getByText('No tasks match “quaternion”.')).not.toBeNull()
    // A missed search is not a hero surface.
    expect(empty.querySelector('[data-slot="twinkle-backdrop"]')).toBeNull()
  })
})

describe('TasksOverview — mobile cards and FAB', () => {
  it('keeps mobile metadata unchanged when its desktop columns are folded', () => {
    renderOverview({
      expandedColumns: { workflow: false, branch: false },
      runs: [run({ id: 'folded-mobile', workflow: 'autofix', branch: 'feat/mobile-stays' })],
    })

    expect(tableRow('folded-mobile')?.querySelector('td[data-column-id="workflow"]')?.textContent).toBe('')
    expect(tableRow('folded-mobile')?.querySelector('td[data-column-id="branch"]')?.textContent).toBe('')
    expect(card('folded-mobile')?.textContent).toContain('autofix')
    expect(card('folded-mobile')?.textContent).toContain('feat/mobile-stays')
  })

  it('renders the same runs as cards, in the same order', () => {
    renderOverview({
      runs: [
        run({ id: 'rev1', status: 'review' }),
        run({ id: 'done1', status: 'done' }),
        run({ id: 'q1', status: 'queued' }),
      ],
    })
    const rowIds = [...document.querySelectorAll('[data-slot="task-table-row"]')].map((el) =>
      el.getAttribute('data-run-id')
    )
    const cardIds = [...document.querySelectorAll('[data-slot="task-card"]')].map((el) =>
      el.getAttribute('data-run-id')
    )
    expect(cardIds).toEqual(rowIds)
  })

  it('packs a card with the pill, the meta row and the age', () => {
    renderOverview({
      runs: [
        run({
          id: 'c1',
          title: 'add a structured changes endpoint',
          titleSummary: 'Structured changes endpoint',
          status: 'review',
          workflow: 'feat',
          branch: 'cez/8f31ab02',
          diffStat: { adds: 128, dels: 14, files: 6 },
          tokensUsed: 184_700,
          inputTokens: 184_700,
          outputTokens: 2_400,
          costUsd: 0.31,
          pullRequestUrl: 'https://github.com/o/r/pull/402',
          createdAt: ago(40 * 60_000),
          finishedAt: ago(12 * 60_000),
        }),
      ],
    })
    const c = card('c1') as HTMLElement
    expect(c.querySelector('[data-slot="pill"]')?.textContent).toBe('Waiting on you')
    // The card names the run by the summary too — every surface reads through runTitle.
    expect(within(c).getByRole('link', { name: 'Structured changes endpoint' }).getAttribute('href')).toBe(
      '/tasks/c1'
    )
    expect(c.textContent).toContain('feat')
    expect(c.textContent).toContain('cez/8f31ab02')
    // The meta row carries the diff pair, like the mockup card (branch · ± · tokens).
    expect(c.querySelector('[data-slot="diff-stat"]')?.textContent).toBe('+128 −14')
    expect(c.textContent).toContain('IN 184.7k · OUT 2.4k')
    expect(c.textContent).toContain('$0.31')
    expect(c.textContent).toContain('12m')
    expect(c.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/o/r/pull/402')
  })

  it('removes token text and its separator from cards when metrics are hidden', () => {
    renderOverview({
      showTokens: false,
      showCost: false,
      runs: [
        run({
          id: 'hidden-card',
          branch: 'cez/hidden',
          diffStat: { adds: 2, dels: 1, files: 1 },
          tokensUsed: 184_700,
        }),
      ],
    })
    const hidden = card('hidden-card') as HTMLElement
    expect(hidden.textContent).not.toContain('184.7k')
    expect(hidden.textContent).toContain('cez/hidden')
    expect(hidden.querySelector('[data-slot="diff-stat"]')?.textContent).toBe('+2 −1')
  })

  it('shows no diff pair on a card whose run recorded none', () => {
    renderOverview({ runs: [run({ id: 'c2', branch: 'cez/x' })] })
    expect(card('c2')?.querySelector('[data-slot="diff-stat"]')).toBeNull()
  })

  it('shows a queued card its queue place instead of branch/tokens', () => {
    renderOverview({ runs: [run({ id: 'q1', status: 'queued' })] })
    expect(card('q1')?.querySelector('[data-slot="queue-note"]')?.textContent).toBe('#1 in queue')
  })

  it('navigates on card tap, except through the PR chip', () => {
    renderOverview({
      runs: [run({ id: 'c1', title: 'Tap me', pullRequestUrl: 'https://github.com/o/r/pull/9' })],
    })
    const stopJsdomNav = (event: Event) => event.preventDefault()
    document.addEventListener('click', stopJsdomNav)
    fireEvent.click(card('c1')?.querySelector('[data-slot="pr-chip"]') as HTMLElement)
    document.removeEventListener('click', stopJsdomNav)
    expect(location()).toBe('/')

    fireEvent.click(card('c1') as HTMLElement)
    expect(location()).toBe('/tasks/c1')
  })

  it('keeps the New task FAB when Manager is available', () => {
    renderOverview({ runs: [run()], managersAvailable: true })
    expect(document.querySelector('[data-slot="new-task-fab"]')?.getAttribute('href')).toBe('/new')
  })

  it('gives a phone card title its own full-width line under the status pill and age', () => {
    renderOverview({ runs: [run({ id: 'wide-title', status: 'running', title: 'Rework the relay pairing flow' })] })
    const head = card('wide-title')!.querySelector('[data-slot="task-card-head"]')!
    const title = head.querySelector('[data-slot="task-card-title"]')!
    expect(head.className).toContain('flex-wrap')
    expect(title.className).toContain('basis-full')
    // No CSS reordering: the title is the head's last child, so DOM and focus order match the
    // visual one (pin, then title).
    expect(title.className).not.toContain('order-')
    expect(head.lastElementChild).toBe(title)
    const focusable = [...head.querySelectorAll('a, button')]
    expect(focusable.at(-1)).toBe(title)
    // ...and it comes after the status pill in the DOM, where it is drawn.
    const pill = head.querySelector('[data-slot="pill"]')!
    expect(pill.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps a quiet (finished) card title inline beside its small status dot', () => {
    renderOverview({ runs: [run({ id: 'quiet-title', status: 'done', title: 'Shipped' })] })
    const title = card('quiet-title')!.querySelector('[data-slot="task-card-title"]')!
    expect(title.className).not.toContain('basis-full')
    // Inline: the title still follows the status dot, before the age and pin.
    expect(card('quiet-title')!.querySelector('[data-slot="task-card-head"]')!.lastElementChild).not.toBe(title)
  })

  it('keeps tags off the card head and the table title: all on the card bottom, one chip + N in the row', () => {
    const tags = ['hello', 'Review', 'QA'].map((name, i) => ({ id: `tt-tag0000${i}`, name }))
    renderOverview({ runs: [run({ id: 'tagged', status: 'done', title: 'reviewing task acknowledgment', tags })] })
    const c = card('tagged')!
    expect(c.querySelector('[data-slot="task-card-head"] [data-slot="run-tag-chips"]')).toBeNull()
    const cardChips = c.querySelector('[data-slot="run-tag-chips"]')!
    expect(c.lastElementChild).toBe(cardChips)
    expect(cardChips.querySelectorAll('[data-slot="task-tag-chip"]')).toHaveLength(3)
    const rowChips = tableRow('tagged')!.querySelector('[data-slot="run-tag-chips"]')!
    expect(rowChips.querySelectorAll('[data-slot="task-tag-chip"]')).toHaveLength(1)
    expect(rowChips.textContent).toContain('+2')
  })

  it('floats the New task FAB, linking to /new', () => {
    // A non-empty list, so the FAB is the only "New task" link (the empty state carries its own).
    renderOverview({ runs: [run()] })
    const fab = document.querySelector('[data-slot="new-task-fab"]')
    expect(fab?.getAttribute('href')).toBe('/new')
    expect(fab?.getAttribute('aria-label')).toBe('New task')
    // Fixed to the viewport, so it has to clear the phone bottom bar itself.
    expect(fab?.className).toContain('var(--phone-bar,0px)')
  })
})

describe('TasksOverview — compare-variants strip', () => {
  const pair = (status: RunRecord['status']) => [
    run({ id: 'va', groupId: 'g1', variant: 'A', title: 'Add autocomplete (A)', status }),
    run({ id: 'vb', groupId: 'g1', variant: 'B', title: 'Add autocomplete (B)', status }),
  ]

  it('offers Compare once every variant is terminal', () => {
    renderOverview({ runs: pair('review') })
    const strip = document.querySelector('[data-slot="compare-strip"]') as HTMLElement
    expect(strip.textContent).toContain('Add autocomplete')
    expect(strip.textContent).toContain('2 variants finished')
    expect(within(strip).getByRole('link', { name: 'Compare' }).getAttribute('href')).toBe('/compare/g1')
  })

  it('offers nothing while a variant is still working', () => {
    renderOverview({ runs: pair('running') })
    expect(document.querySelector('[data-slot="compare-strip"]')).toBeNull()
  })
})

describe('TasksOverviewRoute — wired to the app', () => {
  const fetchMock = vi.fn<typeof fetch>()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    fetchMock.mockReset()
    vi.unstubAllGlobals()
  })

  function renderApp(runs: RunRecord[]) {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input)
      if (url === '/api/v1/runs') return new Response(JSON.stringify(runs), { status: 200 })
      if (url === '/api/v1/runs/archive-finished')
        return new Response(JSON.stringify({ archived: 1 }), { status: 200 })
      return new Response('[]', { status: 200 })
    })
    return render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ListViewProvider>
            {/* The sidebar and the overview together, under ONE provider — the point under test. */}
            <TaskQuickListContainer />
            <TasksOverviewRoute />
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }

  const sidebarTab = (view: string) =>
    document.querySelector(`[data-slot="view-tab"][data-view="${view}"]`) as HTMLElement
  const overviewTab = (view: string) =>
    document.querySelector(`[data-slot="overview-tab"][data-view="${view}"]`) as HTMLElement
  const sidebarRow = (id: string) => document.querySelector(`[data-slot="task-row"][data-run-id="${id}"]`)

  it('takes ?status= once: the facet is set and the URL drops it, so clearing it stays cleared', async () => {
    fetchMock.mockImplementation(async () =>
      json([run({ id: 'a', status: 'review' }), run({ id: 'b', status: 'failed' })]))
    let at = ''
    function Probe() {
      const location = useLocation()
      at = location.pathname + location.search
      const navigate = useRouterNavigate()
      return <button type="button" data-testid="back" onClick={() => void navigate(-1)} />
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/elsewhere', '/tasks?status=review&q=']} initialIndex={1}>
          <ListViewProvider>
            <Probe />
            <Routes>
              <Route path="/tasks" element={<TasksOverviewRoute />} />
              <Route path="*" element={null} />
            </Routes>
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    const rows = () => [...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) => row.getAttribute('data-run-id'))
    await waitFor(() => expect(rows()).toEqual(['a']))
    // Replaced, not pushed: Back and a reload both land on the clean URL.
    expect(at).toBe('/tasks?q=')
    const scrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = vi.fn()
    onTestFinished(() => { Element.prototype.scrollIntoView = scrollIntoView })
    fireEvent.click(document.querySelector('[data-slot="facet-status"]') as HTMLElement)
    fireEvent.click(await waitFor(() => document.querySelector('[data-action="facet-status-clear"]') as HTMLElement))
    await waitFor(() => expect(rows().sort()).toEqual(['a', 'b']))
    expect(at).toBe('/tasks?q=')
    // Replaced, not pushed: one Back leaves Tasks for the page before it.
    fireEvent.click(screen.getByTestId('back'))
    await waitFor(() => expect(at).toBe('/elsewhere'))
  })

  it('hides automation tasks from the table AND the sidebar by default, and remembers All', async () => {
    const automated = run({
      id: 'auto',
      status: 'running',
      automationTrigger: {
        automationId: 'auto-nightly',
        automationRevision: 1,
        receiptId: 'rc',
        trigger: 'schedule',
        occurrenceAt: '2026-07-14T00:00:00.000Z',
      },
    })
    try {
      const first = renderApp([run({ id: 'mine', status: 'running' }), automated])
      await waitFor(() => expect(tableRow('mine')).not.toBeNull())
      expect(tableRow('auto')).toBeNull()
      expect(sidebarRow('auto')).toBeNull()

      fireEvent.click(
        within(document.querySelector('[data-slot="task-origin"]') as HTMLElement).getByRole('button', { name: /All/ }),
      )
      await waitFor(() => expect(tableRow('auto')).not.toBeNull())
      expect(sidebarRow('auto')).not.toBeNull()
      first.unmount()

      renderApp([run({ id: 'mine', status: 'running' }), automated])
      await waitFor(() => expect(tableRow('auto')).not.toBeNull())
    } finally {
      localStorage.clear()
    }
  })

  it('shares the Active/Archived state with the sidebar — either set of tabs flips both', async () => {
    renderApp([run({ id: 'act', status: 'running' }), run({ id: 'arc', status: 'done', archived: true })])
    await waitFor(() => expect(tableRow('act')).not.toBeNull())
    expect(sidebarRow('act')).not.toBeNull()

    // Flip in the table header → the sidebar follows.
    fireEvent.click(overviewTab('archived'))
    expect(sidebarTab('archived').getAttribute('aria-pressed')).toBe('true')
    expect(tableRow('arc')).not.toBeNull()
    expect(tableRow('act')).toBeNull()
    expect(sidebarRow('arc')).not.toBeNull()
    expect(sidebarRow('act')).toBeNull()

    // Flip back in the sidebar → the table follows.
    fireEvent.click(sidebarTab('active'))
    expect(overviewTab('active').getAttribute('aria-pressed')).toBe('true')
    expect(tableRow('act')).not.toBeNull()
    expect(tableRow('arc')).toBeNull()
  })

  it('adopts persisted workspace choices, updates optimistically, and reloads the server answer', async () => {
    let workspaceState = {
      taskTable: {
        expandedColumns: { branch: false },
        futureSibling: 'preserve',
      },
    }
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/v1/workspace/ui-state') {
        if (init?.method === 'PUT') {
          workspaceState = { ...workspaceState, ...JSON.parse(String(init.body)) }
        }
        return json(workspaceState)
      }
      if (url === '/api/v1/runs') return json([run({ id: 'persisted', branch: 'feat/persisted' })])
      return json({})
    })

    const first = render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ListViewProvider>
            <TasksOverviewRoute />
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const restore = await screen.findByRole('button', { name: 'Expand Branch column', pressed: false })
    restore.focus()
    fireEvent.click(restore)
    const fold = await screen.findByRole('button', { name: 'Fold Branch column', pressed: true })
    expect(document.activeElement).toBe(fold)
    const put = await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([path, options]) => String(path) === '/api/v1/workspace/ui-state' && options?.method === 'PUT',
      )
      if (!call) throw new Error('workspace PUT missing')
      return call
    })
    expect(JSON.parse(String(put[1]?.body))).toEqual({
      taskTable: {
        expandedColumns: { branch: true },
        futureSibling: 'preserve',
      },
    })
    expect(put[1]?.keepalive).toBe(true)

    first.unmount()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ListViewProvider>
            <TasksOverviewRoute />
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('button', { name: 'Fold Branch column', pressed: true })).not.toBeNull()
  })

  it('posts to /api/v1/runs/archive-finished and refetches the authoritative list', async () => {
    renderApp([run({ id: 'd1', status: 'done' })])
    fireEvent.click(await screen.findByRole('button', { name: /Archive finished/ }))

    await waitFor(() => {
      const posted = fetchMock.mock.calls.find(([path]) => String(path) === '/api/v1/runs/archive-finished')
      expect(posted?.[1]?.method).toBe('POST')
    })
    // The doctrine: after the mutation, ask the endpoint again rather than trusting the cache.
    await waitFor(() => {
      const listFetches = fetchMock.mock.calls.filter(([path]) => String(path) === '/api/v1/runs')
      expect(listFetches.length).toBeGreaterThan(1)
    })
  })

  it('PATCHes a table rename to /api/v1/runs/:id and refetches the authoritative list', async () => {
    renderApp([run({ id: 'rn1', title: 'Old name', status: 'done' })])
    await waitFor(() => expect(tableRow('rn1')).not.toBeNull())

    fireEvent.click(within(tableRow('rn1') as HTMLElement).getByRole('button', { name: 'Rename task' }))
    const input = within(tableRow('rn1') as HTMLElement).getByLabelText('Task title')
    fireEvent.change(input, { target: { value: 'New name' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() => {
      const patched = fetchMock.mock.calls.find(([path]) => String(path) === '/api/v1/runs/rn1')
      expect(patched?.[1]?.method).toBe('PATCH')
      expect(JSON.parse(String(patched?.[1]?.body))).toEqual({ title: 'New name' })
    })
    // Same doctrine as archive: the endpoint's answer is the truth — refetch, don't trust.
    await waitFor(() => {
      const listFetches = fetchMock.mock.calls.filter(([path]) => String(path) === '/api/v1/runs')
      expect(listFetches.length).toBeGreaterThan(1)
    })
  })
})

/**
 * Task dispatch in the list (spec `.ai/specs/2026-09-10-dispatch.md`): a child task renders
 * NESTED under the task that dispatched it, in that task's own place in the ordering — never as
 * a second top-level row — and FOLDED by default behind the parent's subtask chip (#1110). The
 * nesting and folding rules themselves are table-tested in `lib/task-tree.test.ts`; what is
 * worth a DOM test is that both layouts of this page actually paint them, and that the chip
 * actually toggles.
 */
describe('dispatched subtasks nest under their parent', () => {
  const rowIds = () =>
    [...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) =>
      row.getAttribute('data-run-id'),
    )
  const depthOf = (id: string) => tableRow(id)?.getAttribute('data-depth')
  const toggleOf = (el: Element | null) =>
    el?.querySelector<HTMLButtonElement>('[data-slot="subtask-toggle"]') ?? null

  it('gives a nested title the room its chips and hidden actions would take (#979)', () => {
    renderOverview({
      runs: [
        run({ id: 'a', createdAt: ago(30_000) }),
        run({ id: 'b', createdAt: ago(20_000), dispatch: { rootRunId: 'a', parentRunId: 'a', kind: 'implement' } }),
        run({ id: 'c', createdAt: ago(10_000), dispatch: { rootRunId: 'a', parentRunId: 'b' } }),
      ],
    })
    fireEvent.click(toggleOf(tableRow('a')) as HTMLButtonElement)
    const child = tableRow('b') as HTMLElement
    // jsdom has no layout: these classes are the contract, measured in Chromium on the PR.
    expect(child.querySelector('[data-slot="row-actions"]')?.className).toContain('w-0')
    expect(child.querySelector('[data-slot="dispatch-kind"]')?.className).toContain('@max-[300px]:hidden')
    const toggle = toggleOf(child) as HTMLButtonElement
    expect(toggle.querySelector('span')?.className).toContain('@max-[260px]:hidden')
    // Compacting is visual only: the name still says what the handle unfolds.
    expect(toggle.textContent).toBe('1 subtask')
    expect(toggle.getAttribute('aria-label')).toBe('Expand 1 subtask')
  })

  it('keeps the actions of a pinned row laid out (#979)', () => {
    renderOverview({ runs: [run({ id: 'a', createdAt: ago(30_000), pinned: true })] })
    expect(tableRow('a')?.querySelector('[data-slot="row-actions"]')?.className).not.toContain('w-0')
  })

  it('widens the Task cell floor by the indent so a nested title keeps its room (#979)', () => {
    renderOverview({
      runs: [
        run({ id: 'a', createdAt: ago(30_000) }),
        run({ id: 'b', createdAt: ago(20_000), dispatch: { rootRunId: 'a', parentRunId: 'a' } }),
        run({ id: 'c', createdAt: ago(10_000), dispatch: { rootRunId: 'a', parentRunId: 'b' } }),
      ],
    })
    fireEvent.click(toggleOf(tableRow('a')) as HTMLButtonElement)
    fireEvent.click(toggleOf(tableRow('b')) as HTMLButtonElement)
    const floor = (id: string) =>
      (tableRow(id)?.querySelector('td[data-column-id="task"]') as HTMLElement).style.minWidth
    expect([floor('a'), floor('b'), floor('c')]).toEqual(['220px', '234px', '248px'])
  })

  it('folds a child behind its parent by default; the chip unfolds it in the parent’s place', () => {
    renderOverview({
      runs: [
        run({ id: 'newer', createdAt: ago(1_000) }),
        run({ id: 'parent', createdAt: ago(50_000) }),
        run({ id: 'child', createdAt: ago(10_000), dispatch: { rootRunId: 'parent', parentRunId: 'parent' } }),
      ],
    })
    // Collapsed on arrival: the parent's row stands alone, wearing the count.
    expect(rowIds()).toEqual(['newer', 'parent'])
    const toggle = toggleOf(tableRow('parent'))
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(toggle as HTMLButtonElement)
    // `child` is newer than `parent` and would sort above it on its own — it follows its parent.
    expect(rowIds()).toEqual(['newer', 'parent', 'child'])
    expect(depthOf('parent')).toBe('0')
    expect(depthOf('child')).toBe('1')
    expect(toggleOf(tableRow('parent'))?.getAttribute('aria-expanded')).toBe('true')

    // The accordion closes the same way it opened.
    fireEvent.click(toggleOf(tableRow('parent')) as HTMLButtonElement)
    expect(rowIds()).toEqual(['newer', 'parent'])
  })

  it('counts the subtasks on the parent row and offers no toggle on a childless one', () => {
    renderOverview({
      runs: [
        run({ id: 'p' }),
        run({ id: 'c1', dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
        run({ id: 'c2', dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
        run({ id: 'alone' }),
      ],
    })
    expect(toggleOf(tableRow('p'))?.textContent).toBe('2 subtasks')
    expect(toggleOf(tableRow('alone'))).toBeNull()
    fireEvent.click(toggleOf(tableRow('p')) as HTMLButtonElement)
    expect(toggleOf(tableRow('c1'))).toBeNull()
  })

  // The rule that keeps a filtered list honest — a row must never vanish because the search
  // removed the task that ordered it.
  it('shows a child whose parent is not in the list as a top-level row', () => {
    renderOverview({
      runs: [run({ id: 'orphan', dispatch: { rootRunId: 'gone', parentRunId: 'gone' } })],
    })
    expect(rowIds()).toEqual(['orphan'])
    expect(depthOf('orphan')).toBe('0')
  })

  // A search must never hide its own answer: while a query is live, every fold is open, so a
  // matching child under a matching parent is on screen rather than behind a collapsed chip.
  it('a live search overrides the fold so a nested match stays visible', () => {
    renderOverview({
      runs: [
        run({ id: 'p', title: 'shared needle parent' }),
        run({ id: 'c', title: 'shared needle child', dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
      ],
    })
    expect(rowIds()).toEqual(['p'])
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), {
      target: { value: 'needle' },
    })
    expect(rowIds()).toEqual(['p', 'c'])
    // Clearing the search folds the untouched accordion back to its default.
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tasks' }), {
      target: { value: '' },
    })
    expect(rowIds()).toEqual(['p'])
  })

  it('nests and folds the card view identically — the two layouts are one list at two widths', () => {
    renderOverview({
      runs: [
        run({ id: 'p' }),
        run({ id: 'c', dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
      ],
    })
    const ids = () =>
      [...document.querySelectorAll('[data-slot="task-card"]')].map((el) =>
        el.getAttribute('data-run-id'),
      )
    expect(ids()).toEqual(['p'])
    const toggle = toggleOf(card('p'))
    expect(toggle?.textContent).toBe('1 subtask')
    fireEvent.click(toggle as HTMLButtonElement)
    expect(ids()).toEqual(['p', 'c'])
    expect(card('c')?.getAttribute('data-depth')).toBe('1')
    // One state, two layouts: the same click opened the table's fold too.
    expect(tableRow('c')).not.toBeNull()
  })

  // The chip that tells a dispatched row from a typed one: its kind, next to the title, in both
  // layouts — and never on the root, which is the user's own task whatever it dispatched.
  it('labels a child with its kind, an absent kind as implement, and a root with nothing', () => {
    renderOverview({
      runs: [
        run({ id: 'p' }),
        run({ id: 'rev', dispatch: { rootRunId: 'p', parentRunId: 'p', kind: 'review' } }),
        run({ id: 'imp', dispatch: { rootRunId: 'p', parentRunId: 'p' } }),
      ],
    })
    fireEvent.click(toggleOf(tableRow('p')) as HTMLButtonElement)
    const kindOf = (el: Element | null | undefined) =>
      el?.querySelector('[data-slot="dispatch-kind"]')?.textContent ?? null
    expect(kindOf(tableRow('rev'))).toBe('review')
    expect(kindOf(tableRow('imp'))).toBe('implement')
    expect(kindOf(tableRow('p'))).toBeNull()
    expect(kindOf(card('rev'))).toBe('review')
    expect(kindOf(card('imp'))).toBe('implement')
    expect(kindOf(card('p'))).toBeNull()
  })
})

describe('TasksOverview — origin and facet filters', () => {
  // The facet popovers are `cmdk`, which measures its list; jsdom has no ResizeObserver.
  const scrollIntoView = Element.prototype.scrollIntoView
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    Element.prototype.scrollIntoView = vi.fn()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Element.prototype.scrollIntoView = scrollIntoView
  })
  const trigger = {
    automationId: 'auto-nightly',
    automationRevision: 1,
    receiptId: 'rc-1',
    trigger: 'schedule' as const,
    occurrenceAt: '2026-07-14T00:00:00.000Z',
  }
  const fixture = () => {
    const mine = run({ id: 'mine', title: 'Fix the login bug', status: 'running' })
    const theirs = run({ id: 'nightly', title: 'Nightly sweep', automationTrigger: trigger })
    const ticket = run({
      id: 'ticket',
      title: 'JIRA-12 triage',
      status: 'failed',
      automationTracker: {
        automationId: 'auto-jira',
        automationRevision: 2,
        receiptId: 'rc-2',
        provider: 'jira',
        key: 'JIRA-12',
        url: 'https://acme.atlassian.net/browse/JIRA-12',
      },
    })
    return [mine, theirs, ticket]
  }
  const shownIds = () =>
    [...document.querySelectorAll('[data-slot="task-table-row"]')].map((row) => row.getAttribute('data-run-id'))
  const originButton = (name: RegExp) =>
    within(document.querySelector('[data-slot="task-origin"]') as HTMLElement).getByRole('button', { name })

  it('shows only regular tasks under Regular, and counts every origin', () => {
    const onOriginChange = vi.fn()
    renderOverview({ runs: fixture(), origin: 'regular', onOriginChange })
    expect(shownIds()).toEqual(['mine'])
    expect(originButton(/Regular/).textContent).toBe('Regular1')
    expect(originButton(/Automations/).textContent).toBe('Automations2')
    // The Active tab counts the list the table actually shows.
    expect(document.querySelector('[data-slot="overview-tab"][data-view="active"]')?.textContent).toBe('Active1')

    fireEvent.click(originButton(/Automations/))
    expect(onOriginChange).toHaveBeenCalledWith('automation')
  })

  it('narrows by status, and offers an Automation facet once automation tasks are shown', async () => {
    renderOverview({
      runs: fixture(),
      origin: 'all',
      automationNames: new Map([['auto-nightly', 'Nightly sweep job']]),
    })
    expect(shownIds()).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: 'Filter by status' }))
    fireEvent.click(await screen.findByRole('option', { name: /failed/ }))
    expect(shownIds()).toEqual(['ticket'])
    fireEvent.click(screen.getByRole('button', { name: /Clear \(1\)/ }))
    expect(shownIds()).toHaveLength(3)

    fireEvent.click(screen.getByRole('button', { name: 'Filter by automation' }))
    fireEvent.click(await screen.findByRole('option', { name: /Nightly sweep job/ }))
    expect(shownIds()).toEqual(['nightly'])
  })

  it('labels a deleted automation readably, never by its UUID (#2100)', async () => {
    const names = new Map([['auto-nightly', 'Nightly sweep job']])
    renderOverview({ runs: fixture(), origin: 'all', automationNames: names })
    fireEvent.click(screen.getByRole('button', { name: 'Filter by automation' }))
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent ?? '')
    expect(options.some((t) => /Removed automation · /.test(t))).toBe(true)
    expect(options.some((t) => /^[0-9a-f-]{20,}/.test(t))).toBe(false)
  })

  it('hides the Automation facet under Regular, where it could only empty the table', () => {
    renderOverview({ runs: fixture(), origin: 'regular' })
    expect(screen.queryByRole('button', { name: 'Filter by automation' })).toBeNull()
  })

  it('says the origin split is why the list is empty, with the way out', () => {
    const onOriginChange = vi.fn()
    renderOverview({ runs: fixture().slice(1), origin: 'regular', onOriginChange })
    expect(document.querySelector('[data-slot="tasks-empty"]')?.getAttribute('data-empty-kind')).toBe('origin-hidden')
    fireEvent.click(screen.getByRole('button', { name: 'Show all tasks' }))
    expect(onOriginChange).toHaveBeenCalledWith('all')
  })
})


/** #1340: the overview and sidebar ask `GET /automations` only when a schedule is known. */
describe('TasksOverviewRoute — scheduled tasks gate', () => {
  const fetchMock = vi.fn<typeof fetch>()
  const health = {
    version: '0', repoRoot: '/r', repo: null, checks: [], defaultRunner: 'claude', forge: null,
    capabilities: { localHandoff: true, followups: true, singleProject: false, automations: true, dispatch: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true },
    projects: [{ id: 'boot', name: 'r' }], bootProject: 'boot',
  }
  const scheduled = {
    id: 'later', name: 'Later', kind: 'schedule', enabled: true, revision: 1, task: { prompt: 'Later' },
    deferredStart: { notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', status: 'pending', runIds: [], binding: { accounts: [] } },
  }

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    fetchMock.mockReset()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  function renderApp(automations: unknown[] = [scheduled], loseCancel = false) {
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (loseCancel && init?.method === 'DELETE' && url.includes('/automations/later')) {
        automations = []
        return new Response(JSON.stringify({ error: 'This scheduled task already started.', runIds: ['started-run'] }), { status: 409 })
      }
      const body = url === '/api/v1/health' ? health
        : url.endsWith('/automations') ? { automations }
          : url === '/api/v1/runs' ? [run({ id: 'mine', title: 'My task', status: 'running' })] : []
      return new Response(JSON.stringify(body), { status: 200 })
    })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <ListViewProvider>
            <TaskQuickListContainer />
            <TasksOverviewRoute />
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const asked = () => fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/automations'))

  it('asks once per session for a project with no automation runs and no schedule', async () => {
    resetScheduledTasksGate()
    renderApp([])
    await screen.findAllByText('My task')
    await waitFor(() => expect(asked()).toBe(true))
    const count = fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/automations')).length
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/automations')).length).toBe(count)
    expect(screen.queryByRole('region', { name: 'Scheduled tasks' })).toBeNull()
  })

  it('shows the Scheduled group in both lists when the project has a schedule', async () => {
    resetScheduledTasksGate()
    renderApp()
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Scheduled tasks' })).toHaveLength(2))
  })
  it('keeps completed-run links after the last scheduled row disappears during cancellation', async () => {
    resetScheduledTasksGate()
    renderApp([scheduled], true)
    await waitFor(() => expect(screen.getAllByRole('region', { name: 'Scheduled tasks' })).toHaveLength(2))
    fireEvent.click(screen.getByText('Later', { selector: 'span.font-medium' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Later', { selector: 'span.font-medium' })).toBeNull())
    expect(screen.getByRole('link', { name: 'View run 1' }).getAttribute('href')).toBe('/tasks/started-run')
  })

})

describe('TasksOverview — number-only reference chips (#2678)', () => {
  const REPO = 'https://github.com/o/r'
  const renderWithRepo = (runs: RunRecord[], repoBase?: string) =>
    render(
      <RepoBaseContext.Provider value={repoBase}>
        <MemoryRouter initialEntries={['/']}>
          <LocationProbe />
          <Routes>
            <Route
              path="/"
              element={
                <TasksOverview runs={runs} view="active" now={NOW} onViewChange={vi.fn()} onArchiveFinished={vi.fn()} onMarkAllRead={vi.fn()} onRename={vi.fn()} />
              }
            />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </RepoBaseContext.Provider>,
    )

  it('links a PR known only by number to the project repo, in the table row and the card', () => {
    renderWithRepo([run({ id: 'n1', status: 'review', markerRefs: { pr: 42 } })], REPO)
    for (const host of [tableRow('n1'), card('n1')]) {
      const chip = host?.querySelector('[data-slot="pr-chip"]')
      expect(chip?.tagName).toBe('A')
      expect(chip?.getAttribute('href')).toBe(`${REPO}/pull/42`)
    }
  })

  it('links an issue known only by number', () => {
    renderWithRepo([run({ id: 'n2', issueNumber: 7 })], REPO)
    expect(tableRow('n2')?.querySelector('[data-slot="issue-chip"]')?.getAttribute('href')).toBe(`${REPO}/issues/7`)
  })

  it('never opens the task when an inert chip is clicked (no repo base)', () => {
    renderWithRepo([run({ id: 'n3', status: 'review', markerRefs: { pr: 42 } })])
    for (const host of [tableRow('n3'), card('n3')]) {
      const chip = host?.querySelector('[data-slot="pr-chip"]') as HTMLElement
      expect(chip.tagName).toBe('SPAN')
      fireEvent.click(chip)
      expect(location()).toBe('/')
    }
  })
})

describe('Sending… → Starting… → Running progression on Tasks list', () => {
  afterEach(() => {
    resetPendingMessages()
    cleanup()
  })

  const renderOverview = (runs: RunRecord[]) =>
    render(
      <MemoryRouter initialEntries={['/']}>
        <TasksOverview
          runs={runs}
          view="active"
          now={NOW}
          onViewChange={vi.fn()}
          onArchiveFinished={vi.fn()}
          onMarkAllRead={vi.fn()}
          onRename={vi.fn()}
        />
      </MemoryRouter>,
    )

  it('shows sending… in the status cell while the request is in flight, then starting, then running', async () => {
    const base = run({ id: 'send-1', status: 'done', title: 'Finished task' })
    const view = renderOverview([base])

    expect(tableRow('send-1')?.querySelector('[data-slot="status-quiet"]')).not.toBeNull()
    expect(tableRow('send-1')?.querySelector('[data-slot="sending-pill"]')).toBeNull()

    let resolve!: (value: unknown) => void
    const promise = new Promise((r) => { resolve = r })
    let tracked!: Promise<unknown>
    act(() => {
      tracked = trackPendingSend('send-1', 'follow up', 0, () => promise)
    })

    for (const host of [tableRow('send-1'), card('send-1')]) {
      expect(host?.querySelector('[data-slot="sending-pill"]')?.textContent).toContain('Sending…')
      expect(host?.querySelector('[data-slot="status-quiet"]')).toBeNull()
    }

    // Server accepts (200) and writes status: 'running', activity: 'starting'.
    await act(async () => {
      resolve({ continued: true })
      await tracked
    })
    view.rerender(
      <MemoryRouter initialEntries={['/']}>
        <TasksOverview
          runs={[{ ...base, status: 'running', activity: 'starting' }]}
          view="active"
          now={NOW}
          onViewChange={vi.fn()}
          onArchiveFinished={vi.fn()}
          onMarkAllRead={vi.fn()}
          onRename={vi.fn()}
        />
      </MemoryRouter>,
    )
    for (const host of [tableRow('send-1'), card('send-1')]) {
      expect(host?.querySelector('[data-slot="sending-pill"]')).toBeNull()
      expect(host?.querySelector('[data-slot="pill"]')?.textContent).toBe('Starting…')
    }

    // Session opens: activity clears and pill reads In progress.
    view.rerender(
      <MemoryRouter initialEntries={['/']}>
        <TasksOverview
          runs={[{ ...base, status: 'running', activity: undefined }]}
          view="active"
          now={NOW}
          onViewChange={vi.fn()}
          onArchiveFinished={vi.fn()}
          onMarkAllRead={vi.fn()}
          onRename={vi.fn()}
        />
      </MemoryRouter>,
    )
    for (const host of [tableRow('send-1'), card('send-1')]) {
      expect(host?.querySelector('[data-slot="pill"]')?.textContent).toBe('In progress')
    }
  })

  it('reverts to done when the in-flight send fails', async () => {
    const base = run({ id: 'send-2', status: 'done', title: 'Finished task' })
    renderOverview([base])

    let reject!: (err: Error) => void
    const promise = new Promise((_r, j) => { reject = j })
    let tracked!: Promise<unknown>
    act(() => {
      tracked = trackPendingSend('send-2', 'follow up', 0, () => promise).catch(() => undefined)
    })
    expect(tableRow('send-2')?.querySelector('[data-slot="sending-pill"]')?.textContent).toContain('Sending…')

    await act(async () => {
      reject(new Error('network'))
      await tracked
    })
    expect(tableRow('send-2')?.querySelector('[data-slot="sending-pill"]')).toBeNull()
    expect(tableRow('send-2')?.querySelector('[data-slot="status-quiet"]')).not.toBeNull()
  })
})
