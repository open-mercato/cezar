import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

const SHIP_IT = { id: 'g1', title: 'Ship it', kind: 'once', status: 'active', waitingTaskCount: 0, updatedAt: '2026-12-01T09:05:00Z' }
const goalsMock = vi.hoisted(() => ({ extra: [] as unknown[] }))
vi.mock('@/api/goals', () => ({
  useGoals: () => ({ data: { goals: [SHIP_IT, ...goalsMock.extra] } }),
  useWorkspaceRoutines: () => ({ data: undefined }),
  goalQueryKeys: { list: (id: string) => ['goals', id] },
}))
vi.mock('@/api/managers', () => ({ managerKeys: { list: ['managers'] }, mergeWorkspace: vi.fn(), undoMergeWorkspace: vi.fn() }))
vi.mock('@/api/queries', () => ({ useWorkspaceConfig: () => ({ data: undefined }) }))
vi.mock('@/components/brand-mark', () => ({ BrandLockup: () => null }))
vi.mock('@/components/command-palette', () => ({ openCommandPalette: () => {} }))
vi.mock('@/routes/manager/manager-avatar', () => ({ ManagerAvatar: () => null }))
// The phone layout: row menus open as a bottom sheet.
vi.mock('./new-view-shell', () => ({ NewViewPage: ({ children }: { children: ReactNode }) => <div>{children}</div>, useNewViewPhone: () => true }))
vi.mock('./new-view-pill', () => ({ NewViewPill: () => null }))

import { goalNextLine, goalRowTime, PhoneWorkspaces } from './phone-workspaces'

afterEach(() => {
  cleanup()
  goalsMock.extra = []
})

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        {children}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe('goalNextLine', () => {
  it('says nothing while no task waits on you', () => {
    expect(goalNextLine({ waitingTaskCount: 0 })).toBeNull()
  })
  it('names your answer, or counts them', () => {
    expect(goalNextLine({ waitingTaskCount: 1 })).toBe('Next: your answer')
    expect(goalNextLine({ waitingTaskCount: 3 })).toBe('Next: 3 answers from you')
  })
})

describe('goalRowTime', () => {
  const now = new Date(2026, 11, 1, 18, 0)
  it('shows the clock for today', () => {
    expect(goalRowTime(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toMatch(/09.05/)
  })
  it('shows a date for an earlier day, and nothing for a bad timestamp', () => {
    expect(goalRowTime(new Date(2026, 10, 28, 9, 5).toISOString(), now)).toMatch(/28/)
    expect(goalRowTime('not a date', now)).toBe('')
  })
})

describe('PhoneWorkspaces', () => {
  const workspace = (id: string, name: string) => ({ id, name, status: 'active', jobs: [] }) as unknown as ManagerSummary

  it('keeps the name and attention count on the toggle and the workspace link separate', () => {
    const alpha = { ...workspace('m1', 'Alpha'), instructions: 'Publish the weekly changelog.', pendingActions: 1, pendingQuestions: 1 }
    render(<PhoneWorkspaces workspaces={[alpha]} />, { wrapper: Wrapper })
    const toggle = screen.getByRole('button', { name: 'Alpha, 2 waiting on you' })
    expect(toggle.querySelector('[data-slot="ws-needs-count"]')?.textContent).toBe('2')
    expect(screen.queryByText(alpha.instructions)).toBeNull()
    const link = screen.getByRole('link', { name: 'Open Alpha' })
    fireEvent.click(link)
    expect(screen.getByTestId('where').textContent).toBe('/ws/m1')
  })

  it('points the open row\'s toggle at its goal list, and drops the reference when collapsed', () => {
    render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha'), workspace('m2', 'Beta')]} />, { wrapper: Wrapper })
    const toggle = screen.getByRole('button', { name: /^Alpha/ })
    const list = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    expect(list?.getAttribute('data-slot')).toBe('phone-goals')
    expect(list?.textContent).toContain('Ship it')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.hasAttribute('aria-controls')).toBe(false)
  })

  it('opens the first run for a new workspace (F7)', () => {
    render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha')]} />, { wrapper: Wrapper })
    expect(screen.getByRole('link', { name: 'New workspace' }).getAttribute('href')).toBe('/w/welcome')
  })

  it('a long-press on a goal row opens its menu as a sheet and swallows the click; a tap navigates', () => {
    vi.useFakeTimers()
    try {
      render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha')]} />, { wrapper: Wrapper })
      const goal = screen.getByRole('link', { name: /Ship it/ })
      expect(goal.parentElement?.className).toContain('[-webkit-touch-callout:none]')
      // Every row carries a visible ⋯ on the phone.
      expect(screen.getByRole('button', { name: 'More for Ship it' })).toBeTruthy()

      fireEvent.pointerDown(goal, { button: 0, pointerType: 'touch', clientX: 20, clientY: 20 })
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(goal, { pointerType: 'touch' })
      fireEvent.click(goal)
      expect(screen.getByTestId('where').textContent).toBe('/')
      const sheet = document.querySelector('[data-slot="row-menu"][data-sheet]')
      expect(sheet?.textContent).toContain('Open goal')
      expect(sheet?.textContent).toContain('Goal settings')

      fireEvent.click(screen.getByRole('menuitem', { name: 'Goal settings' }))
      expect(screen.getByTestId('where').textContent).toBe('/ws/m1/goals/g1/settings')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a tap on a goal row navigates, and a drag never opens the menu', () => {
    vi.useFakeTimers()
    try {
      render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha')]} />, { wrapper: Wrapper })
      const goal = screen.getByRole('link', { name: /Ship it/ })
      fireEvent.pointerDown(goal, { button: 0, pointerType: 'touch', clientX: 20, clientY: 20 })
      fireEvent.pointerMove(goal, { pointerType: 'touch', clientX: 20, clientY: 40 })
      act(() => vi.advanceTimersByTime(1_000))
      expect(document.querySelector('[data-slot="row-menu"]')).toBeNull()
      fireEvent.pointerDown(goal, { button: 0, pointerType: 'touch' })
      fireEvent.pointerUp(goal, { pointerType: 'touch' })
      fireEvent.click(goal)
      expect(screen.getByTestId('where').textContent).toBe('/ws/m1/goals/g1')
    } finally {
      vi.useRealTimers()
    }
  })

  // Finger-sized rows: ≥ 44px (Tailwind min-h-11) in every density, the trailing ⋯ a 44px tap of its own.
  const MIN_TAP = /\bmin-h-(1[1-9]|\[(4[4-9]|[5-9]\d)px\])\b/
  it('keeps workspace, goal and Done rows at least 44px tall even when dense, with 44px ⋯ taps', () => {
    goalsMock.extra = [
      ...Array.from({ length: 12 }, (_, i) => ({ ...SHIP_IT, id: `x${i}`, title: `Goal ${i}` })),
      { ...SHIP_IT, id: 'd1', title: 'Old', status: 'done' },
    ]
    const many = Array.from({ length: 10 }, (_, i) => workspace(`m${i}`, `Space ${i}`))
    render(<PhoneWorkspaces workspaces={many} />, { wrapper: Wrapper })
    const goals = document.querySelector('[data-slot="phone-goals"]')
    expect(goals?.hasAttribute('data-dense')).toBe(true)
    for (const row of document.querySelectorAll('[data-slot="phone-workspace"]')) {
      expect(row.hasAttribute('data-dense')).toBe(true)
      expect(row.querySelector('button[aria-expanded]')?.className).toMatch(MIN_TAP)
      expect(row.querySelector('[data-slot="row-menu-trigger"]')?.className).toMatch(/\bsize-11\b/)
      expect(row.querySelector('[data-slot="phone-workspace-open"]')?.className).toMatch(/\bsize-11\b/)
    }
    for (const row of document.querySelectorAll('[data-slot="phone-goal"]')) expect(row.className).toMatch(MIN_TAP)
    expect(screen.getByRole('link', { name: /Done/ }).className).toMatch(MIN_TAP)
    expect(screen.getByRole('button', { name: 'More for Goal 3' }).className).toMatch(/\bsize-11\b/)
  })

  it('a tap on a goal row\'s ⋯ opens its sheet and never navigates', () => {
    render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha')]} />, { wrapper: Wrapper })
    const more = screen.getByRole('button', { name: 'More for Ship it' })
    expect(more.closest('a')).toBeNull()
    fireEvent.pointerDown(more, { button: 0, pointerType: 'touch' })
    fireEvent.pointerUp(more, { pointerType: 'touch' })
    fireEvent.click(more)
    expect(screen.getByTestId('where').textContent).toBe('/')
    expect(screen.getByRole('menuitem', { name: 'Goal settings' })).toBeTruthy()
  })

  it('a tap on a workspace row\'s ⋯ opens its menu without toggling the row', () => {
    render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha'), workspace('m2', 'Beta')]} />, { wrapper: Wrapper })
    const toggle = screen.getByRole('button', { name: /^Beta/ })
    fireEvent.click(screen.getByRole('button', { name: 'More for Beta' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByTestId('where').textContent).toBe('/')
    expect(screen.getByRole('menuitem', { name: 'Workspace settings' })).toBeTruthy()
  })

  it('a long-press on a workspace row opens the workspace menu and does not toggle the row', () => {
    vi.useFakeTimers()
    try {
      render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha'), workspace('m2', 'Beta')]} />, { wrapper: Wrapper })
      const toggle = screen.getByRole('button', { name: /^Alpha/ })
      fireEvent.pointerDown(toggle, { button: 0, pointerType: 'touch' })
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(toggle, { pointerType: 'touch' })
      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(screen.getByRole('menuitem', { name: 'Merge into another workspace…' })).toBeTruthy()
      expect(screen.getByRole('menuitem', { name: 'Workspace settings' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})
