import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoalChecklistUserItem, GoalSummary, ManagerSummary } from '@open-mercato/cezar-api-client'

import { needsYouRows } from './needs-you-model'

const mocks = vi.hoisted(() => ({ index: { workspaces: [] as ManagerSummary[], goals: new Map<string, GoalSummary[]>(), routines: new Map(), loading: false, confirmedEmpty: false } }))

vi.mock('./workspace-index', async (load) => ({ ...(await load<object>()), useWorkspaceIndex: () => mocks.index }))
vi.mock('./needs-you', () => ({ useNeedsYou: (index: never) => ({ rows: needsYouRows(index, { items: [] }), loading: false, error: null }) }))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, children }: { title: ReactNode; children: ReactNode }) => <main><h1>{title}</h1>{children}</main>,
}))

import { NeedsYouPage } from './needs-you-page'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], decisions: string[] = []) =>
  ({
    id, title: id, status: 'active', taskRefs: [], checklist: { mine: items },
    attention: { unread: false, tasks: [], pullRequests: [], decisions: decisions.map((messageId) => ({ messageId, kind: 'question', title: 'q' })) },
  }) as unknown as GoalSummary

const Landed = () => <p data-testid="landed">{JSON.stringify(useLocation().state)}</p>
const view = () => render(<MemoryRouter initialEntries={['/w/todos']}><Routes><Route path="/w/todos" element={<NeedsYouPage />} /><Route path="*" element={<Landed />} /></Routes></MemoryRouter>)

afterEach(cleanup)

describe('NeedsYouPage', () => {
  it('lists only what waits on the user, naming its workspace and goal', () => {
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', [goal('Phones', [mine('Answer: keep More?', { fromMessageId: 'm1' }), mine('Fix paging')], ['m1'])]]]) }
    view()
    expect(screen.getByRole('heading', { name: 'Needs you' })).toBeTruthy()
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    expect(screen.getByText('Waiting on you · cezar › Phones')).toBeTruthy()
    expect(screen.queryByText('Fix paging')).toBeNull()
    fireEvent.click(links[0]!)
    expect(JSON.parse(screen.getByTestId('landed').textContent!)).toEqual({ phoneQuestions: 'cezar' })
  })

  it('says Nothing needs you when nothing waits', () => {
    mocks.index = { ...mocks.index, workspaces: [ws('cezar')], goals: new Map([['cezar', [goal('Phones', [mine('Fix paging')])]]]) }
    view()
    expect(screen.getByText('Nothing needs you')).toBeTruthy()
  })
})
