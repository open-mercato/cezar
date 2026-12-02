import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { plainLine, RoutineLine } from './routines-page'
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

  it('says the report mode in words', () => {
    expect(plainLine(brief())).toMatch(/→ summary$/)
    expect(plainLine(brief({ reportMode: 'failure' }))).toMatch(/→ failures only$/)
    expect(plainLine(brief({ reportMode: 'silent' }))).toMatch(/→ silent$/)
  })

  it('lets the row change an automation’s report mode in place', () => {
    const setReport = vi.fn(async () => {})
    const onRow = vi.fn()
    render(<div onClick={onRow}><RoutineLine routine={brief()} actions={actionsWith(setReport)} /></div>)
    const picker = screen.getByRole('combobox', { name: 'How “Daily notes brief” reports' }) as HTMLSelectElement
    expect(picker.value).toBe('every')
    expect([...picker.options].map((option) => option.text)).toEqual(['summary', 'failures only', 'silent'])
    fireEvent.click(picker)
    fireEvent.change(picker, { target: { value: 'silent' } })
    expect(setReport).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), 'silent')
    expect(onRow).not.toHaveBeenCalled()
  })

  it('offers no choice for a manager job, whose answers always post', () => {
    const job = brief({ id: 'job:j1', source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' }, target: { kind: 'ask-manager', prompt: 'check' }, trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' } })
    render(<RoutineLine routine={job} actions={actionsWith()} />)
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText(/→ summary$/)).toBeTruthy()
  })
})
