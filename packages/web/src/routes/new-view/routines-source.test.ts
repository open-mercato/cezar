import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { subscribeKeptApart, writeKeptApart } from './routines-model'
import { routinesNavLabel } from './routines-nav'
import { routineFromReadModel } from './routines-source'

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
