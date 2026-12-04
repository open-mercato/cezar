import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useRowMenu } from './row-menu'

function Fixture({ onOpenRow, onLink }: { onOpenRow: () => void; onLink: () => void }) {
  const { open, press } = useRowMenu({ nativeLinkMenu: true, onOpenRow })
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
})
