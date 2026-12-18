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
  query.setQueryData(goalQueryKeys.branchSessions('m1', 'g1', 'p1', 'r1'), {
    branch: 'cez/feat',
    prNumber: 42,
    sessions: [{ projectId: 'p1', runId: 'r1', role: 'main', title: 'Build feat', state: 'done', activeMs: 1000, runs: 1, lastActivityAt: '2026-12-10T09:00:00.000Z' }],
    totals: { activeMs: 1000 },
  })
  return query
}
const stale = (query: QueryClient, key: readonly unknown[]) => query.getQueryState(key)?.isInvalidated === true

describe('goal live updates', () => {
  it('re-reads a workspace’s goals and branch sessions on goal-change, not their chat', () => {
    const query = client()
    applyGoalChange(query, JSON.stringify({ managerId: 'm1' }))
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(true)
    expect(stale(query, goalQueryKeys.branchSessions('m1', 'g1', 'p1', 'r1'))).toBe(true)
    expect(stale(query, goalQueryKeys.messages('m1', 'g1'))).toBe(false)
  })
  it('re-reads only the goals and branch sessions that list a changed run', () => {
    const query = client()
    query.setQueryData(goalQueryKeys.branchSessions('m1', 'g2', 'p2', 'other'), {
      branch: 'cez/other',
      sessions: [],
      totals: { activeMs: 0 },
    })
    noteGoalTaskChanged(query, 'p1', 'r1')
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(true)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.branchSessions('m1', 'g1', 'p1', 'r1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(false)
    expect(stale(query, goalQueryKeys.branchSessions('m1', 'g2', 'p2', 'other'))).toBe(false)
  })
  it('re-reads a goal whose attention names the changed run, even outside its task refs', () => {
    const query = client()
    query.setQueryData(goalQueryKeys.detail('m1', 'g2'), {
      goal: { id: 'g2', taskRefs: [], attention: { tasks: [{ projectId: 'p2', runId: 'child' }] } },
      tasks: [],
    })
    noteGoalTaskChanged(query, 'p2', 'child')
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(true)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(false)
  })
  it('re-reads the goal of a dispatched child that is in neither its task refs nor its attention (#2924 review)', () => {
    const query = client()
    // The child's parent is g1's task: its settle refreshes g1, not g2.
    noteGoalTaskChanged(query, 'p1', 'child', ['parent-is-not-listed', 'r1'])
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(true)
    expect(stale(query, goalQueryKeys.list('m1'))).toBe(true)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(false)
  })
  it('a lineage in another project, or a deleted child, refreshes only the goal whose rows list it', () => {
    const query = client()
    query.setQueryData(goalQueryKeys.detail('m1', 'g2'), { goal: { id: 'g2', taskRefs: [] }, tasks: [{ projectId: 'p2', runId: 'gone' }] })
    noteGoalTaskChanged(query, 'p2', 'kid', ['r1'])
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g1'))).toBe(false)
    noteGoalTaskChanged(query, 'p2', 'gone')
    vi.advanceTimersByTime(400)
    expect(stale(query, goalQueryKeys.detail('m1', 'g2'))).toBe(true)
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
