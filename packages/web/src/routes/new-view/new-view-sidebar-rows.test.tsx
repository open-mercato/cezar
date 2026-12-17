import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { createQueryClient } from '@/api/query-client'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import type { ShellGoal } from './goals-source'
import { GoalRow, SubRow, WorkspaceRow } from './new-view-sidebar'
import { SUB_ROW_SIZE } from './sidebar-density'

const archive = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
vi.mock('./goal/goal-data', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMarkGoalDone: () => archive,
}))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  archive.mutate.mockClear()
})

const workspace = managerFixture({ id: 'w1', name: 'Delivery' })

const goal: ShellGoal = { id: 'g1', title: 'Ship the widget', kind: 'one-off', done: false, hasOpenCard: false, attentionReason: null, unread: false }

describe('sidebar goal rows', () => {
  it('describes a ready PR without a dot and emphasizes only the open card', () => {
    const row = (hasOpenCard: boolean, attentionReason: string) => (
      <MemoryRouter><GoalRow goal={{ ...goal, hasOpenCard, attentionReason }} workspace={workspace} to="/goal" current={false} dense={false} /></MemoryRouter>
    )
    const { container, rerender } = render(row(false, 'PR #16 ready to merge'))
    const link = container.querySelector<HTMLAnchorElement>('[data-slot="new-view-goal"]')!
    expect(link.className).not.toContain('font-[650]')
    expect(link.getAttribute('aria-description')).toBe('PR #16 ready to merge')
    expect(link.querySelector('[data-slot="goal-attention"]')).toBeNull()
    rerender(row(true, '1 question'))
    expect(link.className).toContain('font-[650]')
    expect(link.getAttribute('aria-description')).toBe('1 question')
  })

  it('makes the whole goal row one link that holds the icon', () => {
    const { container } = render(<MemoryRouter><GoalRow goal={goal} workspace={workspace} to="/goal" current={false} dense={false} /></MemoryRouter>)
    const link = container.querySelector<HTMLAnchorElement>('a[data-slot="new-view-goal"]')!
    expect(link).not.toBeNull()
    expect(link.querySelector('svg')).not.toBeNull()
    expect(link.textContent).toContain('Ship the widget')
    expect(link.className).toContain(SUB_ROW_SIZE.roomy.row)
    // Beside it, an archive button shown on hover or focus; no settings ⚙ (item-65663b).
    expect(container.querySelector('[data-slot="goal-row-settings"]')).toBeNull()
    const archiveButton = container.querySelector('button[data-slot="goal-row-archive"]')!
    expect(archiveButton.getAttribute('aria-label')).toBe('Archive goal Ship the widget')
    expect(archiveButton.className).toContain('opacity-0')
    expect(archiveButton.className).toContain('group-hover/row:opacity-100')
    expect(archiveButton.className).toContain('group-focus-within/row:opacity-100')
    expect(container.querySelector('[data-slot="row-menu-trigger"]')).toBeNull()
  })

  it('archives the goal from the row without navigating into it (item-65663b)', () => {
    let pathname = ''
    function Where() {
      pathname = useLocation().pathname
      return null
    }
    const { container } = render(
      <MemoryRouter initialEntries={['/elsewhere']}>
        <Routes><Route path="*" element={<><Where /><GoalRow goal={goal} workspace={workspace} to="/goal" current={false} dense={false} /></>} /></Routes>
      </MemoryRouter>,
    )
    fireEvent.click(container.querySelector('[data-slot="goal-row-archive"]')!)
    expect(pathname).toBe('/elsewhere')
    expect(archive.mutate).toHaveBeenCalledTimes(1)
    expect(archive.mutate.mock.calls[0]![0]).toBeUndefined()
  })

  it('offers no archive on Quick tasks', () => {
    const { container } = render(<MemoryRouter><GoalRow goal={{ ...goal, id: 'quick-tasks', title: 'Quick tasks' }} workspace={workspace} to="/goal" current={false} dense={false} /></MemoryRouter>)
    expect(container.querySelector('[data-slot="goal-row-archive"]')).toBeNull()
  })

  it('shimmers the title only while the goal is working', () => {
    const row = (working: boolean) => <MemoryRouter><GoalRow goal={{ ...goal, working }} workspace={workspace} to="/goal" current={false} dense={false} /></MemoryRouter>
    const { container, rerender } = render(row(true))
    const link = container.querySelector<HTMLAnchorElement>('[data-slot="new-view-goal"]')!
    expect(link.getAttribute('data-working')).toBe('true')
    expect(link.querySelector('.shimmer.checklist-shimmer')?.textContent).toBe('Ship the widget')
    rerender(row(false))
    expect(link.hasAttribute('data-working')).toBe(false)
    expect(link.querySelector('.shimmer')).toBeNull()
  })

  it('keeps an open-card row emphasized while it shimmers', () => {
    const { container } = render(<MemoryRouter><GoalRow goal={{ ...goal, working: true, hasOpenCard: true, attentionReason: '1 question' }} workspace={workspace} to="/goal" current={false} dense={false} /></MemoryRouter>)
    expect(container.querySelector('.shimmer.checklist-shimmer')!.classList.contains('shimmer-emphasis')).toBe(true)
    cleanup()
    const plain = render(<MemoryRouter><GoalRow goal={{ ...goal, working: true }} workspace={workspace} to="/goal" current={false} dense={false} /></MemoryRouter>)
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
