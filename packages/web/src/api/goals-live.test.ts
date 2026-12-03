import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { applyGoalChange, goalQueryKeys, noteGoalTaskChanged } from './goals'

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
