import { describe, expect, it } from 'vitest'
import type { GoalSummary, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { canHold, canTake } from './hand-off-dialog'
import { byWorkspace, placeOf, placeTasks } from './workspace-index'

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
