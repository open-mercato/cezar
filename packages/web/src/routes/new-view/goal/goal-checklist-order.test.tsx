import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GoalChecklistOrderList } from './goal-checklist-order'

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
    expect(second?.getAttribute('aria-label')).toBe('Reorder Document the risks, work is running')
    expect(second?.getAttribute('title')).toContain('Work is running')
    expect(second?.getAttribute('aria-keyshortcuts')).toBe('Space ArrowUp ArrowDown')
    fireEvent.keyDown(second!, { key: 'ArrowUp' })
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ order: ['gap:docs', 'task:shop/one'] }))
    await waitFor(() => expect(screen.getByText('Document the risks moved to position 1 of 2.')).toBeTruthy())
  })

  it('offers accessible phone moves with the boundary action disabled', async () => {
    renderOrder(true, ['missing', 'gap:docs'])
    const [first] = screen.getAllByRole('button', { name: /^Reorder/ })
    expect(first?.getAttribute('aria-label')).toBe('Reorder Document the risks, work is running')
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
      'Reorder Restore checkout', 'Reorder Check the release', 'Reorder Document the risks, work is running',
    ])
  })
})
