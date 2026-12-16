import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { createQueryClient } from '@/api/query-client'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import type { ShellGoal } from './goals-source'
import { GoalRow, SubRow, WorkspaceRow } from './new-view-sidebar'
import { SUB_ROW_SIZE } from './sidebar-density'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const goal: ShellGoal = { id: 'g1', title: 'Ship the widget', kind: 'one-off', done: false, hasOpenCard: false, attentionReason: null, unread: false }

describe('sidebar goal rows', () => {
  it('shows a quiet, accessible dot for a ready PR and emphasizes only the open card', () => {
    const row = (hasOpenCard: boolean, attentionReason: string) => (
      <MemoryRouter><GoalRow goal={{ ...goal, hasOpenCard, attentionReason }} workspaceId="w1" to="/goal" current={false} dense={false} /></MemoryRouter>
    )
    const { container, rerender } = render(row(false, 'PR #16 ready to merge'))
    const link = container.querySelector<HTMLAnchorElement>('[data-slot="new-view-goal"]')!
    expect(link.className).not.toContain('font-[650]')
    expect(link.getAttribute('aria-description')).toBe('PR #16 ready to merge')
    expect(link.querySelector('[data-slot="goal-attention"]')).not.toBeNull()
    rerender(row(true, '1 question'))
    expect(link.className).toContain('font-[650]')
    expect(link.getAttribute('aria-description')).toBe('1 question')
  })

  it('makes the whole goal row one link that holds the icon', () => {
    const { container } = render(<MemoryRouter><GoalRow goal={goal} workspaceId="w1" to="/goal" current={false} dense={false} /></MemoryRouter>)
    const link = container.querySelector<HTMLAnchorElement>('a[data-slot="new-view-goal"]')!
    expect(link).not.toBeNull()
    expect(link.querySelector('svg')).not.toBeNull()
    expect(link.textContent).toContain('Ship the widget')
    expect(link.className).toContain(SUB_ROW_SIZE.roomy.row)
    expect(container.querySelectorAll('a')).toHaveLength(1)
  })

  it('shimmers the title only while the goal is working', () => {
    const row = (working: boolean) => <MemoryRouter><GoalRow goal={{ ...goal, working }} workspaceId="w1" to="/goal" current={false} dense={false} /></MemoryRouter>
    const { container, rerender } = render(row(true))
    const link = container.querySelector<HTMLAnchorElement>('[data-slot="new-view-goal"]')!
    expect(link.getAttribute('data-working')).toBe('true')
    expect(link.querySelector('.shimmer.checklist-shimmer')?.textContent).toBe('Ship the widget')
    rerender(row(false))
    expect(link.hasAttribute('data-working')).toBe(false)
    expect(link.querySelector('.shimmer')).toBeNull()
  })

  it('keeps an open-card row emphasized while it shimmers', () => {
    const { container } = render(<MemoryRouter><GoalRow goal={{ ...goal, working: true, hasOpenCard: true, attentionReason: '1 question' }} workspaceId="w1" to="/goal" current={false} dense={false} /></MemoryRouter>)
    expect(container.querySelector('.shimmer.checklist-shimmer')!.classList.contains('shimmer-emphasis')).toBe(true)
    cleanup()
    const plain = render(<MemoryRouter><GoalRow goal={{ ...goal, working: true }} workspaceId="w1" to="/goal" current={false} dense={false} /></MemoryRouter>)
    expect(plain.container.querySelector('.shimmer')!.classList.contains('shimmer-emphasis')).toBe(false)
  })

  it('shimmers the goal the open workspace has a chat turn for, and stops when the turn ends', () => {
    const client = createQueryClient()
    client.setQueryData(goalQueryKeys.list('w1'), { goals: [
      { id: 'g1', title: 'Ship the widget', kind: 'once', status: 'active', activeTaskCount: 0, waitingTaskCount: 0 },
      { id: 'g2', title: 'Tidy the docs', kind: 'once', status: 'active', activeTaskCount: 0, waitingTaskCount: 0 },
    ] })
    const row = (workingGoalIds: string[]) => {
      const workspace = managerFixture({ id: 'w1', name: 'Sample workspace', workingGoalIds }) as ManagerSummary
      return (
        <QueryClientProvider client={client}>
          <MemoryRouter><WorkspaceRow workspace={workspace} workspaces={[workspace]} current pathname="/" dense={false} /></MemoryRouter>
        </QueryClientProvider>
      )
    }
    const { container, rerender } = render(row(['g2']))
    const goals = () => [...container.querySelectorAll('[data-slot="new-view-goal"]')]
    expect(goals().map((link) => link.getAttribute('data-working'))).toEqual([null, 'true'])
    expect(container.querySelector('.shimmer.checklist-shimmer')?.textContent).toBe('Tidy the docs')
    rerender(row([]))
    expect(goals().map((link) => link.getAttribute('data-working'))).toEqual([null, null])
    expect(container.querySelector('.shimmer')).toBeNull()
  })

  it('keeps Done and Routines rows one link with the icon inside, dense or not', () => {
    const { container } = render(
      <MemoryRouter><SubRow to="/done" current={false} icon={<svg data-testid="icon" />} label="Done" count={2} dense /></MemoryRouter>,
    )
    const link = container.querySelector<HTMLAnchorElement>('a[data-slot="new-view-subrow"]')!
    expect(link.querySelector('[data-testid="icon"]')).not.toBeNull()
    expect(link.className).toContain(SUB_ROW_SIZE.dense.row)
  })
})
