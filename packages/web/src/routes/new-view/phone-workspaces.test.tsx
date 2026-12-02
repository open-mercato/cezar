import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

vi.mock('@/api/goals', () => ({
  useGoals: () => ({ data: { goals: [{ id: 'g1', title: 'Ship it', kind: 'once', status: 'active', waitingTaskCount: 0, updatedAt: '2026-12-01T09:05:00Z' }] } }),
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

afterEach(cleanup)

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
