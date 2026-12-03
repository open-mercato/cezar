import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
      onToggle: vi.fn(),
      onDismiss: vi.fn(),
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

  it('places the reorder handle before the checkbox and title in reading order', () => {
    render(<ChecklistSidebarItem
      item={item}
      expanded={false}
      onExpand={vi.fn()}
      onToggle={vi.fn()}
      onDismiss={vi.fn()}
      detail={null}
      startingGap={false}
      orderControl={<button type="button">Reorder {item.title}</button>}
    />, { wrapper: MemoryRouter })

    const handle = screen.getByRole('button', { name: `Reorder ${item.title}` })
    const checkbox = screen.getByRole('checkbox', { name: `Mark ${item.title} done` })
    const title = screen.getByRole('button', { name: item.title })
    expect(handle.compareDocumentPosition(checkbox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(checkbox.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('preserves the checkbox, dismiss, and start-task actions', () => {
    const props = {
      item,
      expanded: true,
      onExpand: vi.fn(),
      onToggle: vi.fn(),
      onDismiss: vi.fn(),
      detail: null,
      onStartGap: vi.fn(),
    }
    const { rerender } = render(<ChecklistSidebarItem {...props} startingGap={false} />, { wrapper: MemoryRouter })

    fireEvent.click(screen.getByRole('checkbox', { name: `Mark ${item.title} done`, checked: false }))
    fireEvent.click(screen.getByRole('button', { name: `Dismiss ${item.title}` }))
    fireEvent.click(screen.getByRole('button', { name: 'Start task' }))
    expect(props.onToggle).toHaveBeenCalledOnce()
    expect(props.onDismiss).toHaveBeenCalledOnce()
    expect(props.onStartGap).toHaveBeenCalledOnce()

    rerender(<ChecklistSidebarItem {...props} startingGap />)
    const starting = screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement
    expect(starting.disabled).toBe(true)

    rerender(<ChecklistSidebarItem {...props} item={{ ...item, done: true }} startingGap={false} />)
    expect(screen.getByRole('checkbox', { name: `Mark ${item.title} not done`, checked: true })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start task' })).toBeNull()
  })
})
