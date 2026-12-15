import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { RunRecord } from '@open-mercato/cezar-api-client'
import { resetScheduledTasksGate } from '@/lib/scheduled-tasks-gate'

import { CurrentTasks, CurrentTasksContainer } from './current-tasks'

afterEach(cleanup)

const NOW = Date.parse('2026-07-14T12:00:00.000Z')

let seq = 0
function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'quick-task',
    task: `task ${seq}`,
    status: 'done',
    createdAt: '2026-07-14T10:00:00.000Z',
    finishedAt: '2026-07-14T10:00:00.000Z',
    seenAt: '2026-07-15T00:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>
}

function renderList(runs: RunRecord[], props: Partial<Parameters<typeof CurrentTasks>[0]> = {}, entry = '/p/cezar/') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <CurrentTasks runs={runs} now={NOW} {...props} />
      <LocationProbe />
    </MemoryRouter>,
  )
}

const rows = () => [...document.querySelectorAll('[data-slot="task-row"]')] as HTMLElement[]

describe('CurrentTasks', () => {
  it('renders one line per task: dot, PR chip when there is one, title, age — capped at six', () => {
    const pr = run({ id: 'pr', title: '1992: resolve merge conflicts', status: 'review', pullRequestUrl: 'https://github.com/o/r/pull/1992', finishedAt: '2026-07-14T10:00:00.000Z' })
    const plain = run({ id: 'plain', title: '/om-auto-create-pr account', status: 'failed', finishedAt: '2026-07-14T11:52:00.000Z' })
    const rest = Array.from({ length: 6 }, (_, index) => run({ id: `d${index}`, finishedAt: `2026-07-14T0${index}:00:00.000Z` }))
    renderList([...rest, plain, pr])

    expect(rows()).toHaveLength(6)
    expect(rows().map((row) => row.getAttribute('data-run-id'))).toEqual(['plain', 'pr', 'd5', 'd4', 'd3', 'd2'])

    const prRow = rows()[1]!
    expect(prRow.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('waiting_on_you')
    expect(prRow.querySelector('[data-slot="pr-chip"]')?.textContent).toContain('1992')
    // The number is on the chip, so the title drops its `1992: ` prefix.
    expect(prRow.querySelector('[data-slot="task-row-title"]')?.textContent).toBe('resolve merge conflicts')
    expect(prRow.querySelector('[data-slot="task-row-age"]')?.textContent).toBe('2h')

    // No PR: no chip and no gap — the title follows the dot directly.
    const plainRow = rows()[0]!
    expect(plainRow.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('failed')
    expect(plainRow.querySelector('[data-slot="task-row-title"]')?.textContent).toBe('/om-auto-create-pr account')
    expect(plainRow.querySelector('[data-slot="task-row-age"]')?.textContent).toBe('8m')
    expect(plainRow.querySelector('[data-slot="task-row-title"]')?.closest('a')?.previousElementSibling?.getAttribute('data-slot')).toBe('task-row-dot-link')
  })

  it('links each row into the task, scoped to the project, and More… into the table', () => {
    renderList([run({ id: 'a' })])
    expect(screen.getByRole('link', { name: /Task 1|Task \d+/ }).getAttribute('href')).toBe('/p/cezar/tasks/a')
    const more = screen.getByRole('link', { name: 'More…' })
    expect(more.getAttribute('href')).toBe('/p/cezar/tasks')
    fireEvent.click(more)
    expect(screen.getByTestId('location').textContent).toBe('/p/cezar/tasks')
  })

  it('marks the open task current, an unread task by weight and for a screen reader', () => {
    const unread = run({ id: 'u', title: 'Fresh', seenAt: undefined, finishedAt: '2026-07-14T11:00:00.000Z' })
    const read = run({ id: 'r', title: 'Read' })
    renderList([unread, read], { currentRunId: 'r' })
    const current = rows().find((row) => row.getAttribute('data-run-id') === 'r')!
    expect(current.getAttribute('data-active')).toBe('true')
    expect(within(current).getByRole('link', { name: /Read/ }).getAttribute('aria-current')).toBe('page')
    const fresh = rows().find((row) => row.getAttribute('data-run-id') === 'u')!
    expect(fresh.querySelector('[data-slot="task-row-title"]')?.className).toContain('font-semibold')
    expect(fresh.querySelector('[data-slot="unread-marker"]')).not.toBeNull()
  })

  it('offers pin and archive from the row, exactly as the quick-list did (#935)', () => {
    const onTogglePin = vi.fn()
    const onToggleArchive = vi.fn()
    const done = run({ id: 'd', pinned: false })
    renderList([done], { onTogglePin, onToggleArchive })
    const actions = rows()[0]!.querySelector('[data-slot="task-row-actions"]') as HTMLElement
    expect(actions).not.toBeNull()
    fireEvent.click(within(actions).getByRole('button', { name: /pin/i }))
    expect(onTogglePin).toHaveBeenCalledWith(done, true)
    fireEvent.click(within(actions).getByRole('button', { name: /archive/i }))
    expect(onToggleArchive).toHaveBeenCalledWith(done, true)
  })

  it('shows a queued task\'s place in line instead of its age, counted over the whole list', () => {
    const first = run({ id: 'q1', status: 'queued', createdAt: '2026-07-14T09:00:00.000Z', finishedAt: undefined })
    const second = run({ id: 'q2', status: 'queued', createdAt: '2026-07-14T09:30:00.000Z', finishedAt: undefined })
    renderList([second, first, run({ id: 'done' })])
    const age = (id: string) => rows().find((row) => row.getAttribute('data-run-id') === id)?.querySelector('[data-slot="task-row-age"]')?.textContent
    expect(age('q1')).toBe('#1')
    expect(age('q2')).toBe('#2')
    expect(age('done')).toBe('2h')
  })

  it('says so when there is nothing to list', () => {
    renderList([])
    expect(screen.getByText('No tasks yet — describe one.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'More…' })).toBeTruthy()
  })
})

describe('CurrentTasksContainer', () => {
  const fetchMock = vi.fn<typeof fetch>()
  afterEach(() => {
    fetchMock.mockReset()
    vi.unstubAllGlobals()
  })

  it('lists a scheduled task above the current ones, as main\'s quick list did', async () => {
    resetScheduledTasksGate()
    vi.stubGlobal('fetch', fetchMock)
    const scheduled = {
      id: 'later', name: 'Later', kind: 'schedule', enabled: true,
      deferredStart: { notBefore: '2099-01-01T09:00:00Z', timeZone: 'UTC', status: 'pending', runIds: [] },
    }
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = String(input)
      const body = path === '/api/v1/health'
        ? { version: '1.0.0', bootProject: 'cezar', checks: [], capabilities: { automations: true } }
        : path.endsWith('/automations') ? { automations: [scheduled] } : [run({ id: 'live', title: 'A real run', status: 'running' })]
      return new Response(JSON.stringify(body), { status: 200 })
    })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/p/cezar/']}>
          <CurrentTasksContainer />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const region = await screen.findByRole('region', { name: 'Scheduled tasks' })
    expect(within(region).getByRole('link', { name: /Later/ })).toBeTruthy()
  })

  it("links a non-boot project's PR chip to that project's repo, not the boot one's", async () => {
    // The shell sidebar sits outside ProjectScopeProvider: on `/p/dentalos/` its scope is null,
    // and DentalOS PR #159 used to link to the boot repo's /pull/159.
    resetScheduledTasksGate()
    vi.stubGlobal('fetch', fetchMock)
    const projects = [
      { id: 'cezar', name: 'cezar', root: '/r/cezar', repoUrl: 'https://github.com/o/cezar' },
      { id: 'dentalos', name: 'DentalOS', root: '/r/DentalOS', repoUrl: 'https://github.com/s/DentalOS' },
    ]
    const dental = run({ id: 'dental', title: 'fixing allergy scoring', status: 'review', prNumber: 159, prRefs: [{ number: 159, origin: 'marker', at: '2026-07-14T10:00:00.000Z' }], markerRefs: { pr: 159 } })
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const path = String(input)
      const body = path === '/api/v1/health'
        ? { version: '1.0.0', bootProject: 'cezar', checks: [], repo: { remote: 'git@github.com:o/cezar.git' }, forge: { kind: 'github' } }
        : path.endsWith('/projects') ? { bootProject: 'cezar', projects }
          : path.includes('/p/dentalos/runs') ? [dental] : {}
      return new Response(JSON.stringify(body), { status: 200 })
    })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/p/dentalos/workflows']}>
          <CurrentTasksContainer />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/s/DentalOS/pull/159'),
    )
  })
})
