import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { TASK_STATES, TASK_STATE_META } from '@/lib/task-state'

import { TaskStateDescription, TaskStateDot, TaskStateLegend, TaskStateLegendButton } from './task-state-dot'

afterEach(cleanup)

const dot = () => document.querySelector('[data-slot="task-state-dot"]') as HTMLElement

describe('TaskStateDot', () => {
  it('paints one named dot per state, with the word in its tooltip, pulsing only while in progress', () => {
    for (const state of TASK_STATES) {
      const word = TASK_STATE_META[state].label
      render(<TaskStateDot state={state} />)
      expect(dot().getAttribute('data-task-state')).toBe(state)
      expect(screen.getByRole('img', { name: word })).toBe(dot())
      expect(dot().className.includes('animate-pulse')).toBe(state === 'in_progress')
      // Never colour alone (WCAG 1.4.1): a bare dot always says its state word on hover or focus.
      fireEvent.focus(dot().parentElement!)
      expect(screen.getByRole('tooltip').textContent).toBe(word)
      cleanup()
    }
  })

  it('tells done and cancelled apart by name, not only by colour', () => {
    render(<><TaskStateDot state="done" /><TaskStateDot state="cancelled" /></>)
    expect(screen.getByRole('img', { name: 'Done' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Cancelled' })).toBeTruthy()
  })

  it('derives the state from a run when none is given', () => {
    render(<TaskStateDot run={{ status: 'failed', idleClosedAt: '2026-11-01T00:00:00Z' }} />)
    expect(dot().getAttribute('data-task-state')).toBe('closed_after_inactivity')
    // Closed after inactivity is a dashed ring, never a failure's solid red.
    expect(dot().className).toContain('border-dashed')
  })

  it('prints the word beside the dot only when asked, and says it once to assistive tech', () => {
    render(<TaskStateDot state="failed" showLabel />)
    const label = document.querySelector('[data-slot="task-state-dot-label"]') as HTMLElement
    expect(label.textContent).toBe('Failed')
    expect(label.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('img', { name: 'Failed' })).toBe(dot())
  })

  it('keeps the canonical shape under an overridden label', () => {
    render(<TaskStateDot state="queued" label="Queued #2" />)
    expect(dot().getAttribute('data-task-state')).toBe('queued')
    expect(dot().getAttribute('aria-label')).toBe('Queued #2')
  })
})

describe('TaskStateDot decorative', () => {
  it('stays out of the accessibility tree beside a word that already says the state', () => {
    render(<span>In progress<TaskStateDot state="in_progress" decorative /></span>)
    expect(dot().getAttribute('aria-hidden')).toBe('true')
    expect(dot().getAttribute('role')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.focus(dot().parentElement!)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})

describe('TaskStateDescription', () => {
  it('describes a row link with the state name, hidden from sight', () => {
    render(
      <>
        <a href="/tasks/x" aria-describedby="d1">Fix it</a>
        <TaskStateDescription id="d1" run={{ status: 'review' }} />
      </>,
    )
    expect(screen.getByRole('link', { name: 'Fix it', description: 'Waiting on you' })).toBeTruthy()
  })
})

describe('TaskStateLegend', () => {
  it('lists all seven states in order, plus the routine mark note', () => {
    render(<TaskStateLegend />)
    const rows = [...document.querySelectorAll('[data-slot="task-state-legend-row"]')]
    expect(rows.map((row) => row.getAttribute('data-task-state'))).toEqual([...TASK_STATES])
    expect(rows[0]?.textContent).toContain(TASK_STATE_META.queued.description)
    expect(screen.getByText(/had nothing to do/)).toBeTruthy()
  })

  it('opens from the calm ⓘ button', () => {
    render(<TaskStateLegendButton />)
    expect(document.querySelector('[data-slot="task-state-legend"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'What the dots mean' }))
    const legend = document.querySelector('[data-slot="task-state-legend"]') as HTMLElement
    expect(within(legend).getByRole('heading', { name: 'Task states' })).toBeTruthy()
  })
})
