import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { NewViewPhoneProvider } from './new-view-shell'
import { RowMenu, useRowMenu } from './row-menu'

function Fixture({ onOpenRow, onLink }: { onOpenRow: () => void; onLink: () => void }) {
  const { open, press } = useRowMenu({ onOpenRow })
  return (
    <>
      <div {...press}>
        <span>Row details</span>
        <a href="#task" onClick={onLink}>Open task</a>
        <input aria-label="Note" />
        <select aria-label="State"><option>Ready</option></select>
        <details><summary>More details</summary></details>
        <div role="button" tabIndex={0}><span>Action</span></div>
        {open ? <span>Menu open</span> : null}
      </div>
      <span>Outside text</span>
    </>
  )
}

function selectText(node: Node, start: number, end: number) {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  cleanup()
})

describe('row menu activation', () => {
  it('ignores a pointer click after selecting row text but allows normal and keyboard activation', () => {
    const onOpenRow = vi.fn()
    const onLink = vi.fn()
    render(<Fixture onOpenRow={onOpenRow} onLink={onLink} />)
    const details = screen.getByText('Row details')
    selectText(details.firstChild!, 0, 3)
    fireEvent.click(details, { detail: 1 })
    expect(onOpenRow).not.toHaveBeenCalled()

    fireEvent.click(details, { detail: 0 })
    selectText(screen.getByText('Outside text').firstChild!, 0, 7)
    fireEvent.click(details, { detail: 1 })
    expect(onOpenRow).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('link', { name: 'Open task' }), { detail: 1 })
    expect(onOpenRow).toHaveBeenCalledTimes(2)
    expect(onLink).toHaveBeenCalledOnce()

    fireEvent.contextMenu(details, { button: 2 })
    expect(screen.getByText('Menu open')).toBeTruthy()
    expect(onOpenRow).toHaveBeenCalledTimes(2)
  })

  it('leaves form controls and nested button content to handle their own click', () => {
    const onOpenRow = vi.fn()
    render(<Fixture onOpenRow={onOpenRow} onLink={vi.fn()} />)
    for (const control of [screen.getByRole('textbox'), screen.getByRole('combobox'), screen.getByText('More details'), screen.getByText('Action')]) {
      fireEvent.click(control, { detail: 1 })
    }
    expect(onOpenRow).not.toHaveBeenCalled()
    expect(screen.getByText('More details').closest('details')?.open).toBe(true)
  })

  it('defaults to nativeLinkMenu so right-clicking a link keeps the browser menu while non-link right-click and touch hold open the row menu', () => {
    vi.useFakeTimers()
    try {
      render(<Fixture onOpenRow={vi.fn()} onLink={vi.fn()} />)
      const link = screen.getByRole('link', { name: 'Open task' })
      expect(fireEvent.contextMenu(link, { button: 2 })).toBe(true)
      expect(screen.queryByText('Menu open')).toBeNull()

      fireEvent.pointerDown(link, { button: 0, pointerType: 'touch' })
      act(() => vi.advanceTimersByTime(450))
      expect(screen.getByText('Menu open')).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders phone sheet items as plain buttons inside the dialog without menu roles', () => {
    const onOpen = vi.fn()
    const onDelete = vi.fn()
    const onOpenChange = vi.fn()
    render(
      <NewViewPhoneProvider value={true}>
        <RowMenu
          label="More for Delivery"
          title="Delivery"
          open={true}
          onOpenChange={onOpenChange}
          items={[
            { key: 'open', label: 'Open goal', slot: 'goal-menu-open', onSelect: onOpen },
            { key: 'delete', label: 'Delete', slot: 'goal-menu-delete', separated: true, destructive: true, onSelect: onDelete },
          ]}
        />
      </NewViewPhoneProvider>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Delivery' })
    expect(within(dialog).queryByRole('menu')).toBeNull()
    expect(within(dialog).queryAllByRole('menuitem')).toHaveLength(0)
    expect(within(dialog).getByRole('separator')).toBeTruthy()

    const openBtn = within(dialog).getByRole('button', { name: 'Open goal' })
    expect(openBtn.dataset.slot).toBe('goal-menu-open')
    fireEvent.click(openBtn)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onOpen).toHaveBeenCalledOnce()

    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' })
    fireEvent.click(cancelBtn)
    expect(onOpenChange).toHaveBeenCalledTimes(2)
  })
})
