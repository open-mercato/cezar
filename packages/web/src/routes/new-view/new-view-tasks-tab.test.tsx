import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RunIndexEntry } from '@open-mercato/cezar-api-client'

import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'

import { NewViewTasksTab } from './new-view-tasks-tab'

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

const sections = () =>
  [...document.querySelectorAll('[data-slot="new-view-task-section"]')].map((section) => ({
    title: section.querySelector('h2')?.firstChild?.textContent?.trim(),
    ids: [...section.querySelectorAll('[data-slot="new-view-task-row"]')].map((row) => row.getAttribute('data-run-id')),
  }))

describe('NewViewTasksTab', () => {
  it('groups tasks by the canonical state, newest first, and drops archived ones', () => {
    renderTab([
      run({ id: 'done' }),
      run({ id: 'failed', status: 'failed' }),
      run({ id: 'running', status: 'running' }),
      run({ id: 'review', status: 'review' }),
      run({ id: 'queued', status: 'queued' }),
      run({ id: 'gone', status: 'review', archived: true }),
    ])
    expect(sections()).toEqual([
      { title: 'Waiting on you or failed', ids: ['review', 'failed'] },
      { title: 'In progress', ids: ['queued', 'running'] },
      { title: 'Finished', ids: ['done'] },
    ])
    const row = document.querySelector('[data-run-id="review"]') as HTMLElement
    expect(row.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('waiting_on_you')
    // The row link opens the task in its own project and is described by its state.
    const link = within(row).getByRole('link', { description: 'Waiting on you' })
    expect(link.getAttribute('href')).toBe('/p/api/tasks/review')
    expect(row.textContent).toContain('API')
  })

  it('filters with toggle buttons and hides empty filters', () => {
    renderTab([run({ id: 'done' }), run({ id: 'running', status: 'running' })])
    const group = screen.getByRole('group', { name: 'Filter tasks' })
    expect(within(group).queryByRole('button', { name: /Waiting on you/ })).toBeNull()
    const all = within(group).getByRole('button', { name: /All/ })
    expect(all.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(group).getByRole('button', { name: /In progress/ }))
    expect(all.getAttribute('aria-pressed')).toBe('false')
    expect(sections()).toEqual([{ title: 'In progress', ids: ['running'] }])
  })

  it('pages the Finished list thirty at a time', () => {
    renderTab(Array.from({ length: 35 }, () => run()))
    expect(sections()[0]?.ids).toHaveLength(30)
    fireEvent.click(screen.getByRole('button', { name: 'Show 5 more of 5' }))
    expect(sections()[0]?.ids).toHaveLength(35)
  })

  it('says so when there are no tasks, and when the list failed to load', async () => {
    renderTab([run({ archived: true })])
    expect(screen.getByRole('heading', { name: 'No tasks yet' })).toBeTruthy()
    cleanup()

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 })))
    renderTab()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Tasks did not load' })).toBeTruthy(), { timeout: 5000 })
    expect(screen.queryByRole('heading', { name: 'No tasks yet' })).toBeNull()
  })
})
