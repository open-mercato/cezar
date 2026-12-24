import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { scheduleTimingIssue, type AutomationDetailResponse, type AutomationLogRecord, type ManagerSummary, type Routine as ReadModelRoutine, type WorkflowsResponse } from '@open-mercato/cezar-api-client'

import { ApiError, getAutomationLog, getAutomationScript, retryAutomationReceipt, tryPrepareScript } from '@/api/client'
import { createGoal } from '@/api/goals'
import { toast } from '@/components/ui/toaster'

import { RoutineSheet, RoutineWhen } from './routine-detail'
import type { Attention } from './routines-model'
import { RoutinesPage } from './routines-page'
import { GoalRoutineSidecard, goalRoutineHref } from './goal/goal-routines'
import { fetchAutomationProposal, projectWorkflows, readRoutineAutomation, routineFromReadModel, useRoutineActions, useWorkspaceRoutines, type Routine, type RoutineActions, type WorkspaceRoutines } from './routines-source'

vi.mock('@open-mercato/cezar-api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@open-mercato/cezar-api-client')>()
  return { ...actual, scheduleTimingIssue: vi.fn(actual.scheduleTimingIssue) }
})

vi.mock('./goals-source', () => ({ useWorkspaceGoals: () => ({ goals: [{ id: 'daily', title: 'Daily notes', done: false }] }) }))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<object>()), createGoal: vi.fn(async () => ({ goal: { id: 'g-new', title: 'New' } })) }))
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  getSkillsForProject: vi.fn(async () => [
    { name: 'sample-summary', description: 'Summarize notes' },
    { name: 'sample-review', description: 'Review notes' },
  ]),
  getAutomationLog: vi.fn(async () => ({ records: [], runs: {} })),
  getAutomationScript: vi.fn(async () => ({ files: [] })),
  retryAutomationReceipt: vi.fn(async () => ({ receiptId: 'receipt-1', preparing: true })),
  tryPrepareScript: vi.fn(),
}))
vi.mock('@/components/ui/toaster', async (importOriginal) => ({ ...(await importOriginal<object>()), toast: vi.fn() }))
vi.mock('@/api/queries', async (importOriginal) => ({ ...(await importOriginal<object>()), useProjects: () => ({ data: { projects: [] } }) }))
vi.mock('./routines-source', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readRoutineAutomation: vi.fn(),
  // Pending unless a case answers it: the Cost section stays out of the other cases' way.
  fetchAutomationProposal: vi.fn(() => new Promise(() => {})),
  useRoutineActions: vi.fn(),
  useWorkspaceRoutines: vi.fn(),
  projectWorkflows: vi.fn(async () => ({
    workflows: [
      { name: 'quick-task', description: 'One step', steps: [], capabilities: {} },
      { name: 'triage', description: 'Sort issues', steps: [], capabilities: {} },
    ],
  }) as unknown as WorkflowsResponse),
}))

const workspace = { id: 'm1', name: 'Personal', jobs: [{ id: 'j1', name: 'Check', prompt: 'check my PRs', everyMinutes: 240, enabled: true }], connectedProjectIds: ['notes', 'site'] } as unknown as ManagerSummary
const names = new Map([['notes', 'notes'], ['site', 'site']])
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0, waiting: 0 }
const scriptDefinition = (prepare: NonNullable<AutomationDetailResponse['automation']['prepare']>, prompt = '', enabled = true): AutomationDetailResponse => ({
  automation: { id: 'a1', revision: 1, name: 'Sample audit', kind: 'schedule', enabled, prepare,
    task: { prompt }, schedule: { type: 'daily', hour: 5 }, createdAt: '2026-12-01T04:00:00.000Z', updatedAt: '2026-12-01T04:00:00.000Z' },
})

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
    changeRepos: vi.fn(async () => ({ projects: ['notes'] })),
  }
}

// Radix Select scrolls its item into view; jsdom has none.
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })

/** The cockpit's Select (not native): read the offered labels, or pick one. */
async function optionsOf(label: string): Promise<string[]> {
  fireEvent.click(screen.getByLabelText(label))
  const labels = (await screen.findAllByRole('option')).map((option) => option.textContent ?? '')
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
  return labels
}
async function pick(label: string, option: string | RegExp) {
  fireEvent.click(screen.getByLabelText(label))
  fireEvent.click(await screen.findByRole('option', { name: option }))
  await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
}

function open(routine: Routine, actions = mockActions(), onOpen = vi.fn(), selected: string = routine.id, options: { goalId?: string; canEditScripts?: boolean; attention?: Attention; onClose?: () => void } = {}) {
  const data: WorkspaceRoutines = { routines: [routine], loading: false, automationsOff: false, canEditScripts: options.canEditScripts ?? true, projects: [{ id: 'notes', name: 'notes' }, { id: 'site', name: 'site' }] }
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <RoutineSheet workspace={workspace} data={data} actions={actions} selected={selected} goalId={options.goalId ?? null} attention={options.attention ?? null} onClose={options.onClose ?? (() => {})} onOpen={onOpen} onShowOverlap={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { actions, onOpen, chip: (slot: string) => document.querySelector(`[data-slot="${slot}"]`) as HTMLElement }
}

describe('routine sheet: every chip of the sentence is editable', () => {
  afterEach(cleanup)

  it('says a slot that came due is due now, and never prints a malformed next run', () => {
    expect(open(brief({ nextRunAt: '2026-01-01T08:00:00.000Z' })).chip('routine-status').textContent).toBe('Next run: due now')
    cleanup()
    expect(open(brief({ nextRunAt: 'not-a-date' })).chip('routine-status').textContent).toBe('On')
    expect(screen.queryByText(/Invalid Date/)).toBeNull()
  })

  it('edits the inline Prompt with several skills and keeps the edit on a failed save', async () => {
    const definition = scriptDefinition({ run: 'echo sample' }, 'Summarise the notes.').automation
    const steps = [{ id: 'sum', name: 'Summarise', skill: 'sample-summary' }, { id: 'test', command: 'npm test' }]
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce({ automation: { ...definition, task: { ...definition.task, steps } } })
    const { chip, actions } = open(brief({ target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: 'Summarise the notes.',
      steps: [steps[0]!, { id: 'test', check: true }] } }), mockActions(), undefined, undefined, { canEditScripts: false })
    expect(chip('routine-chip-workflow').textContent).toBe('run its 2 steps')
    fireEvent.click((await screen.findByText('Summarise')).closest('button')!)
    expect(screen.getAllByRole('radio').map(button => button.textContent)).toEqual(['Prompt', 'Script', 'Workflow', 'Command'])
    expect(screen.getByRole('link', { name: 'Open skills' }).getAttribute('href')).toBe('/p/notes/skills')
    await pick('Add a skill', /sample-review/)
    vi.mocked(actions.edit).mockRejectedValueOnce(new Error('Save failed'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Save failed')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(actions.edit).toHaveBeenLastCalledWith(expect.anything(), {
      steps: [{ id: 'sum', name: 'Summarise', prompt: '{{task}}', skills: ['sample-summary', 'sample-review'] }, steps[1]], stepsRevision: 1,
    }))
  })

  it('reads a goal routine with no saved report as a summary', () => {
    const { chip } = open(brief())
    expect(chip('routine-chip-report').textContent).toBe('a summary of every run')
    fireEvent.click(chip('routine-chip-report'))
    expect(screen.getByRole('button', { name: /^Summary/ }).getAttribute('aria-pressed')).toBe('true')
  })

  it('edits the schedule in Daily and closes it with one save', async () => {
    const { actions, chip } = open(brief())
    expect(chip('routine-chip-when').textContent).toBe('Every day at 07:45')
    fireEvent.click(chip('routine-chip-when'))
    expect(document.querySelector('[data-slot="schedule-sentence"]')?.textContent).toBe('Every day at 07:45')
    expect(screen.queryByRole('button', { name: /^(Undo|Done)$/ })).toBeNull()
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save schedule' })
    expect(save.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'weekdays' }))
    fireEvent.click(screen.getByRole('button', { name: 'Friday' }))
    expect(actions.edit).not.toHaveBeenCalled()
    fireEvent.click(save)
    expect(actions.edit).toHaveBeenCalledTimes(1)
    expect(actions.edit).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { when: { k: 'schedule', schedules: [{ type: 'cron', expr: '45 7 * * 1-4' }] } })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save schedule' })).toBeNull())
    expect(chip('routine-chip-when').textContent).toBe('Mon, Tue, Wed, Thu at 07:45')
  })

  it('puts the chip back on the stored schedule when the server refuses the save', async () => {
    const actions = { ...mockActions(), edit: vi.fn(async () => { throw new Error('automation revision conflict') }) }
    const { chip } = open(brief(), actions)
    fireEvent.click(chip('routine-chip-when'))
    fireEvent.click(screen.getByRole('button', { name: 'weekdays' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(chip('routine-chip-when').textContent).toBe('Weekdays at 07:45')
    await waitFor(() => expect(chip('routine-chip-when').textContent).toBe('Every day at 07:45'))
    expect(screen.getByRole('button', { name: 'Save schedule' })).toBeTruthy()
  })

  it('shows a cron schedule as its sentence and saves the last day of the month', () => {
    const { actions, chip } = open(brief({ trigger: { kind: 'schedule', schedules: [{ type: 'cron', expr: '0 18 L * *' }], timeZone: 'Asia/Tokyo', label: 'cron' } } as Partial<ReadModelRoutine>))
    expect(chip('routine-chip-when').textContent).toBe('On the last day of every month at 18:00 (Asia/Tokyo)')
    fireEvent.click(chip('routine-chip-when'))
    expect(screen.getByRole('button', { name: 'Last day' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '15' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(actions.edit).toHaveBeenLastCalledWith(expect.anything(), { when: { k: 'schedule', schedules: [{ type: 'cron', expr: '0 18 15,L * *' }], timeZone: 'Asia/Tokyo' } })
  })

  it('edits what runs in the sheet without a duplicate Classic link', () => {
    const { chip } = open(brief())
    expect(screen.queryByRole('link', { name: 'Script and agent settings' })).toBeNull()
    fireEvent.click(chip('routine-chip-workflow'))
    expect(screen.getByRole('button', { name: 'Save action' })).toBeTruthy()
  })

  it('shows an existing named workflow as one editable step', async () => {
    const { prepare: _prepare, ...definition } = scriptDefinition({ run: 'echo sample' }, 'Summarise the notes.').automation
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce({ automation: { ...definition, task: { ...definition.task, workflow: 'quick-task' } } })
    const { actions } = open(brief(), mockActions(), undefined, undefined, { canEditScripts: false })
    fireEvent.click((await screen.findByText(/^quick-task ·/)).closest('button')!)
    await pick('Workflow', /triage/)
    expect(actions.edit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(actions.edit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'automation:notes:a1' }),
      { steps: [{ id: 'workflow', workflow: 'triage' }], stepsRevision: 1 },
    ))
  })

  it('moves it to another of the workspace’s projects and follows it there', async () => {
    const { actions, chip, onOpen } = open(brief())
    fireEvent.click(chip('routine-chip-project'))
    expect(await optionsOf('Project')).toEqual(['notes', 'site'])
    await pick('Project', 'site')
    expect(actions.moveToProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), 'site')
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('automation:site:b9'))
  })

  describe('its repos', () => {
    const across = (repos: Array<{ projectId: string; state?: 'joining' | 'approval' }>) => brief({
      target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: 'Review {{item.url}}', prepareMode: 'script-agent', prepareJson: true,
        projectIds: repos.map((repo) => repo.projectId), repos, reposRunIn: 'once' },
    } as Partial<ReadModelRoutine>)

    it('stays closed until the “in …” chip opens it, and the chip closes it again', () => {
      const { chip } = open(across([{ projectId: 'notes' }, { projectId: 'site', state: 'joining' }]))
      expect(chip('routine-chip-project').textContent).toBe('notes, site')
      expect(chip('routine-repos')).toBeNull()
      fireEvent.click(chip('routine-chip-project'))
      expect(chip('routine-repos')).not.toBeNull()
      expect(chip('routine-part-editor')).toBeNull()
      expect(screen.getByText('Script runs here')).toBeTruthy()
      expect(screen.getByText('Joins next round · open PRs today count as seen')).toBeTruthy()
      fireEvent.click(chip('routine-chip-project'))
      expect(chip('routine-repos')).toBeNull()
    })

    it('removes a repo after a confirm, and never offers to remove the home repo', async () => {
      const { actions, chip } = open(across([{ projectId: 'notes' }, { projectId: 'site' }]))
      fireEvent.click(chip('routine-chip-project'))
      expect(screen.queryByRole('button', { name: 'Remove notes' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Remove site' }))
      expect(screen.getByText(/Stop checking site\?/)).toBeTruthy()
      fireEvent.click(chip('routine-repo-remove-confirm'))
      await waitFor(() => expect(actions.changeRepos).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { remove: 'site' }))
    })

    it('keeps a single-repo routine\'s move picker, and adds a repo from it after a confirm', async () => {
      const { actions, chip } = open(across([{ projectId: 'notes' }]))
      expect(chip('routine-chip-project').textContent).toBe('notes')
      fireEvent.click(chip('routine-chip-project'))
      expect(screen.getByLabelText('Project')).toBeTruthy()
      expect(chip('routine-repos')).toBeNull()
      fireEvent.click(chip('routine-repo-start'))
      expect(chip('routine-repos')).not.toBeNull()
      fireEvent.click(document.querySelector('[data-slot="routine-repo-pick"][data-project="site"]') as HTMLElement)
      expect(screen.getByText(/From the next round the script checks site too/)).toBeTruthy()
      fireEvent.click(chip('routine-repo-add-confirm'))
      await waitFor(() => expect(actions.changeRepos).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { add: 'site' }))
    })

    it('counts three or more repos on the chip', () => {
      const { chip } = open(across([{ projectId: 'notes' }, { projectId: 'site' }, { projectId: 'docs' }]))
      expect(chip('routine-chip-project').textContent).toBe('3 repos')
    })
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

  it('moves a manager job from its interval onto a schedule, and edits its prompt; its answers always post', () => {
    const { actions, chip } = open(job())
    expect(chip('routine-chip-workflow')).toBeNull()
    expect(chip('routine-chip-report').tagName).toBe('SPAN')
    fireEvent.click(chip('routine-chip-when'))
    expect(document.querySelector('[data-slot="routine-when-interval"]')?.textContent).toContain('counted from its last run')
    fireEvent.click(screen.getByRole('button', { name: 'Set a schedule' }))
    // A job repeats: the Builder offers no one-time run.
    fireEvent.click(screen.getByRole('button', { name: /Cron & time zone/ }))
    expect(screen.queryByRole('button', { name: 'Run once instead' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'job:j1' }), { when: expect.objectContaining({ k: 'schedule' }) })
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
    expect(chip('routine-chip-workflow').tagName).toBe('SPAN')
  })

  it('offers the workspace itself for a routine that serves no goal, and moves it back there', async () => {
    const { actions } = open(brief({ goalId: null }))
    expect(screen.getByLabelText('The goal it serves').textContent).toContain('The workspace itself')
    expect(await optionsOf('The goal it serves')).toEqual(['Daily notes', 'The workspace itself', 'A new recurring goal for it'])
    cleanup()
    const moved = open(brief())
    await pick('The goal it serves', 'The workspace itself')
    await waitFor(() => expect(moved.actions.setGoal).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), null))
    expect(actions.setGoal).not.toHaveBeenCalled()
  })

  it('edits a job\'s interval in place, and switches a scheduled job back to one', async () => {
    const { actions, chip } = open(job())
    fireEvent.click(chip('routine-chip-when'))
    await pick('How often', 'hour')
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(actions.edit).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'job:j1' }), { when: { k: 'every', minutes: 60 } })
    cleanup()
    const scheduled = open(brief({ id: 'job:j1', source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' }, trigger: { kind: 'schedule', schedules: [{ type: 'cron', expr: '0 9 * * 1' }], label: 'cron' }, target: { kind: 'ask-manager', prompt: 'weekly' } }))
    fireEvent.click(scheduled.chip('routine-chip-when'))
    expect(screen.queryByRole('button', { name: 'Use an interval instead' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Cron & time zone/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Use an interval instead' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))
    expect(scheduled.actions.edit).toHaveBeenLastCalledWith(expect.anything(), { when: { k: 'every', minutes: 1440 } })
  })

  it('opens a job’s wall-clock hours in Every so it can still pick days', () => {
    const { chip } = open(brief({ id: 'job:j1', source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' }, trigger: { kind: 'schedule', schedules: [{ type: 'hours', every: 8 }], label: 'every 8 hours' }, target: { kind: 'ask-manager', prompt: 'Summarize' } }))
    fireEvent.click(chip('routine-chip-when'))
    expect(screen.getByRole('button', { name: 'Every…', pressed: true })).toBeTruthy()
    expect(screen.getByLabelText('Interval').textContent).toBe('8 hours')
    expect(within(screen.getByRole('group', { name: 'Days it runs' })).getAllByRole('button', { pressed: true })).toHaveLength(7)
    expect(screen.queryByRole('button', { name: 'Set a schedule' })).toBeNull()
  })

  it('names a stored interval the Builder does not offer (every week) instead of showing another', () => {
    const { chip } = open(brief({ id: 'job:j1', source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' }, trigger: { kind: 'interval', everyMinutes: 10080, label: 'every 7 days' }, target: { kind: 'ask-manager', prompt: 'weekly' } }))
    fireEvent.click(chip('routine-chip-when'))
    expect(screen.getByLabelText('How often').textContent).toContain('7 days')
  })

})

describe('routine sheet: the Runs log', () => {
  afterEach(cleanup)

  // A GitHub poll every 15 minutes: each tick a "nothing to do" and an already-handled PR #16.
  const pr = { kind: 'pr' as const, label: 'PR #16', projectId: 'notes', number: 16, url: 'https://github.com/acme/notes/pull/16' }
  const at = (minutes: number) => new Date(Date.parse('2026-12-01T22:09:00Z') - minutes * 60_000).toISOString()
  const ticks = Array.from({ length: 6 }, (_, tick) => [
    { id: `log:n${tick}`, at: at(tick * 15), outcome: 'nothing' as const, summary: 'Scheduled check completed.', destination: { kind: 'none' as const, label: 'Nothing to do' } },
    { id: `log:d${tick}`, at: at(tick * 15), outcome: 'nothing' as const, summary: 'A durable receipt already exists for this automation and event.', destination: pr },
  ]).flat()
  const launched = { id: 'run:r1', at: at(200), outcome: 'done' as const, summary: 'Reviewed the checkout PR', destination: { kind: 'task' as const, label: 'Task · review', projectId: 'notes', runId: 'r1' } }
  const polling = () => brief({ runs: [...ticks, launched], week: { ...WEEK, runs: 13, done: 1, nothing: 12 } })
  const rows = () => [...document.querySelectorAll('[data-slot="routine-runs"] button[aria-expanded]')].filter((row) => row.getAttribute('aria-label') !== 'What the dots mean').map((row) => row.getAttribute('aria-label'))

  it('lists only the run that did something and folds the quiet checks into one line', () => {
    open(polling())
    const runs = document.querySelector('[data-slot="routine-runs"]') as HTMLElement
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toContain('Reviewed the checkout PR')
    // 6 no-match ticks + PR #16 once.
    const fold = runs.querySelectorAll('[data-slot="routine-quiet-checks"]')
    expect(fold).toHaveLength(1)
    expect(fold[0]!.textContent).toMatch(/^7 quiet checks · last /)
    expect(runs.textContent).toContain('This week, 13 runs: 1 did something · 12 quiet checks')
    expect(runs.textContent).not.toMatch(/durable receipt/i)
  })

  it('shows the quiet checks on request, the handled PR once and in plain words', () => {
    open(polling())
    const toggle = screen.getByRole('button', { name: 'Show quiet checks' })
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: 'Hide quiet checks' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('[data-slot="routine-quiet-checks"]')).toBeNull()
    expect(rows()).toHaveLength(8)
    expect(rows().filter((label) => label?.includes('Already handled · PR #16'))).toHaveLength(1)
    const runs = document.querySelector('[data-slot="routine-runs"]') as HTMLElement
    expect(runs.textContent).not.toMatch(/durable receipt/i)
  })

  it('labels a run started by hand as Manual, at the top of the log', () => {
    const manual = { id: 'run:r2', at: at(0), outcome: 'done' as const, summary: 'Checked by hand', destination: { kind: 'none' as const, label: 'Here' }, manual: true }
    open(brief({ runs: [manual, launched] as ReadModelRoutine['runs'], week: { ...WEEK, runs: 2, done: 2 } }))
    expect(rows()[0]).toMatch(/· Manual · Checked by hand$/)
    expect(rows()[1]).not.toContain('Manual')
    expect(document.querySelectorAll('[data-slot="routine-run-manual"]')).toHaveLength(1)
  })

  it('offers Run now on a manager job and starts it', async () => {
    const { actions } = open(job())
    const button = document.querySelector('[data-slot="run-now-button"]') as HTMLButtonElement
    expect(button.textContent).toBe('Run now')
    fireEvent.click(button)
    await waitFor(() => expect(actions.runNow).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(button.textContent).toBe('Started'))
  })

  it('Run it again on a job queued behind the manager\'s turn says it is queued, not started (#2616)', async () => {
    const actions = { ...mockActions(), runNow: vi.fn(async () => ({ queued: true })) }
    const routine = job()
    const data: WorkspaceRoutines = { routines: [routine], loading: false, automationsOff: false, projects: [] }
    const attention = { tone: 'bad' as const, short: 'Last run failed', text: 'boom', fix: { label: 'Run it again', action: 'run-now' as const } }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <RoutineSheet workspace={workspace} data={data} actions={actions} selected={routine.id} goalId={null} attention={attention} onClose={() => {}} onOpen={() => {}} onShowOverlap={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Run it again' }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Queued: it runs when the manager’s current turn ends.'))
  })

  it('shows what each run of a replaced job cost on its row', () => {
    const turn = (id: string, minutes: number, tokensUsed?: number) => ({ id, at: at(minutes), outcome: 'done' as const, summary: `Sample check ${id}`,
      destination: { kind: 'message' as const, label: 'Posted in “Sample goal”', managerId: 'm1', messageId: id }, ...(tokensUsed ? { tokensUsed } : {}) })
    open(brief({
      id: 'job:j1', enabled: false,
      source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' },
      trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' },
      target: { kind: 'ask-manager', prompt: 'check my PRs' },
      conversion: { status: 'applied', appliedChoice: 'gate', appliedAt: at(0), tokensThisWeek: 0, tokensPerRun: 0, nothingShare: null, signal: null },
      runs: [turn('t2', 240, 184_000), turn('t1', 480, 36_000), turn('t0', 720)],
      week: { ...WEEK, runs: 3, done: 3 },
    }))
    const tokens = [...document.querySelectorAll('[data-slot="routine-runs"] [data-slot="routine-run-tokens"]')].map((el) => el.textContent)
    expect(tokens).toEqual([' · 184 k tokens', ' · 36 k tokens'])
  })

  it('offers no toggle when every run did something', () => {
    open(brief({ runs: [launched], week: { ...WEEK, runs: 1, done: 1 } }))
    expect(screen.queryByRole('button', { name: /quiet checks/ })).toBeNull()
    expect(rows()).toHaveLength(1)
  })
})

describe('new routine', () => {
  afterEach(cleanup)

  it('reuses schedule validation when the controlled value is recreated', () => {
    const validate = vi.mocked(scheduleTimingIssue)
    validate.mockClear()
    const onChange = vi.fn()
    const editor = (hour: number, timeZone: string) => (
      <RoutineWhen value={{ k: 'schedule', schedules: [{ type: 'daily', hour }], timeZone }} ask onChange={onChange} />
    )
    const { rerender } = render(editor(9, 'UTC'))
    const firstChecks = validate.mock.calls.length
    expect(firstChecks).toBeGreaterThan(0)
    rerender(editor(9, 'UTC'))
    expect(validate).toHaveBeenCalledTimes(firstChecks)

    validate.mockClear()
    rerender(editor(10, 'UTC'))
    expect(validate).toHaveBeenCalledWith({ schedules: [{ type: 'daily', hour: 10 }], timeZone: 'UTC' }, 'UTC')
    validate.mockClear()
    rerender(editor(10, 'Asia/Tokyo'))
    expect(validate).toHaveBeenCalledWith({ schedules: [{ type: 'daily', hour: 10 }], timeZone: 'Asia/Tokyo' }, 'Asia/Tokyo')
  })

  it('ignores a second Serves pick while the first one saves (item-86662e)', async () => {
    const actions = mockActions()
    let finish!: () => void
    vi.mocked(actions.setGoal).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve }))
    open(brief(), actions)
    await pick('The goal it serves', 'The workspace itself')
    await waitFor(() => expect(actions.setGoal).toHaveBeenCalledTimes(1))
    const picker = screen.getByLabelText('The goal it serves')
    expect(picker.hasAttribute('disabled')).toBe(true)
    fireEvent.click(picker)
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(actions.setGoal).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    await waitFor(() => expect(screen.getByLabelText('The goal it serves').hasAttribute('disabled')).toBe(false))
  })

  it('creates one recurring goal however often the pick repeats while it saves (item-86662e)', async () => {
    const actions = mockActions()
    let made!: (value: Awaited<ReturnType<typeof createGoal>>) => void
    vi.mocked(createGoal).mockClear()
    vi.mocked(createGoal).mockImplementationOnce(() => new Promise((resolve) => { made = resolve }))
    open(brief(), actions)
    await pick('The goal it serves', 'A new recurring goal for it')
    expect(screen.getByLabelText('The goal it serves').hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByLabelText('The goal it serves'))
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    await act(async () => made({ goal: { id: 'g-new', title: 'New' } } as Awaited<ReturnType<typeof createGoal>>))
    await waitFor(() => expect(actions.setGoal).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), 'g-new'))
    expect(createGoal).toHaveBeenCalledTimes(1)
    expect(actions.setGoal).toHaveBeenCalledTimes(1)
  })

  it('keeps Add the routine off from create to link, so a second click adds nothing (item-86662e)', async () => {
    const actions = mockActions()
    let linked!: () => void
    vi.mocked(actions.setGoal).mockImplementationOnce(() => new Promise<void>((resolve) => { linked = resolve }))
    vi.mocked(createGoal).mockClear()
    const onOpen = vi.fn()
    open(brief(), actions, onOpen, 'new')
    fireEvent.change(screen.getByLabelText('What should the manager do each time?'), { target: { value: 'check my PRs' } })
    const add = document.querySelector('[data-slot="routine-create"]') as HTMLButtonElement
    fireEvent.click(add)
    await waitFor(() => expect(actions.setGoal).toHaveBeenCalledTimes(1))
    expect(add.disabled).toBe(true)
    fireEvent.click(add)
    await act(async () => linked())
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('job:x'))
    expect(actions.createJob).toHaveBeenCalledTimes(1)
    expect(createGoal).toHaveBeenCalledTimes(1)
    expect(actions.setGoal).toHaveBeenCalledTimes(1)
  })

  it('retries only the filing after a failed link, never adding the routine twice', async () => {
    const actions = mockActions()
    vi.mocked(actions.setGoal).mockRejectedValueOnce(new Error('Goal link failed.'))
    const onOpen = vi.fn()
    vi.mocked(createGoal).mockClear()
    open(brief(), actions, onOpen, 'new')
    fireEvent.change(screen.getByLabelText('What should the manager do each time?'), { target: { value: 'check my PRs' } })
    fireEvent.click(document.querySelector('[data-slot="routine-create"]')!)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Added the routine, but could not file it.*Goal link failed/))
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(document.querySelector('[data-slot="routine-create"]')!)
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('job:x'))
    expect(actions.createJob).toHaveBeenCalledTimes(1)
    expect(actions.createJob).toHaveBeenCalledWith(expect.objectContaining({ schedules: [{ type: 'daily', hour: 9, minute: 0 }] }))
    expect(createGoal).toHaveBeenCalledTimes(1)
    expect(actions.setGoal).toHaveBeenCalledTimes(2)
    expect(actions.setGoal).toHaveBeenLastCalledWith({ id: 'job:x', goalId: null, source: { kind: 'job', job: { id: 'x' } } }, 'g-new')
  })
})

describe('goal routine scripts', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('creates a script-only routine paused under its existing goal and previews in the chosen project', async () => {
    vi.mocked(tryPrepareScript).mockResolvedValueOnce({ verdict: 'work', exitCode: 0, durationMs: 120, agentStarts: false, timedOut: false, stdout: 'Sample audit complete', stderr: '' })
    const { actions } = open(brief(), mockActions(), vi.fn(), 'new', { goalId: 'daily' })
    fireEvent.click(screen.getByRole('button', { name: 'ask the manager' }))
    fireEvent.click(screen.getByRole('button', { name: /^Run a script/i }))
    fireEvent.change(screen.getByLabelText('Script command'), { target: { value: 'bash scripts/sample-audit.sh' } })
    fireEvent.click(screen.getByRole('button', { name: 'notes' }))
    await pick('Project', 'site')
    fireEvent.click(screen.getByRole('button', { name: /^run a script$/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }))
    expect(await screen.findByText('Sample audit complete')).toBeTruthy()
    expect(tryPrepareScript).toHaveBeenCalledWith({ prepare: { run: 'bash scripts/sample-audit.sh', agentWhen: 'never' } }, 'site')
    fireEvent.click(screen.getByRole('button', { name: 'Add the routine' }))
    await waitFor(() => expect(actions.setGoal).toHaveBeenCalledWith(expect.objectContaining({ source: { kind: 'automation', projectId: 'site', automationId: 'x' } }), 'daily'))
    expect(actions.createAutomation).toHaveBeenCalledWith('site', expect.objectContaining({ name: 'Run sample-audit.sh', kind: 'schedule', prepare: { run: 'bash scripts/sample-audit.sh', agentWhen: 'never' }, task: { prompt: '' } }))
    expect(vi.mocked(actions.createAutomation).mock.calls[0]?.[1]).not.toHaveProperty('enable')
    expect(actions.createJob).not.toHaveBeenCalled()
  })

  it('changes an existing project agent routine to a script and preserves the agent prompt', async () => {
    vi.mocked(tryPrepareScript).mockResolvedValueOnce({ verdict: 'work', exitCode: 0, durationMs: 200, agentStarts: true, timedOut: false, stdout: 'Two findings', stderr: '', prompt: 'Summarise the findings: Two findings' })
    const { actions, chip } = open(brief())
    fireEvent.click(chip('routine-chip-workflow'))
    await pick('What runs', 'Script → agent')
    fireEvent.change(screen.getByLabelText('Prepare script'), { target: { value: 'bash scripts/collect.sh' } })
    fireEvent.change(screen.getByLabelText(/Agent instructions/), { target: { value: 'Summarise the findings: {{script.output}}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Try it' }))
    expect(await screen.findByText('Summarise the findings: Two findings')).toBeTruthy()
    expect(tryPrepareScript).toHaveBeenCalledWith({ automationId: 'a1', prepare: { run: 'bash scripts/collect.sh' }, prompt: 'Summarise the findings: {{script.output}}' }, 'notes')
    expect(screen.getByText('Saving pauses this routine until you approve the script.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { prepare: { run: 'bash scripts/collect.sh' }, prompt: 'Summarise the findings: {{script.output}}' }))
  })

  it('explains why a manager job uses a prompt and links to a script routine in the same goal', () => {
    open(job())
    expect(screen.getByText(/A manager job runs a saved prompt/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Add a project routine' }).getAttribute('href')).toContain('routine=new&goal=daily&action=script')
    expect(screen.queryByLabelText('What runs')).toBeNull()
    cleanup()
    open(job(), mockActions(), vi.fn(), job().id, { canEditScripts: false })
    expect(screen.queryByRole('link', { name: 'Add a project routine' })).toBeNull()
  })

  it('starts on the script action and chooses the first project when a deep link loads before the projects', () => {
    const client = createQueryClient()
    const data: WorkspaceRoutines = { routines: [], loading: false, automationsOff: false, canEditScripts: true, projects: [] }
    const actions = mockActions()
    const view = (projects: WorkspaceRoutines['projects']) => (
      <QueryClientProvider client={client}><MemoryRouter>
        <RoutineSheet workspace={workspace} data={{ ...data, projects }} actions={actions} selected="new" goalId="daily" startWithScript
          attention={null} onOpen={() => {}} onClose={() => {}} onShowOverlap={() => {}} />
      </MemoryRouter></QueryClientProvider>
    )
    const { rerender } = render(view([]))
    expect(screen.queryByLabelText('Script command')).toBeNull()
    rerender(view([{ id: 'notes', name: 'notes' }]))
    expect(screen.getByLabelText('Script command')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'notes' })).toBeTruthy()
  })

  it('shows the saved command and submits the reviewed file hashes on script approval', async () => {
    const sha256 = 'a'.repeat(64)
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/sample.sh', agentWhen: 'never' }, '', false))
    vi.mocked(getAutomationScript).mockResolvedValueOnce({ files: [{ path: 'scripts/sample.sh', sha256, content: 'echo sample', changed: false }] })
    const { actions } = open(brief({ enabled: false, target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script', scriptApprovalRequired: true } }))
    expect((screen.getByRole('button', { name: 'Approve script' }) as HTMLButtonElement).disabled).toBe(true)
    expect(await screen.findByText('bash scripts/sample.sh')).toBeTruthy()
    expect(screen.getByText('scripts/sample.sh')).toBeTruthy()
    expect(screen.getByText('echo sample')).toBeTruthy()
    expect(getAutomationScript).toHaveBeenCalledWith('a1', 'notes')
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Approve script' }))
    expect(actions.setOn).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Press again to turn it on' }))
    await waitFor(() => expect(actions.setOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), true, {
      revision: 1, pins: [{ path: 'scripts/sample.sh', sha256 }],
    }))
  })

  it('moves the approval of a converted, paused script routine into Cost', async () => {
    const sha256 = 'b'.repeat(64)
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/sample.sh', agentWhen: 'never' }, '', false))
    vi.mocked(getAutomationScript).mockResolvedValueOnce({ files: [{ path: 'scripts/sample.sh', sha256, content: 'echo sample', changed: false }] })
    const onClose = vi.fn()
    const { actions } = open(brief({
      enabled: false,
      target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script', scriptApprovalRequired: true },
      conversion: { status: 'applied', appliedChoice: 'script', appliedAt: '2026-12-14T00:00:00.000Z', tokensThisWeek: 0, tokensPerRun: 0, nothingShare: null, signal: null },
    } as Partial<ReadModelRoutine>), undefined, undefined, undefined, { onClose })
    expect(document.querySelector('[data-slot="routine-cost-approve"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="routine-enable"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Approve script' })).toBeNull()
    expect(await screen.findByText('bash scripts/sample.sh')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve and turn on' })).toBeTruthy()
    expect(document.querySelector('[data-slot="routine-cost-agent-starts"]')?.textContent).toBe('Agent starts never (script only)')
    fireEvent.click(screen.getByRole('button', { name: 'Keep paused' }))
    expect(onClose).toHaveBeenCalled()
    expect(actions.setOn).not.toHaveBeenCalled()
  })

  it('approves a script automation with a skill step in another project while the browser reports offline', async () => {
    // The cockpit is on loopback: a browser "offline" must not pause its reads as an endless "Reading…".
    onlineManager.setOnline(false)
    try {
      const definition = scriptDefinition({ run: 'echo "[]"', agentWhen: 'output', output: 'json' }, 'Review {{item.key}}', false)
      vi.mocked(readRoutineAutomation).mockResolvedValueOnce({ automation: { ...definition.automation, id: 'b7', revision: 11,
        task: { prompt: 'Review {{item.key}}', steps: [{ id: 'review', name: 'Review the item', prompt: '{{task}}', skill: 'sample-review' }] } } })
      vi.mocked(getAutomationScript).mockResolvedValueOnce({ files: [] })
      vi.mocked(projectWorkflows).mockClear()
      const { actions } = open(brief({
        id: 'automation:site:b7', enabled: false,
        source: { kind: 'automation', projectId: 'site', automationId: 'b7', automationKind: 'schedule' },
        target: { kind: 'run-task', projectId: 'site', workflow: 'quick-task', steps: [{ id: 'review', name: 'Review the item', skill: 'sample-review' }],
          prompt: 'Review {{item.key}}', prepareMode: 'script-agent', scriptApprovalRequired: true },
      }))
      expect(await screen.findByText('echo "[]"')).toBeTruthy()
      expect(getAutomationScript).toHaveBeenCalledWith('b7', 'site')
      expect(screen.queryByText('Reading the command and repository files…')).toBeNull()
      const step = (await screen.findByText('Review the item')).closest('button')!
      const order = screen.getByText('The script runs first. The steps run if it succeeds and returns work.')
      expect(order.compareDocumentPosition(step) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(document.querySelector('[data-slot="routine-workflow"]')).toBeNull()
      const approve = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve script' })
      await waitFor(() => expect(approve.disabled).toBe(false))
      fireEvent.click(approve)
      fireEvent.click(screen.getByRole('button', { name: 'Press again to turn it on' }))
      await waitFor(() => expect(actions.setOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:site:b7' }), true, { revision: 11, pins: [] }))
    } finally {
      onlineManager.setOnline(true)
    }
  })

  it('says a script read failed, with a retry, instead of reading forever', async () => {
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/sample.sh', agentWhen: 'never' }, '', false))
    vi.mocked(getAutomationScript).mockRejectedValueOnce(new ApiError(409, 'Could not read the sample files.'))
    open(brief({ enabled: false, target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script', scriptApprovalRequired: true } }))
    expect(await screen.findByText(/Could not read the sample files\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload files' })).toBeTruthy()
    expect(screen.queryByText('Reading the command and repository files…')).toBeNull()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Approve script' }).disabled).toBe(true)
  })

  it.each([true, false])('offers Run it again when script approval is %s', async approved => {
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({
      run: 'bash scripts/sample.sh', agentWhen: 'never', ...(approved ? { pins: [] } : {}),
    }, '', approved))
    const routine = brief({ enabled: approved, target: {
      kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script',
      ...(!approved ? { scriptApprovalRequired: true } : {}),
    } })
    const attention = { tone: 'bad', short: 'Failed', text: 'Sample check failed.', fix: { action: 'run-now', label: 'Run it again' } } as const
    const { actions } = open(routine, mockActions(), vi.fn(), routine.id, { attention })
    if (approved) {
      fireEvent.click(await screen.findByRole('button', { name: 'Run it again' }))
      expect(actions.runNow).toHaveBeenCalledWith(routine)
    } else {
      await screen.findByText('No repository files to pin.')
      expect(screen.queryByRole('button', { name: 'Run it again' })).toBeNull()
    }
  })

  it('drops the failure banner as soon as Run it again starts a run', async () => {
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/sample.sh', agentWhen: 'output', pins: [] }))
    const failed = { id: 'log:f1', at: new Date().toISOString(), outcome: 'failed' as const, summary: 'Sample check failed.', destination: { kind: 'none' as const, label: 'Nothing posted' } }
    const routine = brief({ runs: [failed], target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script' } })
    const attention = { tone: 'bad', short: 'Last run failed', text: 'Sample check failed.', fix: { action: 'run-now', label: 'Run it again' } } as const
    const { actions } = open(routine, mockActions(), vi.fn(), routine.id, { attention })
    fireEvent.click(await screen.findByRole('button', { name: 'Run it again' }))
    await waitFor(() => expect(actions.runNow).toHaveBeenCalledWith(routine))
    await waitFor(() => expect(document.querySelector('[data-slot="routine-attention"]')).toBeNull())
  })

  it('shows the approval, not a plain On, while a script-change pause holds', async () => {
    const change = { path: 'scripts/sample.sh', approvedSha256: 'a'.repeat(64), currentSha256: 'b'.repeat(64), at: '2026-12-01T05:00:00.000Z' }
    vi.mocked(readRoutineAutomation).mockResolvedValue({ ...scriptDefinition({ run: 'bash scripts/sample.sh', agentWhen: 'output', pins: [] }), state: { scriptChange: change } } as AutomationDetailResponse)
    try {
      const routine = brief({ enabled: true, target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script' } })
      open(routine)
      expect(await screen.findByText('scripts/sample.sh changed since approval.')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Approve script' })).toBeTruthy()
      expect(screen.queryByRole('switch', { name: 'On or paused' })).toBeNull()
    } finally {
      vi.mocked(readRoutineAutomation).mockReset()
    }
  })

  describe('a routine across projects (spec 2026-12-16-multi-project-automations)', () => {
    const fanOut = { run: 'bash scripts/items.sh', output: 'json' as const, fanOut: 'items' as const, maxItemsPerRound: 2 }
    const across = (extra: Partial<ReadModelRoutine> = {}) => brief({
      enabled: false, createdAt: new Date().toISOString(),
      target: { kind: 'run-task', projectId: 'notes', projectIds: ['notes', 'site'], workflow: 'quick-task', prompt: 'Do {{item.key}}', prepareMode: 'script-agent', scriptApprovalRequired: true },
      ...extra,
    })

    it('shows each project’s files and approves them all, starting from now unless unticked', async () => {
      const home = 'a'.repeat(64)
      const other = 'b'.repeat(64)
      vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition(fanOut, 'Do {{item.key}}', false))
      vi.mocked(getAutomationScript).mockResolvedValueOnce({
        files: [{ path: 'scripts/items.sh', sha256: home, content: 'echo notes', changed: false }],
        projects: [{ projectId: 'site', files: [{ path: 'scripts/items.sh', sha256: other, content: 'echo site', changed: false }] }],
      })
      const { actions } = open(across())
      expect(await screen.findByText('echo site')).toBeTruthy()
      expect(screen.getByText('Repository files in site')).toBeTruthy()
      fireEvent.click(within(document.querySelector('[data-slot="routine-start-from-now"]') as HTMLElement).getByRole('checkbox'))
      fireEvent.click(screen.getByRole('button', { name: 'Approve script' }))
      fireEvent.click(screen.getByRole('button', { name: 'Press again to turn it on' }))
      await waitFor(() => expect(actions.setOn).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), true, {
        revision: 1, pins: [{ path: 'scripts/items.sh', sha256: home }], pinsByProject: { site: [{ path: 'scripts/items.sh', sha256: other }] },
      }, { startFromNow: false }))
    })

    it('waits to approve while another project’s files cannot be read', async () => {
      vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition(fanOut, 'Do {{item.key}}', false))
      vi.mocked(getAutomationScript).mockResolvedValueOnce({ files: [], projects: [{ projectId: 'site', files: [], error: 'site is not available on this computer.' }] })
      open(across())
      expect(await screen.findByRole('alert')).toBeTruthy()
      expect((screen.getByRole('button', { name: 'Approve script' }) as HTMLButtonElement).disabled).toBe(true)
    })

    it('does not move to another project', () => {
      const { chip } = open(across())
      fireEvent.click(chip('routine-chip-project'))
      expect(document.querySelector('[data-slot="routine-projects-fixed"]')).toBeTruthy()
      expect(screen.queryByLabelText('Project')).toBeNull()
    })

    it('offers to delete the originals it replaced, after a second press', async () => {
      const routine = across()
      const original = brief({ id: 'automation:site:old', source: { kind: 'automation', projectId: 'site', automationId: 'old', automationKind: 'schedule' }, enabled: false, replacedBy: routine.id })
      const actions = mockActions()
      const data: WorkspaceRoutines = { routines: [routine, original], loading: false, automationsOff: false, canEditScripts: true, projects: [{ id: 'notes', name: 'notes' }, { id: 'site', name: 'site' }] }
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <RoutineSheet workspace={workspace} data={data} actions={actions} selected={routine.id} goalId={null} attention={null} onClose={() => {}} onOpen={() => {}} onShowOverlap={() => {}} />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Delete the originals' }))
      expect(actions.remove).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Press again to delete them' }))
      await waitFor(() => expect(actions.remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:site:old' })))
    })

    it('never offers to delete an original the user turned back on', () => {
      const routine = across()
      const original = brief({ id: 'automation:site:old', source: { kind: 'automation', projectId: 'site', automationId: 'old', automationKind: 'schedule' }, enabled: true, replacedBy: routine.id })
      const data: WorkspaceRoutines = { routines: [routine, original], loading: false, automationsOff: false, canEditScripts: true, projects: [{ id: 'notes', name: 'notes' }, { id: 'site', name: 'site' }] }
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter>
            <RoutineSheet workspace={workspace} data={data} actions={mockActions()} selected={routine.id} goalId={null} attention={null} onClose={() => {}} onOpen={() => {}} onShowOverlap={() => {}} />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      expect(screen.queryByRole('button', { name: 'Delete the originals' })).toBeNull()
    })

    it('says an original turned back on runs again', () => {
      const original = brief({ id: 'automation:site:old', source: { kind: 'automation', projectId: 'site', automationId: 'old', automationKind: 'schedule' }, enabled: true, replacedBy: 'automation:notes:a1' })
      open(original)
      expect(document.querySelector('[data-slot="routine-replaced"]')?.textContent).toContain('It was turned back on, so both run.')
    })
  })

  it('keeps the original gate and ignores property order after switching through script only', async () => {
    const run = 'bash scripts/collect.sh'
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ agentWhen: 'always', run }, 'Review the samples'))
    const { actions, chip } = open(brief({ target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: 'Review the samples', prepareMode: 'script-agent' } }))
    fireEvent.click(chip('routine-chip-workflow'))
    await screen.findByLabelText('What runs')
    await pick('What runs', 'Script only')
    expect(screen.queryByLabelText('Workflow')).toBeNull()
    await pick('What runs', 'Script → agent')
    expect(screen.getByText('when it prints something or fails')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save action' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByText(/Saving pauses/)).toBeNull()
    expect(actions.edit).not.toHaveBeenCalled()
  })

  it('lets a script-and-agent routine return to an agent with an updated prompt', async () => {
    const prompt = 'Review {{script.output}}'
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/collect.sh' }, prompt))
    const { actions, chip } = open(brief({ target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt, prepareMode: 'script-agent' } }))
    fireEvent.click(chip('routine-chip-workflow'))
    await screen.findByLabelText('What runs')
    await pick('What runs', 'Agent only')
    fireEvent.change(screen.getByLabelText(/Agent instructions/), { target: { value: 'Review the sample changes' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(actions.edit).toHaveBeenCalledWith(expect.objectContaining({ id: 'automation:notes:a1' }), { prepare: null, prompt: 'Review the sample changes' }))
  })

  it('shows the scoped script output and retries only the latest row of a receipt', async () => {
    const at = '2026-12-13T04:00:00.000Z'
    const scripts = { verdict: 'failed' as const, exitCode: 2, agentStarted: false, durationMs: 250, stderrTail: 'Sample registry timeout' }
    const records: AutomationLogRecord[] = [
      { seq: 2, ts: at, automationId: 'a1', revision: 1, result: 'skipped', receiptId: 'receipt-1', script: scripts },
      { seq: 1, ts: at, automationId: 'a1', revision: 1, result: 'failed', receiptId: 'receipt-1', script: scripts },
    ]
    vi.mocked(getAutomationLog).mockResolvedValueOnce({ records, runs: {}, retryableReceiptIds: ['receipt-1'] })
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/collect.sh', agentWhen: 'never', pins: [] }))
    open(brief({
      target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script' },
      runs: [
        { id: 'log:2', at, outcome: 'nothing', summary: 'Skipped: another launch held the lock', destination: { kind: 'none', label: 'Script' } },
        { id: 'log:1', at, outcome: 'failed', summary: 'The script failed', destination: { kind: 'none', label: 'Script' } },
      ],
    }))
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
    expect(retry.parentElement?.textContent).toContain('Skipped: another launch held the lock')
    expect(getAutomationLog).toHaveBeenCalledWith('a1', expect.objectContaining({ signal: expect.anything() }), 'notes')
    fireEvent.click(screen.getByRole('button', { name: /Skipped: another launch/ }))
    expect(screen.getByText(/Script output · exit 2/)).toBeTruthy()
    expect(screen.getByText('Sample registry timeout')).toBeTruthy()
    fireEvent.click(retry)
    await waitFor(() => expect(retryAutomationReceipt).toHaveBeenCalledWith('receipt-1', 'notes'))
  })

  it('suppresses Retry and output controls for an unapproved script round with empty tails', async () => {
    const at = '2026-12-13T04:00:00.000Z'
    vi.mocked(getAutomationLog).mockResolvedValueOnce({ records: [
      { seq: 1, ts: at, automationId: 'a1', revision: 1, result: 'failed', receiptId: 'receipt-1', script: { verdict: 'failed', agentStarted: false, exitCode: 2, durationMs: 200 } },
    ], runs: {}, retryableReceiptIds: ['receipt-1'] })
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'bash scripts/collect.sh', agentWhen: 'never' }, '', false))
    open(brief({ enabled: false, target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script', scriptApprovalRequired: true },
      runs: [{ id: 'log:1', at, outcome: 'failed', summary: 'The script failed', destination: { kind: 'none', label: 'Script' } }],
    }))
    await screen.findByText('No repository files to pin.')
    fireEvent.click(screen.getByRole('button', { name: /The script failed/ }))
    expect(screen.getAllByText('The script failed')).toHaveLength(2)
    expect(screen.queryByText(/Script output ·/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('shows the local-cockpit limit when scripts cannot be set up here', () => {
    open(brief(), mockActions(), vi.fn(), 'new', { canEditScripts: false })
    fireEvent.click(screen.getByRole('button', { name: 'ask the manager' }))
    expect((screen.getByRole('button', { name: /^Run a script/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Set up scripts in the local cockpit')).toBeTruthy()
  })
})

describe('routine action editor navigation', () => {
  afterEach(cleanup)

  const scriptRoutine = (extra: Partial<ReadModelRoutine> = {}) => brief({
    target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script' },
    ...extra,
  })

  function renderPage(routines: Routine[], actions: RoutineActions, startOnEdit = true, otherSearch = '') {
    vi.mocked(useRoutineActions).mockReturnValue(actions)
    vi.mocked(useWorkspaceRoutines).mockReturnValue({
      routines, projects: [{ id: 'notes', name: 'notes' }], canEditScripts: true, loading: false, automationsOff: false,
    })
    const base = `/ws/m1/routines?routine=${routines[0]!.id}&tab=all`
    function Navigation() {
      const location = useLocation()
      const navigate = useNavigate()
      return <>
        <output data-testid="location">{location.search}</output>
        <button data-testid="switch-location" onClick={() => void navigate(otherSearch)}>Switch location</button>
        <button data-testid="back" onClick={() => void navigate(-1)}>Back</button>
        <button data-testid="forward" onClick={() => void navigate(1)}>Forward</button>
        <RoutinesPage workspace={workspace} />
      </>
    }
    render(<QueryClientProvider client={createQueryClient()}><MemoryRouter initialEntries={startOnEdit ? [base, `${base}&action=edit`] : [base]}><Navigation /></MemoryRouter></QueryClientProvider>)
  }

  it.each(['Done', 'Cancel', 'Save action'])('clears the edit link after %s and keeps it cleared through browser history', async closeWith => {
    const actions = mockActions()
    if (closeWith === 'Done') vi.mocked(readRoutineAutomation).mockImplementationOnce(() => new Promise(() => {}))
    else vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'echo sample', agentWhen: 'never', pins: [] }))
    renderPage([scriptRoutine()], actions)
    if (closeWith === 'Save action') {
      fireEvent.change(await screen.findByLabelText('Script command'), { target: { value: 'echo new sample' } })
    }
    fireEvent.click(await screen.findByRole('button', { name: closeWith }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('action='))
    expect(screen.getByTestId('location').textContent).toContain('tab=all')
    if (closeWith === 'Save action') expect(actions.edit).toHaveBeenCalledOnce()
    expect(document.querySelector('[data-slot="routine-part-editor"]')).toBeNull()
    fireEvent.click(screen.getByTestId('back'))
    fireEvent.click(screen.getByTestId('forward'))
    expect(document.querySelector('[data-slot="routine-part-editor"]')).toBeNull()
  })

  it.each([
    ['another routine', '?routine=job:j1&action=edit'],
    ['another action', '?routine=automation:notes:a1&action=script'],
  ])('keeps the URL for %s when an old action save finishes', async (_label, nextSearch) => {
    const actions = mockActions()
    let finishSave!: () => void
    vi.mocked(actions.edit).mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve }))
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'echo sample', agentWhen: 'never', pins: [] }))
    renderPage([scriptRoutine(), job()], actions, true, nextSearch)
    fireEvent.change(await screen.findByLabelText('Script command'), { target: { value: 'echo revised' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    expect(actions.edit).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByTestId('switch-location'))
    expect(screen.getByTestId('location').textContent).toBe(nextSearch)
    await act(async () => finishSave())
    expect(screen.getByTestId('location').textContent).toBe(nextSearch)
  })

  it('reopens the action editor from Review script in an already-open sheet', async () => {
    const routine = scriptRoutine({ enabled: false })
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'echo sample', agentWhen: 'never' }, '', false))
    renderPage([routine], mockActions())
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).queryByRole('button', { name: 'Save action' })).toBeNull()
    const menuButton = screen.getByRole('button', { name: `More for “${routine.title}”`, hidden: true })
    fireEvent.pointerDown(menuButton, { button: 0, pointerType: 'mouse' })
    await waitFor(() => expect(document.querySelector('[data-slot="routine-menu-resume"]')).toBeTruthy())
    fireEvent.click(document.querySelector('[data-slot="routine-menu-resume"]')!)
    expect(await within(sheet).findByRole('button', { name: 'Save action' })).toBeTruthy()
    expect(screen.getByRole('dialog')).toBe(sheet)
    expect(screen.getByTestId('location').textContent).toContain('action=edit')
  })

  it('opens the Cost confirm when ?action=optimize arrives for an already-open sheet, then clears it', async () => {
    const costly = brief({
      id: 'job:j1',
      source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' },
      trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' },
      target: { kind: 'ask-manager', prompt: 'check my PRs' },
      conversion: { status: 'idle', hostProjectId: 'proj-1', tokensThisWeek: 12_000, tokensPerRun: 2_000, nothingShare: null, signal: null },
    })
    vi.mocked(fetchAutomationProposal).mockResolvedValue({
      proposal: null, analysing: null, scriptFilesStatus: [], conversion: null, stale: false, converterEstimate: 26_000,
      cost: { tokensThisWeek: 12_000, tokensPerRun: 2_000, nothingShare: null, runsSampled: 6, perWeek: 42, signal: null, trend: { weeks: [], runs: [] }, consecutiveScriptFailures: 0 },
      job: { managerId: 'm1', jobId: 'j1', goalId: null },
    })
    renderPage([costly], mockActions(), false, '?routine=job:j1&tab=all&action=optimize')
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).queryByRole('button', { name: 'Start' })).toBeNull()
    fireEvent.click(screen.getByTestId('switch-location'))
    expect(await within(sheet).findByRole('button', { name: 'Start' })).toBeTruthy()
    expect(vi.mocked(fetchAutomationProposal)).toHaveBeenCalledWith('proj-1', 'job~m1~j1', expect.anything())
    await waitFor(() => expect(screen.getByTestId('location').textContent).not.toContain('action='))
    expect(screen.getByRole('dialog')).toBe(sheet)
  })

  it('runs an approved script again from its failed-run attention bar', async () => {
    const routine = scriptRoutine({ runs: [{ id: 'log:1', at: '2026-12-13T04:00:00.000Z', outcome: 'failed', summary: 'Sample check failed', destination: { kind: 'none', label: 'Script' } }] })
    const actions = mockActions()
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'echo sample', agentWhen: 'never', pins: [] }))
    renderPage([routine], actions, false)
    const attention = document.querySelector<HTMLElement>('[data-slot="routine-attention"]')!
    fireEvent.click(await within(attention).findByRole('button', { name: 'Run it again' }))
    expect(actions.runNow).toHaveBeenCalledWith(routine)
  })
})

describe('goal routine side card (opened in the manager, not the Routines page)', () => {
  afterEach(cleanup)

  const costly = (id: string, name: string) => brief({
    id,
    name,
    source: { kind: 'manager-job', managerId: 'm1', jobId: id.slice(4) },
    trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' },
    target: { kind: 'ask-manager', prompt: 'check my PRs' },
    conversion: { status: 'idle', hostProjectId: 'proj-1', tokensThisWeek: 12_000, tokensPerRun: 2_000, nothingShare: null, signal: null },
  })

  function renderGoal(routines: Routine[], search: string, actions = mockActions()) {
    // A job's Cost reads its conversion from the host project, like an automation's.
    vi.mocked(fetchAutomationProposal).mockResolvedValue({
      proposal: null, analysing: null, scriptFilesStatus: [], conversion: null, stale: false, converterEstimate: 26_000,
      cost: { tokensThisWeek: 12_000, tokensPerRun: 2_000, nothingShare: null, runsSampled: 6, perWeek: 42, signal: null, trend: { weeks: [], runs: [] }, consecutiveScriptFailures: 0 },
      job: { managerId: 'm1', jobId: 'j1', goalId: null },
    })
    vi.mocked(useRoutineActions).mockReturnValue(actions)
    vi.mocked(useWorkspaceRoutines).mockReturnValue({ routines, projects: [], canEditScripts: true, loading: false, automationsOff: false })
    function Goal() {
      const location = useLocation()
      const navigate = useNavigate()
      return <>
        <output data-testid="location">{location.pathname + location.search}</output>
        <button data-testid="deep-link" onClick={() => void navigate(goalRoutineHref(location.pathname, location.search, 'job:j2', 'optimize'))}>Deep link</button>
        <button data-testid="switch-edit" onClick={() => void navigate(goalRoutineHref(location.pathname, location.search, 'job:j2', 'edit'))}>Switch</button>
        <GoalRoutineSidecard manager={workspace} />
      </>
    }
    render(<QueryClientProvider client={createQueryClient()}><MemoryRouter initialEntries={[`/ws/m1/goals/daily${search}`]}><Goal /></MemoryRouter></QueryClientProvider>)
  }

  it('builds an in-place link that keeps the goal page and its other params', () => {
    expect(goalRoutineHref('/ws/m1/goals/daily', '?tab=all&action=edit', 'job:j1')).toBe('/ws/m1/goals/daily?tab=all&routine=job%3Aj1')
    expect(goalRoutineHref('/ws/m1/goals/daily', '', 'job:j1', 'optimize')).toBe('/ws/m1/goals/daily?routine=job%3Aj1&action=optimize')
  })

  it('opens the routine beside the goal with Cost and a link to the full page, and closes back to the chat', async () => {
    renderGoal([costly('job:j1', 'First synthetic job')], '?routine=job:j1')
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).getByText('First synthetic job')).toBeTruthy()
    expect(await within(sheet).findByRole('heading', { name: 'Cost' })).toBeTruthy()
    expect(within(sheet).getByRole('link', { name: 'Open in Routines' }).getAttribute('href')).toBe('/ws/m1/routines?routine=job%3Aj1')
    expect(screen.getByTestId('location').textContent).toBe('/ws/m1/goals/daily?routine=job:j1')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/ws/m1/goals/daily'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('switches to another routine and honours ?action=optimize while the card is open', async () => {
    renderGoal([costly('job:j1', 'First synthetic job'), costly('job:j2', 'Second synthetic job')], '?routine=job:j1')
    expect(within(screen.getByRole('dialog')).getByText('First synthetic job')).toBeTruthy()
    fireEvent.click(screen.getByTestId('deep-link'))
    const sheet = screen.getByRole('dialog')
    expect(await within(sheet).findByText('Second synthetic job')).toBeTruthy()
    expect(await within(sheet).findByRole('button', { name: 'Start' })).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/ws/m1/goals/daily?routine=job%3Aj2'))
  })

  it('leads "See the overlap" to the Routines page, where the overlap shows', () => {
    renderGoal([costly('job:j1', 'First synthetic job'), costly('job:j2', 'Second synthetic job')], '?routine=job:j1')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'See the overlap' }))
    expect(screen.getByTestId('location').textContent).toBe('/ws/m1/routines')
  })

  it('keeps the newly opened routine’s edit action when an old routine’s save finishes', async () => {
    const actions = mockActions()
    let finishSave!: () => void
    vi.mocked(actions.edit).mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve }))
    vi.mocked(readRoutineAutomation).mockResolvedValueOnce(scriptDefinition({ run: 'echo sample', agentWhen: 'never', pins: [] }))
    const script = brief({ target: { kind: 'run-task', projectId: 'notes', workflow: 'quick-task', prompt: '', prepareMode: 'script' } })
    renderGoal([script, costly('job:j2', 'Second synthetic job')], `?routine=${script.id}&action=edit`, actions)
    fireEvent.change(await screen.findByLabelText('Script command'), { target: { value: 'echo revised' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    expect(actions.edit).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByTestId('switch-edit'))
    expect(screen.getByTestId('location').textContent).toBe('/ws/m1/goals/daily?routine=job%3Aj2&action=edit')
    await act(async () => finishSave())
    expect(screen.getByTestId('location').textContent).toBe('/ws/m1/goals/daily?routine=job%3Aj2&action=edit')
  })

  it('leaves a new-routine link to the Routines page', () => {
    renderGoal([costly('job:j1', 'First synthetic job')], '?routine=new')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
