import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChecklistSidebarItem } from './goal-checklist-sidebar-item'

afterEach(cleanup)

const item = { id: 'release-notes', title: 'Update the release notes for the new checkout flow', done: false, href: '/notes', gapId: 'notes' }

describe('ChecklistSidebarItem', () => {
  it('keeps the complete title and lets chips act independently of expansion', () => {
    const onExpand = vi.fn()
    const onChipClick = vi.fn()
    const props = {
      item,
      onExpand,
      onRequestRemoval: vi.fn(),
      detail: 'Release notes status',
      startingGap: false,
      chips: () => <button onClick={onChipClick}>Release notes task</button>,
    }
    const { rerender } = render(<ChecklistSidebarItem {...props} expanded={false} />, { wrapper: MemoryRouter })

    const title = screen.getByRole('button', { name: item.title })
    const chip = screen.getByRole('button', { name: 'Release notes task' })
    expect(title.getAttribute('aria-expanded')).toBe('false')
    expect(title.getAttribute('title')).toBe(item.title)
    expect(title.firstElementChild?.classList.contains('truncate')).toBe(true)
    const titleLine = title.closest('[data-slot="checklist-item-title-line"]')!
    expect(titleLine.nextElementSibling).toBe(chip)
    expect(screen.queryByText(props.detail)).toBeNull()
    fireEvent.click(chip)
    expect(onChipClick).toHaveBeenCalledOnce()
    expect(onExpand).not.toHaveBeenCalled()

    fireEvent.click(title)
    expect(onExpand).toHaveBeenCalledOnce()
    rerender(<ChecklistSidebarItem {...props} expanded />)
    expect(title.getAttribute('aria-expanded')).toBe('true')
    expect(title.textContent).toBe(item.title)
    expect(title.firstElementChild?.classList.contains('truncate')).toBe(false)
    expect(document.getElementById(title.getAttribute('aria-controls')!)?.textContent).toContain(props.detail)
    expect(screen.getByText(props.detail)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(item.href)
  })

  it('places the reorder handle before the read-only status and its associated title', () => {
    render(<ChecklistSidebarItem
      item={item}
      expanded={false}
      onExpand={vi.fn()}
      onRequestRemoval={vi.fn()}
      detail={null}
      startingGap={false}
      orderControl={<button type="button">Reorder {item.title}</button>}
    />, { wrapper: MemoryRouter })

    const handle = screen.getByRole('button', { name: `Reorder ${item.title}` })
    const status = screen.getByRole('img', { name: 'Open' })
    const title = screen.getByRole('button', { name: item.title, description: 'Open' })
    expect(handle.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(status.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('uses a touch hold to enter reorder mode without expanding the item', () => {
    vi.useFakeTimers()
    try {
      const onExpand = vi.fn()
      const onToggleReordering = vi.fn()
      render(<ChecklistSidebarItem
        item={item}
        expanded={false}
        onExpand={onExpand}
        onRequestRemoval={vi.fn()}
        detail={null}
        startingGap={false}
        onToggleReordering={onToggleReordering}
      />, { wrapper: MemoryRouter })
      const title = screen.getByRole('button', { name: item.title })
      expect(fireEvent.keyDown(title, { key: 'ArrowDown' })).toBe(true)
      expect(fireEvent.keyDown(title, { key: 'Enter', shiftKey: true })).toBe(true)
      expect(fireEvent.contextMenu(title, { button: 2 })).toBe(true)
      fireEvent.pointerDown(title, { button: 0, pointerType: 'mouse' })
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(title, { pointerType: 'mouse' })
      expect(onToggleReordering).not.toHaveBeenCalled()

      fireEvent.pointerDown(title, { button: 0, pointerType: 'touch' })
      fireEvent.scroll(document.body)
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(title, { pointerType: 'touch' })
      expect(onToggleReordering).not.toHaveBeenCalled()

      fireEvent.pointerDown(title, { button: 0, pointerType: 'touch' })
      const contextMenu = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch' })
      expect(fireEvent(title, contextMenu)).toBe(false)
      expect(onToggleReordering).not.toHaveBeenCalled()
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(title, { pointerType: 'touch' })
      fireEvent.click(title, { detail: 1 })
      expect(onToggleReordering).toHaveBeenCalledOnce()
      expect(onExpand).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps confirmation and start-task actions separate around the read-only status', () => {
    const props = {
      item,
      expanded: true,
      onExpand: vi.fn(),
      onRequestRemoval: vi.fn(),
      detail: null,
      onStartGap: vi.fn(),
    }
    const { rerender } = render(<ChecklistSidebarItem {...props} startingGap={false} />, { wrapper: MemoryRouter })

    const status = screen.getByRole('img', { name: 'Open' })
    fireEvent.touchStart(status)
    fireEvent.touchEnd(status)
    fireEvent.click(status)
    expect(props.onExpand).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${item.title}` }), { key: 'Enter' })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(screen.getByRole('alertdialog', { name: 'Remove this item?' })).toBeTruthy()
    expect(props.onRequestRemoval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
    expect(props.onRequestRemoval).not.toHaveBeenCalled()
    expect(props.onStartGap).toHaveBeenCalledOnce()

    rerender(<ChecklistSidebarItem {...props} startingGap />)
    const starting = screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement
    expect(starting.disabled).toBe(true)

    rerender(<ChecklistSidebarItem {...props} item={{ ...item, done: true }} startingGap={false} />)
    expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start task' })).toBeNull()
  })
})
