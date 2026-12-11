import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { HealthResponse, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { createQueryClient } from '@/api/query-client'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'

import { NewViewTasksTab } from './new-view-tasks-tab'

// F2's pins (one task-state rule, its dot on every row, toggle-button filters, empty and error
// states), carried onto F6's cross-workspace Tasks tab.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

let seq = 0
function run(over: Partial<RunIndexEntry> = {}): RunIndexEntry {
  seq += 1
  const at = new Date(Date.UTC(2026, 10, 1, 12, seq)).toISOString()
  return {
    projectId: 'api',
    id: `r${seq}`,
    title: `Task ${seq}`,
    status: 'done',
    createdAt: at,
    lastActivityAt: at,
    archived: false,
    workflow: 'quick-task',
    ...over,
  } as RunIndexEntry
}

function renderTab(runs?: RunIndexEntry[]) {
  const client = createQueryClient()
  // No managers: every task sits outside a workspace, and the index does not wait on them.
  client.setQueryData(queryKeys.health, { capabilities: { managers: false } } as unknown as HealthResponse)
  if (runs) {
    client.setQueryData(workspaceQueryKeys.runsIndex, { runs, referenceStatuses: {}, perProjectLimit: 200, truncated: [] })
    client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'api', name: 'API' }] })
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NewViewTasksTab />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="new-view-task-row"]')].map((row) => ({
    state: row.getAttribute('data-state'),
    dot: row.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state'),
    title: row.querySelector('a')?.textContent ?? '',
  }))

describe('NewViewTasksTab', () => {
  it('shows each task with its canonical state dot, needs-you first, and drops archived ones', () => {
    renderTab([
      run({ id: 'done', title: 'Done one' }),
      run({ id: 'failed', status: 'failed', title: 'Failed one' }),
      run({ id: 'running', status: 'running', title: 'Running one' }),
      run({ id: 'review', status: 'review', title: 'Review one' }),
      run({ id: 'gone', status: 'review', archived: true, title: 'Archived one' }),
    ])
    const list = rows()
    expect(list.map((row) => row.state)).toEqual(['waiting_on_you', 'failed', 'in_progress', 'done'])
    for (const row of list) expect(row.dot).toBe(row.state)
    expect(list.some((row) => row.title.includes('Archived one'))).toBe(false)
    const link = screen.getByRole('link', { description: 'Waiting on you' })
    expect(link.getAttribute('href')).toBe('/w/tasks/api/review')
    expect(link.textContent).toContain('API')
  })

  it('shows a task’s pull request as cezar’s chip beside the row link, not as “· #212” text', () => {
    renderTab([run({ id: 'pr', title: 'With a PR', prNumber: 212, prUrl: 'https://github.com/acme/api/pull/212' } as Partial<RunIndexEntry>)])
    const row = document.querySelector<HTMLElement>('[data-slot="new-view-task-row"]')!
    const chip = row.querySelector('[data-slot="pr-chip"]')
    expect(chip?.textContent).toBe('#212')
    expect(chip?.closest('a[href="/w/tasks/api/pr"]')).toBeNull()
    expect(row.querySelector('a[href="/w/tasks/api/pr"]')?.textContent).not.toMatch(/#212/)
  })

  it('filters with toggle buttons and hides empty filters', () => {
    renderTab([run({ id: 'done' }), run({ id: 'running', status: 'running' })])
    const group = screen.getByRole('group', { name: 'Show' })
    expect(within(group).queryByRole('button', { name: /Waiting on you/ })).toBeNull()
    const all = within(group).getByRole('button', { name: /All/ })
    expect(all.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(group).getByRole('button', { name: /In progress/ }))
    expect(within(group).getByRole('button', { name: /In progress/ }).getAttribute('aria-pressed')).toBe('true')
    expect(rows().map((row) => row.state)).toEqual(['in_progress'])
  })

  it('says so when there are no tasks, and when the list failed to load', async () => {
    renderTab([run({ archived: true })])
    expect(screen.getByText(/No tasks yet/)).toBeTruthy()
    cleanup()

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })))
    renderTab()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Tasks did not load' })).toBeTruthy(), { timeout: 5000 })
    expect(screen.queryByText(/No tasks yet/)).toBeNull()
  })

  it('keeps a loaded list when a background refetch fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })))
    const client = renderTab([run({ id: 'kept', title: 'Kept one' })])
    await client.refetchQueries({ queryKey: workspaceQueryKeys.runsIndex }).catch(() => undefined)
    await waitFor(() => expect(client.getQueryState(workspaceQueryKeys.runsIndex)?.status).toBe('error'), { timeout: 5000 })
    expect(screen.queryByRole('heading', { name: 'Tasks did not load' })).toBeNull()
    expect(rows().map((row) => row.title)).toEqual([expect.stringContaining('Kept one')])
  })
})
