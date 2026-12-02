import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { unlinkRoutineFromGoal } from '@/api/goals'
import { updateManager } from '@/api/managers'
import { createQueryClient } from '@/api/query-client'
import type { ManagerJob, ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { subscribeKeptApart, writeKeptApart } from './routines-model'
import { routinesNavLabel } from './routines-nav'
import { routineFromReadModel, useRoutineActions } from './routines-source'

vi.mock('@/api/managers', async (importOriginal) => ({ ...(await importOriginal<object>()), updateManager: vi.fn(async () => ({})) }))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<object>()), unlinkRoutineFromGoal: vi.fn(async () => ({})), linkRoutineToGoal: vi.fn(async () => ({})) }))

const workspace = { id: 'm1', name: 'Shop', jobs: [], connectedProjectIds: ['p1'] } as unknown as ManagerSummary
const names = new Map([['p1', 'Shop']])
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 }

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

  it('reads a run’s markers as words, keeping them for the sheet’s chips', () => {
    const summary = 'Two PRs wait: [[pr:p1/205]] and #84.'
    const run = routineFromReadModel(automationRoutine({ runs: [{ ...doneRun, outcome: 'cancelled', summary }] }), workspace, names).runs[0]!
    expect(run).toMatchObject({ text: 'Two PRs wait: #205 and #84.', why: 'Two PRs wait: #205 and #84.', said: summary })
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
})
