import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoalChecklistUserItem, GoalSummary, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

const mocks = vi.hoisted(() => ({
  index: { workspaces: [] as ManagerSummary[], goals: new Map<string, GoalSummary[]>(), routines: new Map(), loading: false, confirmedEmpty: false },
  runs: [] as RunIndexEntry[],
}))

vi.mock('./workspace-index', async (original) => ({ ...(await original<typeof import('./workspace-index')>()), useWorkspaceIndex: () => mocks.index }))
vi.mock('@/api/queries', () => ({
  useRunsIndex: () => ({ data: { runs: mocks.runs }, isPending: false, isError: false }),
  useProjects: () => ({ data: { projects: [{ id: 'p', name: 'cezar-repo' }] } }),
}))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, children }: { title: ReactNode; children: ReactNode }) => <main><h1>{title}</h1>{children}</main>,
}))

import { GoalTodoPage } from './goal-todo-page'
import { PhoneTasksPage } from './phone-tasks-page'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], checklist: { mine: items }, ...extra }) as unknown as GoalSummary
const run = (id: string, status: RunIndexEntry['status'], extra: Partial<RunIndexEntry> = {}): RunIndexEntry => ({
  projectId: 'p', id, title: id, status, archived: false, workflow: 'quick-task',
  createdAt: '2026-12-04T10:00:00.000Z', lastActivityAt: '2026-12-04T10:00:00.000Z', ...extra,
})

afterEach(cleanup)

describe('PhoneTasksPage', () => {
  const tasks = (url = '/w/running') => render(<MemoryRouter initialEntries={[url]}><PhoneTasksPage /></MemoryRouter>)

  it('switches between Running and Queued, each with its count', () => {
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', [goal('Phones', [], { taskRefs: [{ projectId: 'p', runId: 'Tab bar' }] as GoalSummary['taskRefs'] })]]]) }
    mocks.runs = [run('Tab bar', 'running'), run('Backport', 'running'), run('Composer', 'queued'), run('Old', 'done')]
    tasks()
    const running = screen.getByRole('button', { name: 'Running 2' })
    expect(running.getAttribute('aria-pressed')).toBe('true')
    const rows = () => screen.getAllByRole('link').filter((link) => link.getAttribute('data-slot') === 'phone-task-row')
    expect(rows().map((row) => row.getAttribute('data-state'))).toEqual(['in_progress', 'in_progress'])
    expect(within(rows()[0]!).getByText('cezar · Phones')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Queued 1' }))
    expect(screen.getByRole('button', { name: 'Queued 1' }).getAttribute('aria-pressed')).toBe('true')
    expect(rows()).toHaveLength(1)
    expect(within(rows()[0]!).getByText('Waits for a free slot')).toBeTruthy()
    expect(screen.getByRole('link', { name: /All tasks, finished included/ }).getAttribute('href')).toBe('/w/tasks')
  })

  it('says nothing runs and offers the queue when only queued tasks wait', () => {
    mocks.runs = [run('Composer', 'queued')]
    tasks()
    expect(screen.getByText('Nothing running')).toBeTruthy()
    expect(screen.getByText('1 queued task will start when a slot frees.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show queued' }))
    expect(screen.getByText('Composer')).toBeTruthy()
  })

  it('shows the empty state with zero counts', () => {
    mocks.runs = []
    tasks('/w/running?show=queued')
    expect(screen.getByRole('button', { name: 'Running 0' })).toBeTruthy()
    expect(screen.getByText('Nothing queued')).toBeTruthy()
  })
})

describe('GoalTodoPage', () => {
  const todo = () => render(<MemoryRouter><GoalTodoPage workspace={ws('cezar')} goalId="Phones" /></MemoryRouter>)

  it('lists open items, folds done ones, and counts the goal’s tasks', () => {
    mocks.index = {
      ...mocks.index,
      workspaces: [ws('cezar')],
      goals: new Map([['cezar', [goal('Phones', [
        mine('Approve merge'),
        mine('Fix paging'),
        mine('Shipped', { done: true, doneAt: new Date().toISOString() }),
      ], { taskRefs: [{ projectId: 'p', runId: 'r1' }, { projectId: 'p', runId: 'q1' }] as GoalSummary['taskRefs'] })]]]),
    }
    mocks.runs = [run('r1', 'running'), run('q1', 'queued')]
    todo()
    expect(screen.getByRole('heading', { name: 'To-do' })).toBeTruthy()
    const open = screen.getByRole('region', { name: 'Open 2' })
    expect(within(open).getByText('Approve merge')).toBeTruthy()
    expect(within(open).getByText('Fix paging')).toBeTruthy()
    const fold = screen.getByRole('button', { name: 'Done 1' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Shipped')).toBeNull()
    fireEvent.click(fold)
    expect(screen.getByText('Shipped')).toBeTruthy()
    expect(screen.getByText('1 running · 1 queued · 0 finished')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Running and queued everywhere/ }).getAttribute('href')).toBe('/w/running')
  })

  it('says when a goal has no to-dos yet', () => {
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', [goal('Phones', [])]]]) }
    mocks.runs = []
    todo()
    expect(screen.getByText('No to-dos in this goal')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Done/ })).toBeNull()
  })
})
