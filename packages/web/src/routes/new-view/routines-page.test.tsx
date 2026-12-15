import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { plainLine, RoutineLine, routineMenuItems, RowButtons } from './routines-page'
import { routineFromReadModel, type RoutineActions } from './routines-source'

const workspace = { id: 'm1', name: 'Personal', jobs: [], connectedProjectIds: ['notes'] } as unknown as ManagerSummary
const names = new Map([['notes', 'notes']])
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 }

const brief = (extra: Partial<ReadModelRoutine> = {}) => routineFromReadModel({
  id: 'automation:notes:a1',
  source: { kind: 'automation', projectId: 'notes', automationId: 'a1', automationKind: 'schedule' },
  managerId: 'm1',
  goalId: 'daily',
  name: 'Daily notes brief',
  enabled: true,
  pausedWithGoal: false,
  trigger: { kind: 'schedule', schedules: [{ type: 'daily', at: '07:45' }], label: 'Every day at 07:45' },
  target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: 'brief' },
  reportMode: 'every',
  runs: [],
  week: WEEK,
  ...extra,
} as ReadModelRoutine, workspace, names)

const actionsWith = (setReport = vi.fn(async () => {})) => ({ setReport, busy: false } as unknown as RoutineActions)

describe('routine line (#uc=goal-routines)', () => {
  afterEach(cleanup)
  // Radix Select scrolls its item into view; jsdom has none.
  beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })

  it('says the report mode in words', () => {
    expect(plainLine(brief())).toMatch(/→ summary$/)
    expect(plainLine(brief({ reportMode: 'failure' }))).toMatch(/→ failures only$/)
    expect(plainLine(brief({ reportMode: 'silent' }))).toMatch(/→ silent$/)
  })

  it('lets the row change an automation’s report mode in place', async () => {
    const setReport = vi.fn(async () => {})
    render(<RoutineLine routine={brief()} actions={actionsWith(setReport)} />)
    const picker = screen.getByRole('combobox', { name: 'How “Daily notes brief” reports' })
    expect(picker.textContent).toContain('summary')
    fireEvent.click(picker)
    const options = await screen.findAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['summary', 'failures only', 'silent'])
    fireEvent.click(screen.getByRole('option', { name: 'silent' }))
    await waitFor(() => expect(setReport).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), 'silent'))
  })

  it('offers no choice for a manager job, whose answers always post', () => {
    const job = brief({ id: 'job:j1', source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' }, target: { kind: 'ask-manager', prompt: 'check' }, trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' } })
    render(<RoutineLine routine={job} actions={actionsWith()} />)
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText(/→ summary$/)).toBeTruthy()
  })
})

describe('row Run now', () => {
  afterEach(cleanup)
  const row = (routine: ReturnType<typeof brief>, phone: boolean, runNow = vi.fn(async () => {})) => {
    render(<MemoryRouter><RowButtons routine={routine} actions={{ runNow, busy: false } as unknown as RoutineActions} phone={phone} onOpen={() => {}} /></MemoryRouter>)
    return runNow
  }
  const job = () => brief({ id: 'job:j1', source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' }, target: { kind: 'ask-manager', prompt: 'check' }, trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' } })

  it('offers the first run in the menu and uses the routine’s run action', () => {
    const routine = job()
    const runNow = vi.fn(async () => {})
    const actions = { ...actionsWith(), runNow }
    const items = routineMenuItems(routine, actions, vi.fn(), vi.fn())
    const start = items.find((item) => item.label === 'Run now')
    expect(start?.disabled).toBe(false)
    start?.onSelect()
    expect(runNow).toHaveBeenCalledWith(routine)
    expect(routineMenuItems({ ...routine, pending: true }, actions, vi.fn(), vi.fn()).some((item) => item.label === 'Run now')).toBe(false)
  })

  it('offers Run now on a manager job that never ran, on desktop and phone', async () => {
    const runNow = row(job(), false)
    fireEvent.click(screen.getByRole('button', { name: 'Run now' }))
    await waitFor(() => expect(runNow).toHaveBeenCalledTimes(1))
    cleanup()
    row(job(), true)
    expect(screen.getByRole('button', { name: 'Run now' })).toBeTruthy()
  })

  it('shows Running, disabled, while the routine has a queued run', () => {
    row(brief({ runs: [{ id: 'r1', at: '2026-12-01T10:00:00Z', outcome: 'queued', summary: '', destination: { kind: 'none', label: 'here' } }] }), false)
    expect((screen.getByRole('button', { name: 'Running' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
