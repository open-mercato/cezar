import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyGoalChange, goalQueryKeys, noteGoalTaskChanged, noteRoutineTaskChanged } from './goals'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function client() {
  const query = new QueryClient()
  query.setQueryData(goalQueryKeys.list('m1'), { goals: [{ id: 'g1', taskRefs: [{ projectId: 'p1', runId: 'r1' }] }] })
  query.setQueryData(goalQueryKeys.detail('m1', 'g1'), { goal: { id: 'g1', taskRefs: [{ projectId: 'p1', runId: 'r1' }] }, tasks: [] })
  query.setQueryData(goalQueryKeys.detail('m1', 'g2'), { goal: { id: 'g2', taskRefs: [] }, tasks: [] })
  query.setQueryData(goalQueryKeys.messages('m1', 'g1'), { messages: [] })
  return query
}
const stale = (query: QueryClient, key: readonly unknown[]) => query.getQueryState(key)?.isInvalidated === true

describe('goal live updates', () => {
  it('re-reads a workspace’s goals on goal-change, not their chat', () => {
    const query = client()
    applyGoalChange(query, JSON.stringify({ managerId: 'm1' }))
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(true)
    expect(stale(query, goalQueryKeys.messages('m1', 'g1'))).toBe(false)
  })
  it('re-reads only the goals that list a changed run', () => {
    const query = client()
    noteGoalTaskChanged(query, 'p1', 'r1')
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(true)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(false)
  })
  it('re-reads a goal whose checklist item waits on the changed run, even outside its tasks', () => {
    const query = client()
    query.setQueryData(goalQueryKeys.detail('m1', 'g2'), {
      goal: { id: 'g2', taskRefs: [], checklist: { mine: [{ id: 'i1', title: 'Fix it', done: false, task: { projectId: 'p2', runId: 'child' } }] } },
      tasks: [],
    })
    noteGoalTaskChanged(query, 'p2', 'child')
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(true)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(false)
  })
  it('ignores a run no goal lists, and a malformed event', () => {
    const query = client()
    noteGoalTaskChanged(query, 'p9', 'r9')
    applyGoalChange(query, 'not json')
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(false)
  })
})

describe('routine run live updates', () => {
  const routines = (outcome: string) => ({
    routines: [{ id: 'automation:p1:a1', runs: [{ id: 'run:r1', at: '2026-12-10T09:00:00.000Z', outcome, summary: 'Sample task', destination: { kind: 'task', label: 'Task · Sample task', projectId: 'p1', runId: 'r1' } }] }],
  })
  function routineClient(outcome: string) {
    const query = new QueryClient()
    query.setQueryData(goalQueryKeys.routines('m1'), routines(outcome))
    query.setQueryData(goalQueryKeys.routines('m1', 'g1'), routines(outcome))
    query.setQueryData(goalQueryKeys.routines('m2'), { routines: [] })
    return query
  }
  it('re-reads every routine list whose queued run’s task started', () => {
    const query = routineClient('queued')
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'running' })
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.routines('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.routines('m1', 'g1'))).toBe(true)
    expect(stale(query, goalQueryKeys.routines('m2'))).toBe(false)
  })
  it('re-reads a running run whose task settled, or was deleted', () => {
    const query = routineClient('running')
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'done' })
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.routines('m1'))).toBe(true)
    const deleted = routineClient('running')
    noteRoutineTaskChanged(deleted, 'p1', 'r1', undefined)
    vi.advanceTimersByTime(400)
    expect(stale(deleted, goalQueryKeys.routines('m1'))).toBe(true)
  })
  it('leaves a list alone when the run’s state is unchanged, or no routine lists the task', () => {
    const query = routineClient('running')
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'running' })
    noteRoutineTaskChanged(query, 'p1', 'other', { status: 'done' })
    noteRoutineTaskChanged(query, 'p2', 'r1', { status: 'done' })
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.routines('m1'))).toBe(false)
  })
  // Parity with the read model (`routineOutcomeOfTask` over `deriveTaskState`), not the bare status.
  it('a review task whose PR merged reads as done, so a running run re-reads', () => {
    const query = routineClient('running')
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'review', finishedAt: '2026-12-10T09:10:00.000Z', prEnded: { number: 7, state: 'merged', at: '2026-12-10T09:20:00.000Z' } })
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.routines('m1'))).toBe(true)
  })
  it('a task parked waiting on the user re-reads a running run, so it stops reading as running', () => {
    const query = routineClient('running')
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'waiting' })
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.routines('m1'))).toBe(true)
  })
  it('a failed task waiting to auto-resume still reads as running: no refetch per event', () => {
    const query = routineClient('running')
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'failed', autoResumeAt: '2026-12-10T10:00:00.000Z' })
    noteRoutineTaskChanged(query, 'p1', 'r1', { status: 'failed', autoResumeAt: '2026-12-10T10:00:00.000Z' })
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.routines('m1'))).toBe(false)
  })
})
