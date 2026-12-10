import { describe, expect, it } from 'vitest'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import type { GoalSummary, GoalTask } from './goal-data'
import { goalRailSections } from './goal-panel'
import { withForgeStates } from './goal-tasks'
import { deriveWhatsLeftItems } from './goal-whats-left'

let seq = 0
const task = (over: Partial<GoalTask> = {}): GoalTask => {
  seq++
  return {
    projectId: 'shop', runId: `r${seq}`, linkedAt: 't', title: `Task ${seq}`, status: 'waiting', taskState: 'waiting_on_you', workflow: 'quick-task',
    lastActivityAt: '2026-10-14T10:00:00.000Z', createdAt: '2026-10-14T09:00:00.000Z', ...over,
  }
}
const goal: Pick<GoalSummary, 'title'> = { title: 'Release the storefront' }

describe('the goal page\'s one task source', () => {
  // The report: four merged PRs whose runs still wait on a stale question (not stamped yet).
  const tasks = [17, 16, 14, 12].map((pr) => task({ prNumber: pr }))
  const merged = new Map<string, ReferenceStatus>(tasks.map((t) => [`shop#${t.prNumber}`, 'merged']))

  it('reads a task whose PR the forge reports merged or closed as done, but leaves working tasks alone', () => {
    const statuses = new Map<string, ReferenceStatus>([['shop#1', 'merged'], ['shop#2', 'closed'], ['shop#3', 'merged'], ['shop#4', 'ready']])
    const out = withForgeStates([
      task({ prNumber: 1 }),
      task({ prNumber: 2, taskState: 'failed' }),
      task({ prNumber: 3, taskState: 'in_progress' }),
      task({ prNumber: 4 }),
      task({}),
    ], statuses)
    expect(out.map((t) => t.taskState)).toEqual(['done', 'done', 'in_progress', 'waiting_on_you', 'waiting_on_you'])
  })

  it('makes the header\'s "left" and the rail agree: nothing left, and every PR under Done', () => {
    const view = withForgeStates(tasks, merged)
    const left = deriveWhatsLeftItems(goal, view, undefined, null, merged).filter((item) => !item.done)
    const rail = goalRailSections(view)
    expect(left).toEqual([])
    expect(rail.code).toEqual([])
    expect(rail.done).toHaveLength(4)
  })

  it('and with an open PR both count the same one', () => {
    const open = new Map(merged)
    open.set('shop#12', 'ready')
    const view = withForgeStates(tasks, open)
    const left = deriveWhatsLeftItems(goal, view, undefined, null, open).filter((item) => !item.done)
    expect(left.map((item) => item.id)).toEqual(['pr:shop#12'])
    expect(goalRailSections(view).code.map((group) => group.prNumber)).toEqual([12])
  })

  it('keeps a finished review’s open PR under Code changes and uses stored merge evidence while loading', () => {
    const review = task({ prNumber: 2616, workflow: 'review', taskState: 'done', prStatus: 'draft' })
    const links = new Map([['shop#2616', '/goal#merge']])
    const draft = withForgeStates([review], new Map())
    expect(deriveWhatsLeftItems(goal, draft, links)[0]).toMatchObject({ done: false, sub: 'Draft pull request' })
    expect(goalRailSections(draft).code.map((group) => group.prNumber)).toEqual([2616])
    const merged = withForgeStates([review], new Map([['shop#2616', 'merged']]))
    expect(deriveWhatsLeftItems(goal, merged, links)[0]).toMatchObject({ done: true, sub: 'Merged' })
    expect(goalRailSections(merged, links).done[0]).toMatchObject({ kind: 'group', group: { prNumber: 2616 } })
    expect(deriveWhatsLeftItems(goal, merged, links, null, new Map([['shop#2616', 'draft']]))[0]?.done).toBe(true)
  })

  it('keeps the end date with its forge state when a closed PR reopens or later merges', () => {
    const closed = task({ prNumber: 42, prStatus: 'closed', prEndedAt: '2026-11-02T10:00:00.000Z' })
    expect(withForgeStates([closed], new Map([['shop#42', 'closed']]))[0]?.prEndedAt).toBe(closed.prEndedAt)
    for (const status of ['ready', 'merged'] as const) {
      expect(withForgeStates([closed], new Map([['shop#42', status]]))[0]?.prEndedAt).toBeUndefined()
    }
  })
})
