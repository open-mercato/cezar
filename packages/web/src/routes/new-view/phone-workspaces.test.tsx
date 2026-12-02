import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

vi.mock('@/api/goals', () => ({
  useGoals: () => ({ data: { goals: [{ id: 'g1', title: 'Ship it', kind: 'once', status: 'active', waitingTaskCount: 0, updatedAt: '2026-12-01T09:05:00Z' }] } }),
}))
vi.mock('@/api/queries', () => ({ useWorkspaceConfig: () => ({ data: undefined }) }))
vi.mock('@/components/brand-mark', () => ({ BrandLockup: () => null }))
vi.mock('@/components/command-palette', () => ({ openCommandPalette: () => {} }))
vi.mock('@/routes/manager/manager-avatar', () => ({ ManagerAvatar: () => null }))
vi.mock('./new-view-shell', () => ({ NewViewPage: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('./new-view-pill', () => ({ NewViewPill: () => null }))

import { goalNextLine, goalRowTime, PhoneWorkspaces } from './phone-workspaces'

afterEach(cleanup)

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
  const workspace = (id: string, name: string) => ({ id, name, status: 'active' }) as unknown as ManagerSummary

  it('points the open row\'s toggle at its goal list, and drops the reference when collapsed', () => {
    render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha'), workspace('m2', 'Beta')]} />, { wrapper: MemoryRouter })
    const toggle = screen.getByRole('button', { name: /Alpha/ })
    const list = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
    expect(list?.getAttribute('data-slot')).toBe('phone-goals')
    expect(list?.textContent).toContain('Ship it')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.hasAttribute('aria-controls')).toBe(false)
  })

  it('opens the first run for a new workspace (F7)', () => {
    render(<PhoneWorkspaces workspaces={[workspace('m1', 'Alpha')]} />, { wrapper: MemoryRouter })
    expect(screen.getByRole('link', { name: 'New workspace' }).getAttribute('href')).toBe('/w/welcome')
  })
})
