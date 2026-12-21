import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ openSaySomething: vi.fn() }))
vi.mock('./say-something-store', () => ({
  openSaySomething: store.openSaySomething,
  useSaySomethingOpen: () => false,
  useSayFlash: () => undefined,
}))

import { useKeyShortcut } from '@/lib/use-command-shortcut'

import { SaySomethingButton, SaySomethingHost } from './say-something-button'

afterEach(() => { cleanup(); store.openSaySomething.mockReset() })

describe('Do something shortcut (item-7d3375)', () => {
  it('C opens the composer when nothing is focused', () => {
    render(<SaySomethingHost />)
    fireEvent.keyDown(window, { key: 'c' })
    expect(store.openSaySomething).toHaveBeenCalledTimes(1)
  })

  it('does nothing while typing in an input, a textarea or a contenteditable', () => {
    render(<><SaySomethingHost /><input data-testid="i" /><textarea data-testid="t" /><div data-testid="e" contentEditable suppressContentEditableWarning /></>)
    for (const id of ['i', 't', 'e']) {
      const field = screen.getByTestId(id)
      field.focus()
      fireEvent.keyDown(field, { key: 'c' })
    }
    expect(store.openSaySomething).not.toHaveBeenCalled()
  })

  it('C opens the composer in place: the global new-task `c` does not also navigate', () => {
    const navigate = vi.fn()
    function GlobalNewTask() { useKeyShortcut('c', navigate); return null }
    // The global shortcut mounts first, as the command palette does above the new view.
    render(<><GlobalNewTask /><SaySomethingHost /></>)
    fireEvent.keyDown(document.body, { key: 'c' })
    expect(store.openSaySomething).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('does nothing with a modifier held', () => {
    render(<SaySomethingHost />)
    for (const mod of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey']) fireEvent.keyDown(window, { key: 'c', [mod]: true })
    expect(store.openSaySomething).not.toHaveBeenCalled()
  })

  it('shows C on the sidebar button', () => {
    render(<SaySomethingButton />)
    const button = document.querySelector<HTMLElement>('[data-slot="say-something-button"]')!
    expect(button.title).toBe('Do something (C)')
    expect(button.querySelector('[data-slot="say-something-shortcut"]')?.textContent).toBe('C')
  })
})
