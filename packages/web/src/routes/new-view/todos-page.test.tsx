import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoalChecklistUserItem, GoalSummary, ManagerSummary } from '@open-mercato/cezar-api-client'

const mocks = vi.hoisted(() => ({ index: { workspaces: [] as ManagerSummary[], goals: new Map<string, GoalSummary[]>(), routines: new Map(), loading: false, confirmedEmpty: false } }))

vi.mock('./workspace-index', () => ({ useWorkspaceIndex: () => mocks.index }))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, children }: { title: ReactNode; children: ReactNode }) => <main><h1>{title}</h1>{children}</main>,
}))

import { TodosPage } from './todos-page'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], checklist: { mine: items }, ...extra }) as unknown as GoalSummary

const view = (url = '/w/todos') => render(<MemoryRouter initialEntries={[url]}><TodosPage /></MemoryRouter>)

afterEach(cleanup)

describe('TodosPage', () => {
  it('lists open items by workspace and goal, bold only when they need the user', () => {
    mocks.index = {
      ...mocks.index,
      workspaces: [ws('cezar')],
      goals: new Map([['cezar', [goal('Phones', [
        mine('Answer: keep More?', { fromMessageId: 'm1' }),
        mine('Fix paging', { done: false, task: { projectId: 'p', runId: 'r' } }),
        mine('Old', { done: true, doneAt: new Date().toISOString() }),
      ], {
        attention: { unread: false, tasks: [], pullRequests: [], decisions: [{ messageId: 'm1', kind: 'question', title: 'q' }] },
        itemWork: { 'Fix paging': { state: 'working', worker: { projectId: 'p', runId: 'r', title: 'Editing question-nav.tsx', taskState: 'in_progress' } } },
      })]]]),
    }
    view()
    const section = screen.getByRole('region', { name: 'cezar' })
    expect(within(section).getByText('2 open · 1 done')).toBeTruthy()
    expect(within(section).getByRole('link', { name: /Phones/ }).getAttribute('href')).toBe('/ws/cezar/goals/Phones')
    const [asking, working] = within(section).getAllByRole('link').filter((link) => link.getAttribute('data-slot') === 'todos-item')
    expect(asking!.getAttribute('data-needs-you')).toBe('true')
    expect(within(asking!).getByText('Needs you')).toBeTruthy()
    expect(working!.hasAttribute('data-needs-you')).toBe(false)
    expect(within(working!).getByText('Editing question-nav.tsx')).toBeTruthy()
    expect(screen.queryByText('Old')).toBeNull()
  })

  it('opens a row that needs you inside the workspace question pager', () => {
    mocks.index = {
      ...mocks.index,
      workspaces: [ws('cezar')],
      goals: new Map([['cezar', [goal('Phones', [mine('Answer: keep More?', { fromMessageId: 'm1' }), mine('Fix paging')], {
        attention: { unread: false, tasks: [], pullRequests: [], decisions: [{ messageId: 'm1', kind: 'question', title: 'q' }] },
      })]]]),
    }
    const Landed = () => <p data-testid="landed">{JSON.stringify(useLocation().state)}</p>
    render(<MemoryRouter initialEntries={['/w/todos']}><Routes><Route path="/w/todos" element={<TodosPage />} /><Route path="*" element={<Landed />} /></Routes></MemoryRouter>)
    const [asking] = screen.getAllByRole('link').filter((link) => link.getAttribute('data-needs-you') === 'true')
    fireEvent.click(asking!)
    expect(JSON.parse(screen.getByTestId('landed').textContent!)).toEqual({ phoneQuestions: 'cezar' })
  })

  it('shows the empty state and switches to Done from it', () => {
    mocks.index = {
      ...mocks.index,
      workspaces: [ws('cezar')],
      goals: new Map([['cezar', [goal('Phones', [mine('Shipped', { done: true, doneAt: new Date().toISOString() })])]]]),
    }
    view()
    expect(screen.getByText('Nothing open')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'See what got done' }))
    expect(screen.getByRole('button', { name: 'Done' }).getAttribute('aria-pressed')).toBe('true')
    const today = screen.getByRole('region', { name: 'Today' })
    expect(within(today).getByText('Shipped')).toBeTruthy()
    expect(within(today).getByText('cezar · Phones')).toBeTruthy()
  })

  it('says so when nothing was done in the last 7 days', () => {
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', [goal('Phones', [mine('Open one')])]]]) }
    view('/w/todos?show=done')
    expect(screen.getByText('Nothing done yet')).toBeTruthy()
  })
})
