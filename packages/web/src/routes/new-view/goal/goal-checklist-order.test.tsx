import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GoalChecklistOrderList } from './goal-checklist-order'
import { ChecklistSidebarItem } from './goal-checklist-sidebar-item'
import { ChecklistQuickChips } from './goal-checklist-quick-chips'
import type { WhatsLeftItem } from './goal-whats-left'

const { mutateAsync, pending } = vi.hoisted(() => ({
  mutateAsync: vi.fn(async ({ order }: { order: string[] }) => ({ goal: { checklistOrder: order } })),
  pending: { order: undefined as string[] | undefined },
}))
vi.mock('./goal-data', () => ({
  useReorderGoalChecklist: () => ({ mutateAsync, isPending: !!pending.order, variables: { order: pending.order } }),
}))

const rows = [{ id: 'task:shop/one', title: 'Check the release' }, { id: 'gap:docs', title: 'Document the risks' }]

function renderOrder(phone: boolean, savedOrder?: string[], items = rows, reordering = phone) {
  return render(
    <GoalChecklistOrderList
      managerId="m1"
      goalId="g1"
      items={items}
      savedOrder={savedOrder}
      touch={phone}
      reordering={reordering}
      isRunning={(row) => row.id === 'gap:docs'}
      renderRow={(row, control) => <div>{row.title}{control}</div>}
    />,
  )
}

describe('goal checklist reorder controls', () => {
  beforeEach(() => {
    mutateAsync.mockClear()
    pending.order = undefined
  })
  afterEach(cleanup)

  it('preserves the input order until the user moves a focused row with the arrow keys', async () => {
    renderOrder(false)
    const [first, second] = screen.getAllByRole('button', { name: /^Reorder/ })
    expect(first?.getAttribute('aria-label')).toBe('Reorder Check the release')
    // The grip no longer reports live work; the title carries it (shimmer + description).
    expect(second?.getAttribute('aria-label')).toBe('Reorder Document the risks')
    expect(second?.getAttribute('title')).not.toContain('Work is running')
    expect(second?.getAttribute('aria-keyshortcuts')).toBe('Space ArrowUp ArrowDown')
    fireEvent.keyDown(second!, { key: 'ArrowUp' })
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ order: ['gap:docs', 'task:shop/one'] }))
    await waitFor(() => expect(screen.getByText('Document the risks moved to position 1 of 2.')).toBeTruthy())
  })

  it('offers accessible phone moves with the boundary action disabled', async () => {
    renderOrder(true, ['missing', 'gap:docs'])
    const [first] = screen.getAllByRole('button', { name: /^Reorder/ })
    expect(first?.getAttribute('aria-label')).toBe('Reorder Document the risks')
    fireEvent.click(first!)
    expect(screen.getByRole('menuitem', { name: 'Move up' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ order: ['task:shop/one', 'gap:docs'] }))
  })

  it('does not mount an activator before touch reorder mode', () => {
    renderOrder(true, undefined, rows, false)
    expect(screen.queryByRole('button', { name: /^Reorder/ })).toBeNull()
  })

  it('uses the saved position for an addition concurrent with an earlier drag', () => {
    pending.order = ['gap:docs', 'task:shop/one']
    const urgent = { id: 'item-urgent', title: 'Restore checkout' }
    renderOrder(false, [urgent.id, 'task:shop/one', 'gap:docs'], [...rows, urgent])
    expect(screen.getAllByRole('button', { name: /^Reorder/ }).map((button) => button.getAttribute('aria-label'))).toEqual([
      'Reorder Restore checkout', 'Reorder Check the release', 'Reorder Document the risks',
    ])
  })

  it('leaves idle rows untransformed and keeps one title after a reorder and a title update', async () => {
    const first: WhatsLeftItem = { id: 'task:shop/one', title: 'review plugin debug mode', done: false, mine: true }
    const second: WhatsLeftItem = { id: 'gap:docs', title: 'Document the risks', done: false }
    const pr = { projectId: 'acme', number: 22948, url: 'https://github.com/acme/widget/pull/22948' }
    function paint(items: WhatsLeftItem[]) {
      return (
        <StrictMode>
          <MemoryRouter>
            <GoalChecklistOrderList
              managerId="m1"
              goalId="g1"
              items={items}
              touch={false}
              isRunning={() => false}
              renderRow={(row, control) => (
                <ChecklistSidebarItem
                  item={row}
                  expanded={false}
                  onExpand={vi.fn()}
                  onRequestRemoval={vi.fn()}
                  detail={null}
                  startingGap={false}
                  orderControl={control}
                  chips={(detailId) => (
                    <ChecklistQuickChips
                      title={row.title}
                      pr={pr}
                      prStatus="open"
                      remaining={0}
                      expanded={false}
                      detailId={detailId}
                      onShowAll={vi.fn()}
                    />
                  )}
                />
              )}
            />
          </MemoryRouter>
        </StrictMode>
      )
    }
    const { container, rerender } = render(paint([first, second]))
    const idle = [...container.querySelectorAll('[data-slot="goal-checklist-sortable-row"]')]
    expect(idle).toHaveLength(2)
    for (const row of idle) {
      expect(row.getAttribute('style') ?? '').not.toMatch(/translate/)
      expect(row.querySelectorAll('[data-slot="checklist-item-expand"]')).toHaveLength(1)
      expect(row.querySelectorAll('[data-slot="checklist-item-title"]')).toHaveLength(1)
    }
    expect(container.querySelector('[data-slot="checklist-item-title"]')?.textContent).toBe(first.title)

    fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder Document the risks' }), { key: 'ArrowUp' })
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ order: ['gap:docs', 'task:shop/one'] }))

    rerender(paint([{ ...first, title: 'plugin debug mode' }, second]))
    const rows = [...container.querySelectorAll('[data-slot="goal-checklist-sortable-row"]')]
    expect(rows).toHaveLength(2)
    expect(rows.flatMap((row) => [...row.querySelectorAll('[data-slot="checklist-item-expand"]')])).toHaveLength(2)
    expect(screen.queryByText('review plugin debug mode')).toBeNull()
    expect([...container.querySelectorAll('[data-slot="checklist-item-title"]')].map((node) => node.textContent)).toEqual([
      'plugin debug mode', 'Document the risks',
    ])
  })
})
