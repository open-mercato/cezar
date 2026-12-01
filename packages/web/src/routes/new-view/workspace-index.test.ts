import { describe, expect, it } from 'vitest'
import type { GoalSummary, ManagerSummary, Routine, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { canHold, canTake } from './hand-off-dialog'
import { groupRows, isGroupOpen } from './new-view-tasks-tab'
import { byWorkspace, isFailingRoutine, placeOf, placeTasks } from './workspace-index'

const ws = (id: string, projects: ManagerSummary['projects'], followedTasks: string[] = []) =>
  ({ id, name: id, projects, followedTasks }) as unknown as ManagerSummary
const goal = (id: string, taskRefs: { projectId: string; runId: string }[] = []) =>
  ({ id, title: id, taskRefs, kind: 'outcome', status: 'active' }) as unknown as GoalSummary
const run = (projectId: string, id: string, extra: Partial<RunIndexEntry> = {}) =>
  ({ projectId, id, title: id, status: 'done', createdAt: '2026-12-01T00:00:00.000Z', ...extra }) as unknown as RunIndexEntry

describe('placeTasks', () => {
  const delivery = ws('delivery', ['web', 'api'])
  const web = ws('web-only', ['web'], ['web/followed'])
  const everything = ws('all', 'all')
  const ship = goal('ship', [{ projectId: 'api', runId: 'linked' }])
  const index = { workspaces: [everything, delivery, web], goals: new Map([['delivery', [ship]]]) }

  it('puts a goal-linked task in that goal, ahead of follows and coverage', () => {
    const places = placeTasks([run('api', 'linked')], index)
    expect(placeOf(places, 'api', 'linked')).toEqual({ workspace: delivery, goal: ship })
  })

  it('puts a followed task in the workspace that follows it', () => {
    const places = placeTasks([run('web', 'followed')], index)
    expect(placeOf(places, 'web', 'followed')).toEqual({ workspace: web, goal: undefined })
  })

  it('falls back to the smallest workspace covering the project, with "all" last', () => {
    const places = placeTasks([run('web', 'a'), run('api', 'b'), run('docs', 'c')], index)
    expect(placeOf(places, 'web', 'a').workspace).toBe(web)
    expect(placeOf(places, 'api', 'b').workspace).toBe(delivery)
    expect(placeOf(places, 'docs', 'c').workspace).toBe(everything)
  })

  it('leaves a task no workspace sees without a place', () => {
    const places = placeTasks([run('docs', 'c')], { workspaces: [delivery], goals: new Map() })
    expect(placeOf(places, 'docs', 'c')).toEqual({ workspace: undefined, goal: undefined })
    expect(placeOf(places, 'nope', 'x')).toEqual({ workspace: undefined, goal: undefined })
  })
})

describe('workspace index helpers', () => {
  it('pairs each workspace with its list and defaults a missing one to empty', () => {
    const map = byWorkspace([ws('a', 'all'), ws('b', 'all')], [[1, 2], undefined])
    expect(map.get('a')).toEqual([1, 2])
    expect(map.get('b')).toEqual([])
  })

  it('counts a routine as failing only when it is on and its newest run failed', () => {
    const routine = (enabled: boolean, outcome?: string) => ({ enabled, runs: outcome ? [{ outcome }] : [] }) as unknown as Routine
    expect(isFailingRoutine(routine(true, 'failed'))).toBe(true)
    expect(isFailingRoutine(routine(false, 'failed'))).toBe(false)
    expect(isFailingRoutine(routine(true, 'ok'))).toBe(false)
    expect(isFailingRoutine(routine(true))).toBe(false)
  })

  it('lets only a workspace that sees the project take a hand-off', () => {
    expect(canTake(ws('a', 'all'), 'web')).toBe(true)
    expect(canTake(ws('b', ['web']), 'web')).toBe(true)
    expect(canTake(ws('c', ['api']), 'web')).toBe(false)
  })

  it('offers only open goals that are unscoped or scoped to the task\'s project', () => {
    const scoped = (projects: string[] | undefined, status = 'active') => ({ ...goal('g'), projects, status }) as unknown as GoalSummary
    expect(canHold(scoped(undefined), 'web')).toBe(true)
    expect(canHold(scoped([]), 'web')).toBe(true)
    expect(canHold(scoped(['web']), 'web')).toBe(true)
    expect(canHold(scoped(['api']), 'web')).toBe(false)
    expect(canHold(scoped(undefined, 'done'), 'web')).toBe(false)
  })
})

describe('groupRows', () => {
  it('orders workspaces as listed with unplaced last, goals by the workspace order, and rows by state then recency', () => {
    const a = ws('a', 'all')
    const b = ws('b', 'all')
    const first = goal('first')
    const second = goal('second')
    type Row = Parameters<typeof groupRows>[0][number]
    const row = (id: string, state: Row['state'], place: Row['place'], at: string): Row =>
      ({ run: run('p', id, { createdAt: at }), state, place, projectName: 'p' })
    const groups = groupRows([
      row('none', 'done', { workspace: undefined, goal: undefined }, '2026-12-01T00:00:00.000Z'),
      row('b-old', 'done', { workspace: b, goal: undefined }, '2026-11-01T00:00:00.000Z'),
      row('a-second', 'done', { workspace: a, goal: second }, '2026-12-01T00:00:00.000Z'),
      row('a-first-done', 'done', { workspace: a, goal: first }, '2026-12-01T00:00:00.000Z'),
      row('a-first-waiting', 'waiting_on_you', { workspace: a, goal: first }, '2026-10-01T00:00:00.000Z'),
      row('a-loose', 'failed', { workspace: a, goal: undefined }, '2026-12-01T00:00:00.000Z'),
    ], [a, b], new Map([['a', [first, second]]]))
    expect(groups.map((group) => group.key)).toEqual(['a', 'b', 'none'])
    expect(groups[0]!.goals.map((g) => g.key)).toEqual(['first', 'second', ''])
    expect(groups[0]!.goals[0]!.rows.map((r) => r.run.id)).toEqual(['a-first-waiting', 'a-first-done'])
    expect(groups[0]!.count).toBe(4)
  })
})

describe('isGroupOpen', () => {
  const rows = [{ run: run('p', 'a') }, { run: run('p', 'b') }]
  it('keeps a folded group open while it holds a selected row', () => {
    expect(isGroupOpen({ expanded: false, searching: false, rows, selected: new Set() })).toBe(false)
    expect(isGroupOpen({ expanded: false, searching: false, rows, selected: new Set(['p/b']) })).toBe(true)
    expect(isGroupOpen({ expanded: false, searching: false, rows, selected: new Set(['q/b']) })).toBe(false)
    expect(isGroupOpen({ expanded: true, searching: false, rows, selected: new Set() })).toBe(true)
    expect(isGroupOpen({ expanded: false, searching: true, rows, selected: new Set() })).toBe(true)
  })
})
