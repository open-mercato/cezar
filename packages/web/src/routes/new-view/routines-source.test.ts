import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { linkRoutineToGoal, ROUTINE_DUE_SETTLE_MS, unlinkRoutineFromGoal } from '@/api/goals'
import { updateManager } from '@/api/managers'
import { createQueryClient } from '@/api/query-client'
import type { AutomationDefinition, ManagerJob, ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { fromDefinition } from '@/routes/automations/editor-draft'

import { subscribeKeptApart, writeKeptApart } from './routines-model'
import { routinesNavLabel } from './routines-nav'
import { scheduleLine } from './goal/goal-routine-model'
import { applyChange, applyJobChange, editableWhen, routineFromReadModel, useRoutineActions, useWorkspaceRoutines } from './routines-source'

vi.mock('@/api/managers', async (importOriginal) => ({ ...(await importOriginal<object>()), updateManager: vi.fn(async () => ({})) }))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<object>()), unlinkRoutineFromGoal: vi.fn(async () => ({})), linkRoutineToGoal: vi.fn(async () => ({})) }))

const workspace = { id: 'm1', name: 'Shop', jobs: [], connectedProjectIds: ['p1'] } as unknown as ManagerSummary
const names = new Map([['p1', 'Shop']])
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0, waiting: 0 }

function jobRoutine(extra: Partial<ReadModelRoutine> = {}): ReadModelRoutine {
  return {
    id: 'job:j1',
    source: { kind: 'manager-job', managerId: 'm1', jobId: 'j1' },
    managerId: 'm1',
    goalId: null,
    name: 'Check PRs',
    enabled: false,
    pausedWithGoal: false,
    trigger: { kind: 'interval', everyMinutes: 240, label: 'every 4 hours' },
    target: { kind: 'ask-manager', prompt: 'check' },
    reportMode: 'every',
    runs: [],
    week: WEEK,
    ...extra,
  }
}

function automationRoutine(extra: Partial<ReadModelRoutine> = {}): ReadModelRoutine {
  return jobRoutine({
    id: 'automation:p1:a1',
    source: { kind: 'automation', projectId: 'p1', automationId: 'a1', automationKind: 'schedule' },
    target: { kind: 'run-task', projectId: 'p1', workflow: 'quick-task', prompt: 'look' },
    ...extra,
  })
}

const doneRun = { id: 'r1', at: '2026-12-01T10:00:00Z', outcome: 'done' as const, summary: 'ok', destination: { kind: 'none' as const, label: 'here' } }

describe('routineFromReadModel pending', () => {
  it('keeps a never-run job pending although the engine stamped lastRunAt when it was saved', () => {
    expect(routineFromReadModel(jobRoutine({ lastRunAt: '2026-12-01T09:00:00Z' }), workspace, names).pending).toBe(true)
  })

  it('is not pending once the job has run, or while it is on or paused with its goal', () => {
    expect(routineFromReadModel(jobRoutine({ runs: [doneRun] }), workspace, names).pending).toBe(false)
    expect(routineFromReadModel(jobRoutine({ enabled: true }), workspace, names).pending).toBe(false)
    expect(routineFromReadModel(jobRoutine({ pausedWithGoal: true }), workspace, names).pending).toBe(false)
  })

  it('treats a paused automation that ran before as paused, not pending', () => {
    expect(routineFromReadModel(automationRoutine(), workspace, names).pending).toBe(true)
    expect(routineFromReadModel(automationRoutine({ lastRunAt: '2026-12-01T09:00:00Z' }), workspace, names).pending).toBe(false)
  })

  it('maps the source without losing the job id or the project name', () => {
    expect(routineFromReadModel(jobRoutine(), workspace, names).source).toMatchObject({ kind: 'job', managerId: 'm1', job: { id: 'j1', everyMinutes: 240 } })
    expect(routineFromReadModel(automationRoutine(), workspace, names).source).toEqual({ kind: 'automation', projectId: 'p1', projectName: 'Shop', automationId: 'a1', automationKind: 'schedule' })
  })

  it('carries a run’s numbered PR and issue as references for cezar’s chip, not a tracker key', () => {
    const url = 'https://github.com/acme/shop/pull/212'
    const run = { ...doneRun, destination: { kind: 'pr' as const, label: 'PR #212', projectId: 'p1', number: 212, url, refs: [{ kind: 'pr' as const, label: '#57', projectId: 'p1', number: 57 }, { kind: 'issue' as const, label: 'ENG-12', projectId: 'p1', url: 'https://x.test/ENG-12' }] } }
    const dest = routineFromReadModel(automationRoutine({ runs: [run] }), workspace, names).runs[0]!.dest
    expect(dest).toMatchObject({ href: url, openLabel: 'Open it on GitHub', reference: { kind: 'PR', number: 212, projectId: 'p1', url } })
    expect(dest.extra?.map((ref) => ref.reference)).toEqual([{ kind: 'PR', number: 57, projectId: 'p1' }, undefined])
  })

  it('keeps a queued run’s wait reason, and only on a queued run', () => {
    const reason = { kind: 'parallel-slot' as const, running: 2, limit: 2, scope: 'workspace' as const }
    const [queued, done] = routineFromReadModel(automationRoutine({ runs: [
      { ...doneRun, id: 'r2', outcome: 'queued', queueWaitReason: reason },
      { ...doneRun, queueWaitReason: reason },
    ] }), workspace, names).runs
    expect(queued).toMatchObject({ state: 'queued', queueWaitReason: reason })
    expect(done).not.toHaveProperty('queueWaitReason')
  })

  it('reads a run’s markers as words, keeping them for the sheet’s chips', () => {
    const summary = 'Two PRs wait: [[pr:p1/205]] and #84.'
    const run = routineFromReadModel(automationRoutine({ runs: [{ ...doneRun, outcome: 'cancelled', summary }] }), workspace, names).runs[0]!
    expect(run).toMatchObject({ text: 'Two PRs wait: #205 and #84.', why: 'Two PRs wait: #205 and #84.', said: summary })
  })

  it('reads an already-handled item as a quiet check in plain words, and a skip with no task as quiet too', () => {
    const pr = { kind: 'pr' as const, label: 'PR #16', projectId: 'p1', number: 16, url: 'https://github.com/acme/shop/pull/16' }
    const runs = routineFromReadModel(automationRoutine({ runs: [
      { id: 'log:3', at: '2026-12-01T10:00:00Z', outcome: 'nothing', summary: 'A durable receipt already exists for this aut…', destination: pr },
      { id: 'log:2', at: '2026-12-01T09:45:00Z', outcome: 'nothing', summary: 'Already handled', destination: pr },
      { id: 'log:1', at: '2026-12-01T09:30:00Z', outcome: 'cancelled', summary: 'An earlier run is still queued.', destination: { kind: 'none', label: 'Nothing posted' } },
      { ...doneRun, id: 'run:x', outcome: 'cancelled' },
    ] }), workspace, names).runs
    expect(runs[0]).toMatchObject({ state: 'nothing', handled: true, text: 'Already handled · PR #16' })
    expect(runs[0]!.said).toBeUndefined()
    expect(runs[1]).toMatchObject({ state: 'nothing', handled: true })
    expect(runs[2]).toMatchObject({ state: 'nothing', text: 'An earlier run is still queued.' })
    // A cancelled task stays cancelled.
    expect(runs[3]!.state).toBe('cancelled')
  })
})

describe('routinesNavLabel', () => {
  it('shows nothing while loading, the things to look at, else the count', () => {
    expect(routinesNavLabel(null)).toBeUndefined()
    expect(routinesNavLabel({ total: 5, toLookAt: 2 })).toBe('2 to look at')
    expect(routinesNavLabel({ total: 5, toLookAt: 0 })).toBe('5')
  })
})

describe('subscribeKeptApart', () => {
  afterEach(() => localStorage.clear())

  it('tells the sidebar when the page keeps a pair apart, until unsubscribed', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeKeptApart(listener)
    writeKeptApart(new Set(['a+b']))
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    writeKeptApart(new Set(['a+b', 'c+d']))
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('useRoutineActions', () => {
  afterEach(() => {
    cleanup()
    vi.mocked(updateManager).mockClear()
    vi.mocked(unlinkRoutineFromGoal).mockClear()
  })

  const jobs: ManagerJob[] = ['a', 'b', 'c'].map((id) => ({ id, name: id, prompt: 'same', everyMinutes: 60, enabled: true, lastRunAt: '2026-12-01T09:00:00Z' }))
  const withJobs = { ...workspace, jobs } as ManagerSummary
  const routineOf = (id: string, goalId: string | null = null) => routineFromReadModel(jobRoutine({ id: `job:${id}`, source: { kind: 'manager-job', managerId: 'm1', jobId: id }, enabled: true, goalId }), withJobs, names)

  function actions() {
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
    return renderHook(() => useRoutineActions(withJobs), { wrapper }).result.current
  }

  it('changes and removes a project routine’s script without approving it implicitly', async () => {
    const definition = { id: 'a1', revision: 3, name: 'Sample audit', kind: 'schedule', enabled: true,
      schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Review the samples', workflow: 'triage', autonomous: true } }
    const writes: unknown[] = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://cockpit.test'), init)
      expect(new URL(request.url).pathname).toBe('/api/v1/p/p1/automations/a1')
      if (request.method === 'PUT') writes.push(await request.json())
      return Response.json({ automation: definition })
    })
    try {
      const { edit } = actions()
      const routine = routineFromReadModel(automationRoutine(), workspace, names)
      const prepare = { run: 'bash scripts/sample-audit.sh', agentWhen: 'never' as const }
      await act(async () => { await edit(routine, { prepare }) })
      await act(async () => { await edit(routine, { prepare: null }) })
      expect(writes[0]).toMatchObject({ enabled: false, expectedRevision: 3, prepare, task: definition.task })
      expect(writes[1]).toMatchObject({ enabled: true, expectedRevision: 3, task: definition.task })
      expect(writes[1]).not.toHaveProperty('prepare')
    } finally { fetchMock.mockRestore() }
  })

  it('leaves an enabled script routine on when editing just its prompt and workflow', async () => {
    const prepare = { run: 'bash scripts/sample-audit.sh', pins: [] }
    const definition = { id: 'a1', revision: 3, name: 'Sample audit', kind: 'schedule', enabled: true,
      schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Review the samples' }, prepare }
    const writes: unknown[] = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://cockpit.test'), init)
      if (request.method === 'PUT') writes.push(await request.json())
      return Response.json({ automation: definition })
    })
    try {
      const { edit } = actions()
      await act(async () => edit(routineFromReadModel(automationRoutine(), workspace, names), { prompt: 'Review the latest samples', workflow: 'triage' }))
      expect(writes).toMatchObject([{ enabled: true, prepare: { run: prepare.run }, task: { workflow: 'triage', prompt: 'Review the latest samples' } }])
      expect(writes[0]).not.toHaveProperty('prepare.pins')
    } finally { fetchMock.mockRestore() }
  })

  it('keeps every pause when a merge pauses several jobs from one render', async () => {
    const { setOn } = actions()
    await act(async () => {
      await setOn(routineOf('b'), false)
      await setOn(routineOf('c'), false)
    })
    const last = vi.mocked(updateManager).mock.calls.at(-1)?.[1] as { jobs: ManagerJob[] }
    expect(last.jobs.map((job) => [job.id, job.enabled])).toEqual([['a', true], ['b', false], ['c', false]])
    expect(last.jobs.every((job) => job.lastRunAt === undefined)).toBe(true)
  })

  it('unlinks a goal-linked routine before deleting it', async () => {
    const { remove } = actions()
    await act(async () => { await remove(routineOf('b', 'g1')) })
    expect(unlinkRoutineFromGoal).toHaveBeenCalledWith('m1', 'g1', 'job:b')
    const last = vi.mocked(updateManager).mock.calls.at(-1)?.[1] as { jobs: ManagerJob[] }
    expect(last.jobs.map((job) => job.id)).toEqual(['a', 'c'])
  })

  it('saves a routine’s report choice on its automation, silent as a saved none', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ automation: { id: 'a1' } }))
    try {
      const { setReport } = actions()
      const routine = routineFromReadModel(automationRoutine({ goalId: 'g1' }), withJobs, names)
      await act(async () => { await setReport(routine, 'silent') })
      const [url, init] = fetchMock.mock.calls.at(-1) as [string | URL | Request, RequestInit | undefined]
      expect(String(url instanceof Request ? url.url : url)).toContain('/api/v1/p/p1/automations/a1/report')
      const method = url instanceof Request ? url.method : init?.method
      const body = url instanceof Request ? await url.text() : String(init?.body)
      expect(method).toBe('PUT')
      expect(JSON.parse(body)).toEqual({ report: { managerId: 'm1', mode: 'none' } })
      fetchMock.mockClear()
      await act(async () => { await setReport(routineFromReadModel(jobRoutine(), withJobs, names), 'fail') })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      fetchMock.mockRestore()
    }
  })

  describe('runNow', () => {
    /** Records [method, path] and answers each route as its server would. */
    function runServer(answer: (path: string) => Response) {
      const seen: Array<[string, string]> = []
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://cockpit.test'), init)
        const path = new URL(request.url).pathname
        seen.push([request.method, path])
        return answer(path)
      })
      return { seen, restore: () => fetchMock.mockRestore() }
    }

    it('runs a manager job through its run route', async () => {
      const server = runServer(() => Response.json({ ok: true, queued: false }))
      try {
        const { runNow } = actions()
        const routine = routineOf('b')
        await act(async () => { await runNow(routine) })
        expect(server.seen[0]).toEqual(['POST', '/api/v1/workspace/managers/m1/jobs/b/run'])
        // Manual comes from the server's run record, never from the click.
        const later = new Date(Date.now() + 1000).toISOString()
        const read = routineFromReadModel(jobRoutine({ id: 'job:b', source: { kind: 'manager-job', managerId: 'm1', jobId: 'b' }, runs: [{ ...doneRun, id: 'r2', at: later, manual: true }, { ...doneRun, id: 'r3', at: later }] }), withJobs, names)
        expect(read.runs.map((run) => !!run.manual)).toEqual([true, false])
      } finally {
        server.restore()
      }
    })

    it('passes a refusal through with its status', async () => {
      const server = runServer(() => Response.json({ error: 'a watch turn is running' }, { status: 409 }))
      try {
        const { runNow } = actions()
        await act(async () => { await expect(runNow(routineOf('c'))).rejects.toMatchObject({ status: 409 }) })
      } finally {
        server.restore()
      }
    })

    it('launches a schedule and checks an event automation now, as Classic does', async () => {
      const server = runServer((path) => path.endsWith('/check') ? Response.json({ checkId: 'c1' }, { status: 202 }) : Response.json({ runId: 'r9' }, { status: 202 }))
      try {
        const { runNow } = actions()
        await act(async () => { await runNow(routineFromReadModel(automationRoutine(), withJobs, names)) })
        await act(async () => { await runNow(routineFromReadModel(automationRoutine({ id: 'automation:p1:a2', source: { kind: 'automation', projectId: 'p1', automationId: 'a2', automationKind: 'github' } as ReadModelRoutine['source'] }), withJobs, names)) })
        expect(server.seen.filter(([method]) => method === 'POST')).toEqual([['POST', '/api/v1/p/p1/automations/a1/run'], ['POST', '/api/v1/p/p1/automations/a2/check']])
      } finally {
        server.restore()
      }
    })

    it('marks a run the engine reports as started by hand', () => {
      const routine = routineFromReadModel(jobRoutine({ runs: [{ ...doneRun, manual: true } as ReadModelRoutine['runs'][number]] }), workspace, names)
      expect(routine.runs[0]!.manual).toBe(true)
      expect(routine.canRunNow).toBe(true)
    })
  })

  const DEFINITION: AutomationDefinition = {
    id: 'a1', revision: 3, name: 'Daily notes brief', enabled: true, kind: 'schedule',
    schedule: { type: 'daily', hour: 7, minute: 45 },
    task: { prompt: 'brief', workflow: 'quick-task', autonomous: true, runner: 'claude' },
    report: { managerId: 'm1', mode: 'none' },
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
  }

  /** Answers GET /automations/:id with DEFINITION and records every request as [method, path, body]. */
  function automationServer() {
    const seen: Array<[string, string, unknown]> = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://cockpit.test'), init)
      const text = await request.text()
      seen.push([request.method, new URL(request.url).pathname, text ? JSON.parse(text) : undefined])
      if (request.method === 'DELETE') return new Response(null, { status: 204 })
      return Response.json({ automation: request.method === 'POST' ? { ...DEFINITION, id: 'b9' } : DEFINITION })
    })
    return { seen, restore: () => fetchMock.mockRestore() }
  }

  it('saves a sheet edit through the automation PUT with the revision it read, keeping everything else', async () => {
    const server = automationServer()
    try {
      const { edit } = actions()
      const routine = routineFromReadModel(automationRoutine({ goalId: 'g1' }), withJobs, names)
      await act(async () => { await edit(routine, { when: { k: 'weekdays', at: '08:30' } }) })
      await act(async () => { await edit(routine, { workflow: 'triage' }) })
      await act(async () => { await edit(routine, { prompt: 'a longer brief' }) })
      const puts = server.seen.filter(([method]) => method === 'PUT')
      expect(server.seen[0]?.slice(0, 2)).toEqual(['GET', '/api/v1/p/p1/automations/a1'])
      expect(puts.map(([, path]) => path)).toEqual(Array(3).fill('/api/v1/p/p1/automations/a1'))
      expect(puts[0]?.[2]).toEqual({
        name: 'Daily notes brief', kind: 'schedule', schedule: { type: 'weekdays', hour: 8, minute: 30 },
        task: { prompt: 'brief', workflow: 'quick-task', autonomous: true, runner: 'claude' },
        enabled: true, expectedRevision: 3,
      })
      expect(puts[1]?.[2]).toMatchObject({ schedule: { type: 'daily', hour: 7, minute: 45 }, task: { prompt: 'brief', workflow: 'triage' } })
      expect(puts[2]?.[2]).toMatchObject({ task: { prompt: 'a longer brief', workflow: 'quick-task' } })
    } finally {
      server.restore()
    }
  })

  it('saves a manager job edit in the manager’s job list', async () => {
    const { edit } = actions()
    await act(async () => { await edit(routineOf('b'), { when: { k: 'every', minutes: 120 }, prompt: 'look again' }) })
    const last = vi.mocked(updateManager).mock.calls.at(-1)?.[1] as { jobs: ManagerJob[] }
    expect(last.jobs.find((job) => job.id === 'b')).toMatchObject({ everyMinutes: 120, prompt: 'look again', enabled: true })
    expect(last.jobs.find((job) => job.id === 'a')).toMatchObject({ everyMinutes: 60, prompt: 'same' })
  })

  it('moves an automation to another project with its state, report and goal, then deletes the old one', async () => {
    const server = automationServer()
    try {
      const { moveToProject } = actions()
      const routine = routineFromReadModel(automationRoutine({ goalId: 'g1' }), withJobs, names)
      let id = ''
      await act(async () => { id = await moveToProject(routine, 'p2') })
      expect(id).toBe('automation:p2:b9')
      expect(server.seen.map(([method, path]) => `${method} ${path}`)).toEqual([
        'GET /api/v1/p/p1/automations/a1',
        'POST /api/v1/p/p2/automations',
        'DELETE /api/v1/p/p1/automations/a1',
      ])
      expect(server.seen[1]?.[2]).toMatchObject({ name: 'Daily notes brief', enable: true, report: { managerId: 'm1', mode: 'none' }, task: { prompt: 'brief' } })
      expect(unlinkRoutineFromGoal).toHaveBeenCalledWith('m1', 'g1', 'automation:p1:a1')
      expect(linkRoutineToGoal).toHaveBeenCalledWith('m1', 'g1', { kind: 'automation', projectId: 'p2', automationId: 'b9' })
    } finally {
      server.restore()
    }
  })
})

describe('sheet edits on the Classic editor’s draft', () => {
  const draft = fromDefinition({
    id: 'a1', revision: 1, name: 'Two times', enabled: false, kind: 'schedule',
    schedule: { type: 'daily', hour: 7, minute: 0 }, schedules: [{ type: 'daily', hour: 7, minute: 0 }, { type: 'daily', hour: 19, minute: 0 }],
    task: { prompt: 'p', steps: [{ id: 'task', name: 'review', skill: 'review', prompt: '{{task}}' }] },
    createdAt: '', updatedAt: '',
  })

  it('replaces the schedule list with the one picked, and a workflow replaces a skill', () => {
    const next = applyChange(draft, { when: { k: 'weekly', day: 3, at: '10:15' }, workflow: 'triage' })
    expect(next.schedule).toEqual({ type: 'weekly', day: 3, hour: 10, minute: 15 })
    expect(next.schedules).toBeUndefined()
    expect([next.workflow, next.skill, next.customSteps]).toEqual(['triage', null, null])
    expect(applyChange(draft, { workflow: 'quick-task' }).workflow).toBe('quick-task')
    expect(applyChange(draft, { prompt: 'q' })).toEqual({ ...draft, prompt: 'q' })
  })

  it('changes a job’s interval, schedule and prompt; an interval drops the schedule', () => {
    const job = { id: 'j', name: 'j', prompt: 'p', everyMinutes: 60, enabled: true }
    const scheduled = applyJobChange(job, { when: { k: 'schedule', schedules: [{ type: 'cron', expr: '0 9 L * *' }], timeZone: 'Asia/Tokyo' } })
    expect(scheduled).toMatchObject({ schedules: [{ type: 'cron', expr: '0 9 L * *' }], timeZone: 'Asia/Tokyo' })
    expect(scheduled.everyMinutes).toBeGreaterThanOrEqual(5)
    expect(applyJobChange(scheduled, { when: { k: 'every', minutes: 30 }, prompt: 'q' })).toEqual({ ...job, everyMinutes: 30, prompt: 'q' })
  })

  it('stores the Builder’s list and zone on the draft, and unpins without one', () => {
    const next = applyChange({ ...draft, timeZone: 'Asia/Tokyo' }, { when: { k: 'schedule', schedules: [{ type: 'daily', hour: 7, minute: 0 }, { type: 'cron', expr: '0 19 L * *' }] } })
    expect(next).toMatchObject({ schedule: { type: 'daily', hour: 7, minute: 0 }, schedules: [{ type: 'daily', hour: 7, minute: 0 }, { type: 'cron', expr: '0 19 L * *' }] })
    expect(next.timeZone).toBeUndefined()
  })

  it('reads the picker’s value from the read model, for any schedule list or a job', () => {
    const daily = routineFromReadModel(automationRoutine({ trigger: { kind: 'schedule', schedules: [{ type: 'daily', hour: 7, minute: 45 }], label: 'every day at 07:45' } }), workspace, names)
    expect(daily.whenValue).toEqual({ k: 'daily', at: '07:45' })
    expect(editableWhen(daily)).toBe(true)
    const twice = routineFromReadModel(automationRoutine({ trigger: { kind: 'schedule', schedules: [{ type: 'daily', hour: 7 }, { type: 'daily', hour: 19 }], label: 'twice a day' } }), workspace, names)
    expect(twice.whenValue).toEqual({ k: 'schedule', schedules: [{ type: 'daily', hour: 7 }, { type: 'daily', hour: 19 }] })
    expect(editableWhen(twice)).toBe(true)
    expect(editableWhen(routineFromReadModel(jobRoutine(), workspace, names))).toBe(true)
  })
})

describe('useWorkspaceRoutines repaint', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('an unchanged re-read still repaints a slot that came due as "due now"', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-11T12:00:00.000Z'))
    const body = JSON.stringify({ routines: [jobRoutine({ enabled: true, nextRunAt: '2026-12-11T12:00:05.000Z' })] })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('/routines')
      ? new Response(body, { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })))
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
    const hook = renderHook(() => {
      const { routines } = useWorkspaceRoutines({ ...workspace, connectedProjectIds: [] } as ManagerSummary)
      return routines[0] ? scheduleLine(routines[0], new Date()) : null
    }, { wrapper })
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(hook.result.current).toMatch(/· next /)
    // The re-read answers the same data: only dataUpdatedAt moves, and that must repaint.
    await act(() => vi.advanceTimersByTimeAsync(5_000 + ROUTINE_DUE_SETTLE_MS + 100))
    expect(hook.result.current).toMatch(/· due now$/)
    hook.unmount()
    client.clear()
  })
})
