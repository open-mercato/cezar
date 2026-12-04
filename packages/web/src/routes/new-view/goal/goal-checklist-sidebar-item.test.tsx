import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { dueFirst } from './goal-checklist-order'
import { ChecklistDueChip, ChecklistSidebarItem } from './goal-checklist-sidebar-item'
import { deriveWhatsLeftItems } from './goal-whats-left'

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

  describe('a brief’s action items (#2616 item-ebb93d)', () => {
    const scope = { workspaceId: 'ws', goalId: 'notes' }
    const brief = (id: string, title: string, due: string | undefined, state: 'open' | 'done' = 'open') => ({
      id, title, state, routineId: 'job:brief', messageId: 'brief-2', evidence: 'Listed unchecked',
      ...(due ? { due } : {}), source: 'notes/2026-11-28.md', owner: 'me',
      ...(state === 'done' ? { doneAt: '2026-12-03T07:45:00.000Z' } : {}),
    })
    const goal = (routineItems: ReturnType<typeof brief>[]) => ({ title: 'Track personal tasks with daily briefs', routineItems })

    it('keeps the checklist open while the brief lists open items', () => {
      const items = deriveWhatsLeftItems(goal([
        brief('a', 'Finish the API contract tests', '2026-12-03'),
        brief('b', 'Renew the library card', undefined, 'done'),
      ]), [], undefined, scope)
      expect(items.filter((entry) => !entry.done).map((entry) => entry.title)).toEqual(['Finish the API contract tests'])
      expect(items[0]?.sourceHref).toBe('/ws/ws/goals/notes#message-brief-2')
    })

    it('renders one title, the due or overdue chip and a source link', () => {
      const [row] = deriveWhatsLeftItems(goal([brief('a', 'Finish the API contract tests', '2000-01-01')]), [], undefined, scope)
      render(<ChecklistSidebarItem item={row!} expanded={false} onExpand={vi.fn()} onRequestRemoval={vi.fn()} detail={null} startingGap={false} />, { wrapper: MemoryRouter })
      expect(screen.getAllByText('Finish the API contract tests')).toHaveLength(1)
      const chip = document.querySelector('[data-slot="goal-checklist-due"]')!
      expect(chip.getAttribute('data-due')).toBe('overdue')
      expect(chip.textContent).toMatch(/^Overdue · /)
      expect(chip.parentElement!.textContent).not.toMatch(/\bOpen\b/)
      const source = screen.getByRole('link', { name: 'Source' })
      expect(source.getAttribute('href')).toBe('/ws/ws/goals/notes#message-brief-2')
      expect(source.getAttribute('title')).toBe('notes/2026-11-28.md')
      cleanup()
      render(<ChecklistDueChip due="2026-12-04" today="2026-12-04" />)
      expect(screen.getByText('Due today').getAttribute('data-due')).toBe('today')
    })

    it('puts overdue, then due today, first and leaves a placed row where the user put it', () => {
      const rows = [
        { id: 'mine', title: 'Mine' },
        { id: 'later', title: 'Later', routine: { due: '2026-12-20' } },
        { id: 'today', title: 'Today', routine: { due: '2026-12-04' } },
        { id: 'late', title: 'Late', routine: { due: '2026-11-11' } },
        { id: 'placed', title: 'Placed late', routine: { due: '2026-11-01' } },
      ]
      expect(dueFirst(rows, undefined, '2026-12-04').map((row) => row.id)).toEqual(['placed', 'late', 'today', 'mine', 'later'])
      expect(dueFirst(rows, ['mine', 'placed'], '2026-12-04').map((row) => row.id)).toEqual(['late', 'today', 'mine', 'later', 'placed'])
    })
  })
})
