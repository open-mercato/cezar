import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { PhoneQuestion } from './phone-questions'

const now = new Date().toISOString()
const goal = (id: string, title: string, status = 'active') => ({ id, title, status, kind: 'one-off', updatedAt: now, activeTaskCount: 0, waitingTaskCount: 0 })

const source = vi.hoisted(() => ({
  value: {} as { goals: unknown[]; tasks: Record<string, unknown[]>; cards: PhoneQuestion[]; loading: boolean; error: Error | null; retry: () => void },
}))

vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, leading, back, children }: { title: ReactNode; leading?: ReactNode; back?: { to: string }; children?: ReactNode }) =>
    createElement('div', { 'data-back': back?.to }, leading, createElement('h1', null, title), children),
}))
vi.mock('./phone-questions', async (load) => ({
  ...(await load<typeof import('./phone-questions')>()),
  usePhoneQuestions: () => source.value,
}))
vi.mock('@/routes/manager/manager-avatar', () => ({
  ManagerAvatar: ({ inactive }: { inactive?: boolean }) => createElement('span', { 'data-slot': 'avatar', 'data-inactive': inactive ? 'true' : undefined }),
}))

import { PhoneWorkspaceGoals } from './phone-workspace-goals'

type Workspace = Parameters<typeof PhoneWorkspaceGoals>[0]['workspace']
const workspace = { id: 'ws-1', name: 'Sample Workspace', avatar: 1 } as Workspace

beforeEach(() => {
  source.value = { goals: [goal('g1', 'Ship login'), goal('g2', 'Old one', 'done')], tasks: {}, cards: [], loading: false, error: null, retry: vi.fn() }
})
afterEach(cleanup)

/** Shows the location state a tapped link carried. */
function Landed() {
  const { pathname, state } = useLocation()
  return createElement('output', { 'data-testid': 'landed' }, `${pathname} ${JSON.stringify(state)}`)
}

function renderPage(page: Workspace = workspace) {
  return render(createElement(MemoryRouter, { initialEntries: ['/ws/ws-1/goals'] },
    createElement(Routes, null,
      createElement(Route, { path: '/ws/ws-1/goals', element: createElement(PhoneWorkspaceGoals, { workspace: page }) }),
      createElement(Route, { path: '*', element: createElement(Landed) }),
    )))
}

describe('PhoneWorkspaceGoals', () => {
  it('lists the open goals with New goal under them, then the chat, done goals and routines', () => {
    const { container } = renderPage()
    expect(container.firstElementChild?.getAttribute('data-back')).toBe('/w/workspaces')
    const goals = [...container.querySelectorAll('[data-slot="phone-workspace-goal"]')]
    expect(goals.map((row) => row.getAttribute('href'))).toEqual(['/ws/ws-1/goals/g1'])
    const newGoal = screen.getByRole('link', { name: 'New goal' })
    expect(newGoal.getAttribute('href')).toBe('/ws/ws-1/goals/new')
    // New goal comes before the secondary links.
    expect(newGoal.compareDocumentPosition(screen.getByRole('link', { name: /Workspace chat/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('link', { name: /Workspace chat/ }).getAttribute('href')).toBe('/ws/ws-1/chat')
    expect(screen.getByRole('link', { name: /Done goals/ }).getAttribute('href')).toBe('/ws/ws-1/done')
    expect(screen.getByRole('link', { name: /Routines/ }).getAttribute('href')).toBe('/ws/ws-1/routines')
    expect(container.querySelector('[data-slot="phone-workspace-questions"]')).toBeNull()
  })

  it('puts the questions first, opening the first one inside the question stack', () => {
    source.value.cards = [{ id: 'q1', href: '/ws/ws-1/goals/g1#decision-q1', goalId: 'g1' }, { id: 'q2', href: '/ws/ws-1/goals/g1#decision-q2', goalId: 'g1' }]
    const { container } = renderPage()
    const questions = container.querySelector('[data-slot="phone-workspace-questions"]')!
    expect(questions.textContent).toBe('Questions 2')
    expect(questions.compareDocumentPosition(container.querySelector('[data-slot="phone-workspace-goal"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(questions)
    expect(screen.getByTestId('landed').textContent).toBe('/ws/ws-1/goals/g1 {"phoneQuestions":"ws-1"}')
  })

  it('shimmers the title of a goal with a running task or a chat turn, and keeps waiting goals static', () => {
    source.value.goals = [
      { ...goal('g1', 'Ship login'), activeTaskCount: 1 },
      goal('g2', 'Tidy docs'),
      { ...goal('g3', 'Check links'), waitingTaskCount: 1 },
    ]
    const { container } = renderPage({ ...workspace, workingGoalIds: ['g2'] } as Workspace)
    const rows = [...container.querySelectorAll('[data-slot="phone-workspace-goal"]')]
    expect(rows.map((row) => row.getAttribute('data-working'))).toEqual(['true', 'true', null])
    expect(screen.getByText('Ship login').classList.contains('checklist-shimmer')).toBe(true)
    expect(screen.getByText('Check links').classList.contains('shimmer')).toBe(false)
  })

  it('says Work in progress for a chat turn alone and Waiting on you for waiting-only tasks', () => {
    source.value.goals = [goal('g2', 'Tidy docs'), { ...goal('g3', 'Check links'), waitingTaskCount: 1 }]
    const { container } = renderPage({ ...workspace, workingGoalIds: ['g2'] } as Workspace)
    const subtitles = [...container.querySelectorAll('[data-slot="phone-workspace-goal"]')].map((row) => row.querySelector('.text-label')?.textContent)
    expect(subtitles).toEqual(['Work in progress', 'Waiting on you'])
  })

  it('says how many of a goal\'s branches need you, ahead of its work line', () => {
    const branch = (runId: string, taskState: string) => ({
      projectId: 'p', runId, linkedAt: now, title: runId, status: 'review', taskState, workflow: 'quick-task',
      branch: `cez/${runId}`, hasBranchChanges: true, lastActivityAt: now, createdAt: now,
    })
    source.value.goals = [{ ...goal('g1', 'Ship login'), activeTaskCount: 1 }, goal('g3', 'Check links')]
    source.value.tasks = { g1: [branch('r1', 'waiting_on_you'), branch('r2', 'waiting_on_you')], g3: [] }
    const { container } = renderPage()
    const subtitles = [...container.querySelectorAll('[data-slot="phone-workspace-goal"]')].map((row) => row.querySelector('.text-label')?.textContent)
    expect(subtitles[0]).toBe('2 need you')
    expect(subtitles[1]).toMatch(/^Updated/)
  })

  it('says so when no goal is open', () => {
    source.value.goals = [goal('g2', 'Old one', 'done')]
    renderPage()
    expect(screen.getByText('No open goals.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'New goal' })).toBeTruthy()
  })

  it('shows a loader while the goals load', () => {
    source.value = { ...source.value, goals: [], loading: true }
    renderPage()
    expect(screen.getByText('Loading goals…')).toBeTruthy()
    expect(screen.queryByText('No open goals.')).toBeNull()
  })

  it('shows an error with a retry, not an empty list, when the goals fail to load', () => {
    source.value = { ...source.value, goals: [], error: new Error('Synthetic failure') }
    renderPage()
    expect(screen.getByText('Goals could not load')).toBeTruthy()
    expect(screen.getByText('Synthetic failure')).toBeTruthy()
    expect(screen.queryByText('No open goals.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(source.value.retry).toHaveBeenCalledOnce()
  })

  it('shows a closed workspace as closed and offers no new goal', () => {
    const { container } = renderPage({ ...workspace, closed: { reason: 'Synthetic reason' } } as Workspace)
    expect(container.querySelector('[data-slot="avatar"]')?.getAttribute('data-inactive')).toBe('true')
    expect(screen.queryByRole('link', { name: 'New goal' })).toBeNull()
  })
})
