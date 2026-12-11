import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { RunRecord } from '@open-mercato/cezar-api-client'

import { createQueryClient } from '@/api/query-client'
import { TasksOverview } from './tasks-overview'

/**
 * The calmer table (spec: attention-first cockpit (2026-11-11), Proposals 7 and 9): status colour
 * only where the state is open, row controls on hover or in selection mode, fold chevrons on
 * header hover, one Columns menu, Mem folded for new users.
 */

const NOW = Date.parse('2026-11-11T14:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()

let seq = 0
function run(over: Partial<RunRecord> = {}): RunRecord {
  seq += 1
  return {
    id: `r${seq}`,
    title: `Task ${seq}`,
    workflow: 'default',
    task: `task ${seq}`,
    status: 'done',
    createdAt: ago(60_000),
    finishedAt: ago(30_000),
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

function renderOverview(props: Partial<ComponentProps<typeof TasksOverview>> = {}) {
  render(
    <QueryClientProvider client={createQueryClient()}>
    <MemoryRouter>
      <TasksOverview
        runs={[]}
        view="active"
        now={NOW}
        onViewChange={vi.fn()}
        onArchiveFinished={vi.fn()}
        onMarkAllRead={vi.fn()}
        onRename={vi.fn()}
        {...props}
      />
    </MemoryRouter>
    </QueryClientProvider>,
  )
}

const tableRow = (id: string) => document.querySelector(`[data-slot="task-table-row"][data-run-id="${id}"]`) as HTMLElement
const card = (id: string) => document.querySelector(`[data-slot="task-card"][data-run-id="${id}"]`) as HTMLElement

afterEach(cleanup)

describe('status grammar', () => {
  it('a done, cancelled or idle-closed row wears the quiet task-state dot and no word; open states keep dot + word', () => {
    renderOverview({
      runs: [
        run({ id: 'done', title: 'Done task' }),
        run({ id: 'cancelled', status: 'cancelled' }),
        run({ id: 'idle', status: 'failed', idleClosedAt: ago(30_000) }),
        run({ id: 'review', status: 'review' }),
        run({ id: 'running', status: 'running' }),
        run({ id: 'failed', status: 'failed' }),
      ],
    })
    // One canonical dot per state (`#uc=task-states`); the name rides on the dot and the title.
    const expected = {
      done: { state: 'done', label: 'Done' },
      cancelled: { state: 'cancelled', label: 'Cancelled' },
      idle: { state: 'closed_after_inactivity', label: 'Closed after inactivity · write to reopen it' },
    } as const
    for (const id of ['done', 'cancelled', 'idle'] as const) {
      const cell = tableRow(id).querySelector('td[data-column-id="status"]') as HTMLElement
      expect(cell.querySelector('[data-slot="pill"]')).toBeNull()
      expect(cell.textContent).toBe('')
      const dot = cell.querySelector('[data-slot="status-quiet"] [data-slot="task-state-dot"]') as HTMLElement
      expect(dot.getAttribute('data-task-state')).toBe(expected[id].state)
      // The word survives for assistive tech: the dot is a named image…
      expect(within(cell).getByRole('img', { name: expected[id].label })).toBe(dot)
      // …and the title link is described by it, without a tab stop per dot.
      expect(within(tableRow(id)).getByRole('link', { description: expected[id].label })).toBeTruthy()
      expect(within(card(id)).getByRole('link', { description: expected[id].label })).toBeTruthy()
      // The same grammar on the card.
      expect(card(id).querySelector('[data-slot="pill"]')).toBeNull()
      expect(card(id).querySelector('[data-slot="status-quiet"] [data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe(expected[id].state)
      // Active view: the dot only, the word stays off (owner design).
      expect(tableRow(id).querySelector('[data-slot="task-state-dot-label"]')).toBeNull()
    }
    // Closed after inactivity is a dashed ring, never a failure's solid red.
    expect(tableRow('idle').querySelector('[data-slot="task-state-dot"]')?.className).toContain('border-dashed')
    expect(within(tableRow('done')).getByRole('link', { name: /^Done task/, description: 'Done' })).toBeTruthy()
    expect(tableRow('review').querySelector('[data-slot="pill"]')?.textContent).toBe('Waiting on you')
    expect(tableRow('running').querySelector('[data-slot="pill"]')?.textContent).toBe('In progress')
    expect(tableRow('failed').querySelector('[data-slot="pill"]')?.textContent).toBe('Failed')
    expect(tableRow('failed').querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('failed')
    // An open row's link is not described: its pill already says the word.
    expect(within(tableRow('review')).getAllByRole('link')[0]?.getAttribute('aria-describedby')).toBeNull()
  })

  it('the Archived view prints the word beside the dot, where outcomes mix', () => {
    renderOverview({
      view: 'archived',
      runs: [
        run({ id: 'arc-failed', status: 'failed', archived: true }),
        run({ id: 'arc-done', archived: true }),
        run({ id: 'arc-cancelled', status: 'cancelled', archived: true }),
        run({ id: 'arc-review', status: 'review', archived: true }),
      ],
    })
    const cell = (id: string) => tableRow(id).querySelector('td[data-column-id="status"]') as HTMLElement
    expect(cell('arc-failed').querySelector('[data-slot="pill"]')).toBeNull()
    const failed = cell('arc-failed').querySelector('[data-slot="status-quiet"] [data-slot="task-state-dot"]')
    expect(failed?.getAttribute('data-task-state')).toBe('failed')
    expect(cell('arc-failed').textContent).toBe('Failed')
    expect(cell('arc-done').textContent).toBe('Done')
    expect(cell('arc-cancelled').textContent).toBe('Cancelled')
    // Said once to assistive tech: the image names it, the printed word is aria-hidden.
    expect(within(cell('arc-failed')).getByRole('img', { name: 'Failed' })).toBeTruthy()
    expect(cell('arc-failed').querySelector('[data-slot="task-state-dot-label"]')?.getAttribute('aria-hidden')).toBe('true')
    // Archive is quiet whatever the state, so a review row prints its word beside the dot too.
    expect(cell('arc-review').querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('waiting_on_you')
    expect(cell('arc-review').textContent).toBe('Waiting on you')
  })

  it('a queued row keeps its hollow dot and word; the quiet dot sits on the pill dot\'s line', () => {
    renderOverview({ runs: [run({ id: 'q', status: 'queued' }), run({ id: 'd' })] })
    expect(tableRow('q').querySelector('[data-slot="pill"] [data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe('queued')
    // Same horizontal padding as the pill, so every row's dot lines up down the column.
    expect(tableRow('d').querySelector('[data-slot="status-quiet"]')?.className).toContain('px-2.5')
  })
})

describe('row controls — revealed on hover, focus, or in selection mode', () => {
  it('hides the leading controls until hover/focus, and the toolbar Select keeps them shown', () => {
    renderOverview({ runs: [run({ id: 'a', title: 'Alpha' }), run({ id: 'b', title: 'Beta' })], onTaskAction: vi.fn().mockResolvedValue(undefined) })
    const controls = (id: string) => tableRow(id).querySelector('[data-slot="row-controls"]') as HTMLElement
    // The column reserves the checkbox only; the quick actions float beside it on hover, so
    // neither the hover nor Select shifts the row (owner review, 2026-11-12).
    expect(document.querySelector('col[data-column-id="controls"]')?.getAttribute('style')).toContain('36px')
    const quick = controls('a').querySelector('[data-slot="row-quick-actions"]') as HTMLElement
    expect(quick.className).toContain('absolute')
    expect(quick.className).toContain('group-hover/row:opacity-100')
    // Invisible must also mean untappable: a touch tablet never hovers, and a tap on the status
    // cell must not land on an Archive it cannot see. Pointer events come back with the reveal.
    expect(quick.className.split(/\s+/)).toContain('pointer-events-none')
    expect(quick.className).toContain('group-hover/row:pointer-events-auto')
    expect(quick.className).toContain('group-focus-within/row:pointer-events-auto')
    expect(within(quick).getByRole('button', { name: 'Archive: Alpha' })).toBeTruthy()

    // jsdom has no hover: the classes are the contract, measured in Chromium on the PR.
    expect(controls('a').className).toContain('opacity-0')
    expect(controls('a').className).toContain('group-hover/row:opacity-100')
    expect(controls('a').className).toContain('group-focus-within/row:opacity-100')
    // Still in the DOM, so the keyboard reaches the checkbox without a pointer.
    expect(within(controls('a')).getByRole('checkbox', { name: 'Select Alpha' })).toBeTruthy()

    const toggle = screen.getByRole('button', { name: 'Select' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    expect(controls('a').className).not.toContain('opacity-0')
    expect(controls('a').getAttribute('data-selection-mode')).toBe('true')
    expect(controls('b').getAttribute('data-selection-mode')).toBe('true')
    fireEvent.click(toggle)
    expect(controls('a').className).toContain('opacity-0')
  })

  it('a picked row puts the table in selection mode on its own, and the bulk actions still work', async () => {
    const onTaskAction = vi.fn().mockResolvedValue(undefined)
    renderOverview({ runs: [run({ id: 'a', title: 'Alpha' }), run({ id: 'b', title: 'Beta' })], onTaskAction })
    fireEvent.click(within(tableRow('a')).getByRole('checkbox', { name: 'Select Alpha' }))
    expect(tableRow('b').querySelector('[data-slot="row-controls"]')?.className).not.toContain('opacity-0')
    expect(screen.getByText('1 selected')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Mark read (1)' }))
    await waitFor(() => expect(onTaskAction).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 'read'))
  })

  it('shows no "Select tasks" bar before anything is picked', () => {
    renderOverview({ runs: [run({ id: 'a' })], onTaskAction: vi.fn() })
    expect(screen.queryByText('Select tasks')).toBeNull()
    expect(screen.queryByRole('button', { name: /Archive \(/ })).toBeNull()
  })
})

describe('column headers and the Columns menu', () => {
  it('keeps the fold chevrons for header hover/focus, with the same accessible names', () => {
    renderOverview({ runs: [run({ id: 'a' })], expandedColumns: { branch: false } })
    const fold = screen.getByRole('button', { name: 'Fold Workflow column', pressed: true })
    const chevron = fold.querySelector('svg.lucide-chevrons-left') as SVGElement
    expect(chevron.getAttribute('class')).toContain('opacity-0')
    expect(chevron.getAttribute('class')).toContain('group-hover/th:opacity-70')
    expect(chevron.getAttribute('class')).toContain('group-focus-within/th:opacity-70')
    expect(screen.getByRole('button', { name: 'Expand Branch column', pressed: false })).toBeTruthy()
  })

  it('keeps Mem open by default (as main had it, so no existing user loses it) and respects a stored fold', () => {
    renderOverview({ runs: [run({ id: 'a' })] })
    expect(screen.getByRole('button', { name: 'Fold Mem column', pressed: true })).toBeTruthy()
    cleanup()
    renderOverview({ runs: [run({ id: 'a' })], expandedColumns: { memory: false } })
    expect(screen.getByRole('button', { name: 'Expand Mem column', pressed: false })).toBeTruthy()
  })

  it('one Columns menu lists every foldable column with its state, toggles through the same controller, and resets', async () => {
    const onToggleColumn = vi.fn()
    renderOverview({ runs: [run({ id: 'a' })], expandedColumns: { branch: true, memory: false }, onToggleColumn })
    const trigger = screen.getByRole('button', { name: 'Columns' })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.click(trigger)
    const items = await screen.findAllByRole('menuitemcheckbox')
    expect(items.map((item) => item.textContent)).toEqual(['Workflow', 'Branch', '±', 'Ref', 'IN / OUT', 'Cost', 'Plan limit', 'CPU', 'Mem', 'Updated'])
    expect(items.find((item) => item.textContent === 'Branch')?.getAttribute('aria-checked')).toBe('true')
    expect(items.find((item) => item.textContent === 'Mem')?.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(items.find((item) => item.textContent === 'Cost') as HTMLElement)
    expect(onToggleColumn).toHaveBeenCalledWith('cost')
    // Reset: every column off its default flips back — Branch and Mem here, nothing else.
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.click(trigger)
    const reset = await screen.findByRole('menuitem', { name: 'Reset to defaults' })
    fireEvent.click(reset)
    expect(onToggleColumn.mock.calls.map(([id]) => id)).toEqual(['cost', 'branch', 'memory'])
  })

  it('gives the Task column the flexible remainder of a fixed table layout', () => {
    renderOverview({ runs: [run({ id: 'a' })] })
    const table = document.querySelector('[data-slot="tasks-table"] table') as HTMLElement
    expect(table.className).toContain('table-fixed')
    expect(document.querySelector('col[data-column-id="task"]')?.getAttribute('style')).toBeFalsy()
    expect(document.querySelector('col[data-column-id="branch"]')?.getAttribute('style')).toContain('width')
  })
})
