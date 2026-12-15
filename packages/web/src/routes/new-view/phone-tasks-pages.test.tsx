import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoalChecklistUserItem, GoalSummary, GoalTaskEntry, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

const mocks = vi.hoisted(() => ({
  index: { workspaces: [] as ManagerSummary[], goals: new Map<string, GoalSummary[]>(), routines: new Map(), checklistTasks: undefined as Map<string, Record<string, GoalTaskEntry[]>> | undefined, loading: false, confirmedEmpty: false },
  runs: [] as RunIndexEntry[],
  slots: undefined as { busy: number; total: number } | undefined,
  phone: true,
}))

vi.mock('./workspace-index', async (original) => ({ ...(await original<typeof import('./workspace-index')>()), useWorkspaceIndex: () => mocks.index }))
vi.mock('@/api/queries', () => ({
  useRunsIndex: () => ({ data: { runs: mocks.runs, slots: mocks.slots }, isPending: false, isError: false }),
  useProjects: () => ({ data: { projects: [{ id: 'p', name: 'cezar-repo' }] } }),
}))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, back, children }: { title: ReactNode; back?: { to: string }; children: ReactNode }) => <main data-back={back?.to}><h1>{title}</h1>{children}</main>,
  useNewViewPhone: () => mocks.phone,
}))

import { GoalTodoPage } from './goal-todo-page'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], checklist: { mine: items }, ...extra }) as unknown as GoalSummary
const run = (id: string, status: RunIndexEntry['status'], extra: Partial<RunIndexEntry> = {}): RunIndexEntry => ({
  projectId: 'p', id, title: id, status, archived: false, workflow: 'quick-task',
  createdAt: '2026-12-04T10:00:00.000Z', lastActivityAt: '2026-12-04T10:00:00.000Z', ...extra,
})

afterEach(cleanup)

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
    expect(screen.getByRole('heading', { name: 'Checklist' })).toBeTruthy()
    const open = screen.getByRole('region', { name: 'Open 2' })
    expect(within(open).getByText('Approve merge')).toBeTruthy()
    expect(within(open).getByText('Fix paging')).toBeTruthy()
    const fold = screen.getByRole('button', { name: 'Done 1' })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Shipped')).toBeNull()
    fireEvent.click(fold)
    expect(screen.getByText('Shipped')).toBeTruthy()
    expect(screen.getByText('1 running · 1 queued · 0 finished')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Running everywhere/ }).getAttribute('href')).toBe('/w/tasks?tab=running')
  })

  it('lists the goal’s PR and running task like the goal page does', () => {
    const task = { projectId: 'p', linkedAt: '2026-12-04T10:00:00.000Z', workflow: 'quick-task', lastActivityAt: '2026-12-04T10:00:00.000Z', createdAt: '2026-12-04T10:00:00.000Z' }
    mocks.index = {
      ...mocks.index,
      workspaces: [ws('cezar')],
      goals: new Map([['cezar', [goal('Phones', [mine('Fix paging')])]]]),
      checklistTasks: new Map([['cezar', { Phones: [
        { ...task, runId: 'r1', title: 'Tab bar', status: 'done', taskState: 'done', prNumber: 2616, prStatus: 'checks-pending' },
        { ...task, runId: 'r2', title: 'Composer sheet', status: 'running', taskState: 'in_progress' },
      ] as GoalTaskEntry[] }]]),
    }
    mocks.runs = []
    todo()
    const open = screen.getByRole('region', { name: 'Open 3' })
    expect(within(open).getByText('Fix paging')).toBeTruthy()
    expect(within(open).getByText('Composer sheet')).toBeTruthy()
    expect(within(open).getAllByRole('link').map((link) => link.getAttribute('href'))).toContain('/ws/cezar/goals/Phones/tasks/p/r2')
    mocks.index = { ...mocks.index, checklistTasks: undefined }
  })

  it('says when a goal has an empty checklist', () => {
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', [goal('Phones', [])]]]) }
    mocks.runs = []
    todo()
    expect(screen.getByText('Nothing in this checklist yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Done/ })).toBeNull()
  })

  it.each([[true, '/ws/cezar/goals'], [false, '/ws/cezar/chat']])('backs out of a gone goal to the workspace (phone: %s)', (phone, target) => {
    mocks.phone = phone
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', []]]) }
    const { container } = todo()
    expect(screen.getByText('This goal is gone')).toBeTruthy()
    expect(container.querySelector('main')?.getAttribute('data-back')).toBe(target)
    mocks.phone = true
  })
})
