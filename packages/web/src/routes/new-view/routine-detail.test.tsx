import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ManagerSummary, Routine as ReadModelRoutine, WorkflowsResponse } from '@open-mercato/cezar-api-client'

import { RoutineSheet } from './routine-detail'
import { routineFromReadModel, type Routine, type RoutineActions, type WorkspaceRoutines } from './routines-source'

vi.mock('./goals-source', () => ({ useWorkspaceGoals: () => ({ goals: [{ id: 'daily', title: 'Daily notes', done: false }] }) }))
vi.mock('@/api/queries', async (importOriginal) => ({ ...(await importOriginal<object>()), useProjects: () => ({ data: { projects: [] } }) }))
vi.mock('./routines-source', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  projectWorkflows: vi.fn(async () => ({
    workflows: [
      { name: 'quick-task', description: 'One step', steps: [], capabilities: {} },
      { name: 'triage', description: 'Sort issues', steps: [], capabilities: {} },
    ],
  }) as unknown as WorkflowsResponse),
}))

const workspace = { id: 'm1', name: 'Personal', jobs: [{ id: 'j1', name: 'Check', prompt: 'check my PRs', everyMinutes: 240, enabled: true }], connectedProjectIds: ['notes', 'site'] } as unknown as ManagerSummary
const names = new Map([['notes', 'notes'], ['site', 'site']])
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 }

const brief = (extra: Partial<ReadModelRoutine> = {}) => routineFromReadModel({
  id: 'automation:notes:a1',
  source: { kind: 'automation', projectId: 'notes', automationId: 'a1', automationKind: 'schedule' },
  managerId: 'm1',
  goalId: 'daily',
  name: 'Daily notes brief',
  enabled: true,
  pausedWithGoal: false,
  trigger: { kind: 'schedule', schedules: [{ type: 'daily', hour: 7, minute: 45 }], label: 'every day at 07:45' },
  target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: 'Summarise yesterday’s notes into three bullets.' },
  // The read model already answers a goal routine with no saved report as `every` (summary).
  reportMode: 'every',
  runs: [],
  week: WEEK,
  ...extra,
} as ReadModelRoutine, workspace, names)

const job = () => brief({
  id: 'job:j1',
  source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' },
  trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' },
  target: { kind: 'ask-manager', prompt: 'check my PRs' },
})

function mockActions(): RoutineActions {
  return {
    busy: false,
    setOn: vi.fn(async () => {}),
    runNow: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    createJob: vi.fn(async () => 'job:x'),
    createAutomation: vi.fn(async () => 'automation:notes:x'),
    setGoal: vi.fn(async () => {}),
    setReport: vi.fn(async () => {}),
    edit: vi.fn(async () => {}),
    moveToProject: vi.fn(async () => 'automation:site:b9'),
  }
}

function open(routine: Routine, actions = mockActions(), onOpen = vi.fn()) {
  const data: WorkspaceRoutines = { routines: [routine], loading: false, automationsOff: false, projects: [{ id: 'notes', name: 'notes' }, { id: 'site', name: 'site' }] }
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <RoutineSheet workspace={workspace} data={data} actions={actions} selected={routine.id} goalId={null} attention={null} onClose={() => {}} onOpen={onOpen} onShowOverlap={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { actions, onOpen, chip: (slot: string) => document.querySelector(`[data-slot="${slot}"]`) as HTMLElement }
}

describe('routine sheet: every chip of the sentence is editable', () => {
  afterEach(cleanup)

  it('reads a goal routine with no saved report as a summary', () => {
    const { chip } = open(brief())
    expect(chip('routine-chip-report').textContent).toBe('a summary of every run')
    fireEvent.click(chip('routine-chip-report'))
    expect(screen.getByRole('button', { name: /^Summary/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('picks days and time, saving each settled change', () => {
    const { actions, chip } = open(brief())
    expect(chip('routine-chip-when').textContent).toBe('Every day at 07:45')
    fireEvent.click(chip('routine-chip-when'))
    fireEvent.click(screen.getByRole('button', { name: 'Weekdays' }))
    expect(actions.edit).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { when: { k: 'weekdays', at: '07:45' } })
    const time = screen.getByLabelText('Time')
    fireEvent.change(time, { target: { value: '08:30' } })
    expect(actions.edit).toHaveBeenCalledTimes(1)
    fireEvent.blur(time)
    expect(actions.edit).toHaveBeenLastCalledWith(expect.anything(), { when: { k: 'weekdays', at: '08:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Weekly' }))
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '5' } })
    expect(actions.edit).toHaveBeenLastCalledWith(expect.anything(), { when: { k: 'weekly', day: 5, at: '08:30' } })
  })

  it('picks one of the project’s workflows', async () => {
    const { actions, chip } = open(brief())
    fireEvent.click(chip('routine-chip-workflow'))
    const select = screen.getByLabelText('Workflow') as HTMLSelectElement
    await waitFor(() => expect([...select.options].map((option) => option.value)).toEqual(['quick-task', 'triage']))
    fireEvent.change(select, { target: { value: 'triage' } })
    expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { workflow: 'triage' })
  })

  it('moves it to another of the workspace’s projects and follows it there', async () => {
    const { actions, chip, onOpen } = open(brief())
    fireEvent.click(chip('routine-chip-project'))
    const select = screen.getByLabelText('Project') as HTMLSelectElement
    expect([...select.options].map((option) => option.text)).toEqual(['notes', 'site'])
    fireEvent.change(select, { target: { value: 'site' } })
    expect(actions.moveToProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), 'site')
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('automation:site:b9'))
  })

  it('changes how it reports through the row’s report save', () => {
    const { actions, chip } = open(brief())
    fireEvent.click(chip('routine-chip-report'))
    fireEvent.click(screen.getByRole('button', { name: /^Silent/ }))
    expect(actions.setReport).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), 'silent')
    fireEvent.click(screen.getByRole('button', { name: /^Failures only/ }))
    expect(actions.setReport).toHaveBeenLastCalledWith(expect.anything(), 'fail')
  })

  it('shows the whole prompt and saves an edit', () => {
    const { actions, chip } = open(brief())
    fireEvent.click(chip('routine-chip-prompt'))
    const box = screen.getByLabelText('What should the task do each time?') as HTMLTextAreaElement
    expect(box.value).toBe('Summarise yesterday’s notes into three bullets.')
    const save = within(document.querySelector('[data-slot="routine-part-editor"]') as HTMLElement).getByRole('button', { name: 'Save' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(box, { target: { value: 'Summarise yesterday’s notes into five bullets.' } })
    fireEvent.click(save)
    expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { prompt: 'Summarise yesterday’s notes into five bullets.' })
  })

  it('edits a manager job’s interval and prompt; its answers always post', () => {
    const { actions, chip } = open(job())
    expect(chip('routine-chip-workflow')).toBeNull()
    expect(chip('routine-chip-report').tagName).toBe('SPAN')
    fireEvent.click(chip('routine-chip-when'))
    expect((screen.getByRole('button', { name: 'Daily' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: '60' } })
    expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }), { when: { k: 'every', minutes: 60 } })
    fireEvent.click(chip('routine-chip-prompt'))
    fireEvent.change(screen.getByLabelText('What should the manager do each time?'), { target: { value: 'check my PRs and issues' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(actions.edit).toHaveBeenLastCalledWith(expect.anything(), { prompt: 'check my PRs and issues' })
  })

  it('leaves a GitHub-event routine’s trigger to the automation editor', () => {
    const { chip } = open(brief({
      source: { kind: 'automation', projectId: 'notes', automationId: 'a1', automationKind: 'github' },
      trigger: { kind: 'github-event', events: ['issue.opened'], label: 'when an issue is opened' },
    } as Partial<ReadModelRoutine>))
    expect(chip('routine-chip-when').tagName).toBe('SPAN')
    expect(chip('routine-chip-workflow').tagName).toBe('BUTTON')
  })
})
