import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { managerFixture } from '@/routes/manager/manager-fixtures'

import type { ShellGoal } from './goals-source'
import { GoalRow, SubRow } from './new-view-sidebar'
import { SUB_ROW_SIZE } from './sidebar-density'

vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({ data: { projects: [] } }),
}))

afterEach(cleanup)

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
    // Beside it, the goal's settings, in place of the old ⋯ menu: a button, not a link.
    expect(container.querySelector('button[data-slot="goal-row-settings"]')).not.toBeNull()
    expect(container.querySelector('[data-slot="row-menu-trigger"]')).toBeNull()
  })

  it('opens the goal settings in place without navigating (item-f9f4b6)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    let pathname = ''
    function Where() {
      pathname = useLocation().pathname
      return null
    }
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/elsewhere']}>
          <Routes><Route path="*" element={<><Where /><GoalRow goal={goal} workspace={workspace} to="/goal" current={false} dense={false} /></>} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(container.querySelector('[data-slot="goal-row-settings"]')!)
    expect(pathname).toBe('/elsewhere')
    expect(document.querySelector('[data-slot="goal-settings-popover"]')).not.toBeNull()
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
