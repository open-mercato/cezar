import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NewViewPhoneProvider } from '../new-view-shell'
import { GoalChecklistOrderList } from './goal-checklist-order'

const mutateAsync = vi.hoisted(() => vi.fn(async ({ order }: { order: string[] }) => ({ goal: { checklistOrder: order } })))
vi.mock('./goal-data', () => ({ useReorderGoalChecklist: () => ({ mutateAsync, isPending: false }) }))

const rows = [{ id: 'task:shop/one', title: 'Check the release' }, { id: 'gap:docs', title: 'Document the risks' }]

function renderOrder(phone: boolean, savedOrder?: string[]) {
  return render(
    <NewViewPhoneProvider value={phone}>
      <GoalChecklistOrderList
        managerId="m1"
        goalId="g1"
        items={rows}
        savedOrder={savedOrder}
        renderRow={(row, control) => <div>{row.title}{control}</div>}
      />
    </NewViewPhoneProvider>,
  )
}

describe('goal checklist reorder controls', () => {
  beforeEach(() => { mutateAsync.mockClear() })
  afterEach(cleanup)

  it('preserves the input order until the user moves a focused row with the arrow keys', async () => {
    renderOrder(false)
    const [first, second] = screen.getAllByRole('button', { name: /^Reorder/ })
    expect(first?.getAttribute('aria-label')).toBe('Reorder Check the release')
    expect(second?.getAttribute('aria-keyshortcuts')).toBe('ArrowUp ArrowDown')
    fireEvent.keyDown(second!, { key: 'ArrowUp' })
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ order: ['gap:docs', 'task:shop/one'] }))
    await waitFor(() => expect(screen.getByText('Document the risks moved to position 1 of 2.')).toBeTruthy())
  })

  it('offers accessible phone moves with the boundary action disabled', async () => {
    renderOrder(true, ['missing', 'gap:docs'])
    const [first] = screen.getAllByRole('button', { name: /^Reorder/ })
    expect(first?.getAttribute('aria-label')).toBe('Reorder Document the risks')
    fireEvent.pointerDown(first!, { button: 0, ctrlKey: false, pointerType: 'touch' })
    expect(screen.getByRole('menuitem', { name: 'Move up' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }))
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ order: ['task:shop/one', 'gap:docs'] }))
  })
})
