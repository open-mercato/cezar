import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RoutinesResponse } from '@open-mercato/cezar-api-client'

import { applyGoalChange, goalQueryKeys, isRoutinesQueryKey, noteGoalTaskChanged, noteRoutineTaskChanged, ROUTINE_DUE_SETTLE_MS, ROUTINE_OVERDUE_MAX_POLL_MS, ROUTINE_OVERDUE_POLL_MS, routinesRefetchDelay, useWorkspaceRoutines, type RoutinesOverdueBackoff } from './goals'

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

describe('routines read model refresh after a due slot', () => {
  const at = (iso: string) => Date.parse(iso)
  const routines = (...rows: { enabled: boolean; nextRunAt?: string }[]) => ({ routines: rows }) as unknown as RoutinesResponse

  it('re-reads just after the earliest enabled slot, so a missed event cannot freeze the card', () => {
    const data = routines({ enabled: true, nextRunAt: '2026-12-11T13:00:00.000Z' }, { enabled: true, nextRunAt: '2026-12-11T12:00:00.000Z' }, { enabled: false, nextRunAt: '2026-12-11T11:00:00.000Z' })
    expect(routinesRefetchDelay(data, at('2026-12-11T11:30:00.000Z'))).toBe(30 * 60_000 + ROUTINE_DUE_SETTLE_MS)
  })

  it('treats a slot at now as overdue: the server clamps an overdue job to its own clock', () => {
    const now = at('2026-12-11T12:30:00.000Z')
    expect(routinesRefetchDelay(routines({ enabled: true, nextRunAt: new Date(now).toISOString() }), now)).toBe(ROUTINE_OVERDUE_POLL_MS)
    expect(routinesRefetchDelay(routines({ enabled: true, nextRunAt: '2026-12-11T12:00:00.000Z' }), now)).toBe(ROUTINE_OVERDUE_POLL_MS)
  })

  it('backs off while a slot stays due, once per new answer, and resets when it moves on', () => {
    const now = at('2026-12-11T12:30:00.000Z')
    const due = routines({ enabled: true, nextRunAt: '2026-12-11T12:00:00.000Z' })
    const backoff: RoutinesOverdueBackoff = {}
    expect(routinesRefetchDelay(due, now, now + 1, backoff)).toBe(ROUTINE_OVERDUE_POLL_MS)
    // The same answer asked again (a re-render) keeps its wait, and so does a fetch in flight.
    expect(routinesRefetchDelay(due, now, now + 1, backoff)).toBe(ROUTINE_OVERDUE_POLL_MS)
    expect(routinesRefetchDelay(due, now, now + 1, backoff, true)).toBe(ROUTINE_OVERDUE_POLL_MS)
    expect(routinesRefetchDelay(due, now, now + 2, backoff)).toBe(2 * ROUTINE_OVERDUE_POLL_MS)
    for (let answer = 3; answer < 10; answer += 1) routinesRefetchDelay(due, now, now + answer, backoff)
    expect(routinesRefetchDelay(due, now, now + 10, backoff)).toBe(ROUTINE_OVERDUE_MAX_POLL_MS)
    const later = routines({ enabled: true, nextRunAt: '2026-12-11T14:00:00.000Z' })
    expect(routinesRefetchDelay(later, now, now + 11, backoff)).toBe(90 * 60_000 + ROUTINE_DUE_SETTLE_MS)
    expect(routinesRefetchDelay(due, now, now + 12, backoff)).toBe(ROUTINE_OVERDUE_POLL_MS)
  })

  it('backs off a held slot whose server clock runs ahead of the browser', () => {
    const skew = 3_000
    const backoff: RoutinesOverdueBackoff = {}
    const served = (fetchedAt: number) => routines({ enabled: true, nextRunAt: new Date(fetchedAt + skew).toISOString() })
    const first = at('2026-12-11T12:30:00.000Z')
    // Alone, a slot 3 s ahead reads as a future one.
    expect(routinesRefetchDelay(served(first), first, first, backoff)).toBe(skew + ROUTINE_DUE_SETTLE_MS)
    // That slot came due and the server names one about now again: held, so the overdue pace and its backoff apply.
    const second = first + skew + ROUTINE_DUE_SETTLE_MS
    expect(routinesRefetchDelay(served(second), second, second, backoff)).toBe(ROUTINE_OVERDUE_POLL_MS)
    const third = second + ROUTINE_OVERDUE_POLL_MS
    expect(routinesRefetchDelay(served(third), third, third, backoff)).toBe(2 * ROUTINE_OVERDUE_POLL_MS)
  })

  it('a held slot backed off to the cap never masks another routine’s slot still ahead', () => {
    const now = at('2026-12-11T12:30:00.000Z')
    const backoff: RoutinesOverdueBackoff = {}
    const held = { enabled: true, nextRunAt: '2026-12-11T12:00:00.000Z' }
    for (let answer = 1; answer <= 6; answer += 1) routinesRefetchDelay(routines(held), now, now + answer, backoff)
    expect(routinesRefetchDelay(routines(held), now, now + 6, backoff)).toBe(ROUTINE_OVERDUE_MAX_POLL_MS)
    const soon = routines(held, { enabled: true, nextRunAt: '2026-12-11T12:32:00.000Z' })
    expect(routinesRefetchDelay(soon, now, now + 7, backoff)).toBe(2 * 60_000 + ROUTINE_DUE_SETTLE_MS)
  })

  it('stops with nothing scheduled', () => {
    expect(routinesRefetchDelay(routines({ enabled: true }, { enabled: false, nextRunAt: '2026-12-11T12:00:00.000Z' }), at('2026-12-11T12:30:00.000Z'))).toBe(false)
    expect(routinesRefetchDelay(undefined)).toBe(false)
  })

  it('polls at the overdue pace when the server floored an overdue slot to the fetch time', () => {
    const fetchedAt = at('2026-12-11T12:30:00.000Z')
    const data = routines({ enabled: true, nextRunAt: '2026-12-11T12:30:00.000Z' })
    expect(routinesRefetchDelay(data, fetchedAt + 1_000, fetchedAt)).toBe(ROUTINE_OVERDUE_POLL_MS)
  })

  it('matches every cached routines read model and nothing else', () => {
    expect(isRoutinesQueryKey(goalQueryKeys.routines('m1'))).toBe(true)
    expect(isRoutinesQueryKey(goalQueryKeys.routines('m2', 'g1'))).toBe(true)
    expect(isRoutinesQueryKey(goalQueryKeys.list('m1'))).toBe(false)
  })

  it('the hook re-reads on its own once the slot has come due', async () => {
    vi.setSystemTime(at('2026-12-11T12:00:00.000Z'))
    const body = JSON.stringify({ routines: [{ enabled: true, nextRunAt: '2026-12-11T12:00:05.000Z' }] })
    const fetchRoutines = vi.fn(async () => new Response(body, { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchRoutines)
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const hook = renderHook(() => useWorkspaceRoutines('m1'), { wrapper: ({ children }) => createElement(QueryClientProvider, { client: query }, children) })
    await vi.advanceTimersByTimeAsync(0)
    expect(hook.result.current.isSuccess).toBe(true)
    expect(fetchRoutines).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000 + ROUTINE_DUE_SETTLE_MS + 100)
    expect(fetchRoutines).toHaveBeenCalledTimes(2)
    hook.unmount()
    query.clear()
    vi.unstubAllGlobals()
  })

  it('the hook’s first overdue re-read comes after 60 s, not 120 s', async () => {
    vi.setSystemTime(at('2026-12-11T12:00:00.000Z'))
    let calls = 0
    // The first answer names a slot 5 s ahead; every later one is still due (the server floors it to now).
    const fetchRoutines = vi.fn(async () => {
      calls += 1
      const nextRunAt = calls === 1 ? '2026-12-11T12:00:05.000Z' : new Date(Date.now()).toISOString()
      return new Response(JSON.stringify({ routines: [{ enabled: true, nextRunAt }] }), { headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchRoutines)
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const hook = renderHook(() => useWorkspaceRoutines('m1'), { wrapper: ({ children }) => createElement(QueryClientProvider, { client: query }, children) })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5_000 + ROUTINE_DUE_SETTLE_MS + 100)
    expect(fetchRoutines).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(ROUTINE_OVERDUE_POLL_MS - 1_000)
    expect(fetchRoutines).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchRoutines).toHaveBeenCalledTimes(3)
    hook.unmount()
    query.clear()
    vi.unstubAllGlobals()
  })
})
