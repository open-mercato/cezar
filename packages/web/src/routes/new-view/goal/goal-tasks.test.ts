import { describe, expect, it } from 'vitest'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import { groupGoalBranches, openGoalBranches, splitClosedBranches } from './goal-branch-list'
import type { GoalTask } from './goal-data'
import { withForgeStates } from './goal-tasks'

let seq = 0
const task = (over: Partial<GoalTask> = {}): GoalTask => {
  seq++
  return {
    projectId: 'shop', runId: `r${seq}`, linkedAt: 't', title: `Task ${seq}`, status: 'waiting', taskState: 'waiting_on_you', workflow: 'quick-task',
    lastActivityAt: '2026-10-14T10:00:00.000Z', createdAt: '2026-10-14T09:00:00.000Z', ...over,
  }
}

describe('the goal page\'s one task source', () => {
  // The report: four merged PRs whose runs still wait on a stale question (not stamped yet).
  const tasks = [17, 16, 14, 12].map((pr) => task({ prNumber: pr, branch: `cez/b${pr}`, hasBranchChanges: true }))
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

  it('makes Mark done\'s open branches and the panel agree: nothing open, every PR under Closed', () => {
    const view = withForgeStates(tasks, merged)
    const split = splitClosedBranches(groupGoalBranches(view), merged, undefined)
    expect(openGoalBranches(view, merged)).toEqual([])
    expect(split.live).toEqual([])
    expect(split.closed).toHaveLength(4)
  })

  it('and with an open PR both name the same one', () => {
    const open = new Map(merged)
    open.set('shop#12', 'ready')
    const view = withForgeStates(tasks, open)
    expect(openGoalBranches(view, open)).toEqual(['cez/b12'])
    expect(splitClosedBranches(groupGoalBranches(view), open, undefined).live.map((row) => row.task.prNumber)).toEqual([12])
  })

  it('keeps the end date with its forge state when a closed PR reopens or later merges', () => {
    const closed = task({ prNumber: 42, prStatus: 'closed', prEndedAt: '2026-11-02T10:00:00.000Z' })
    expect(withForgeStates([closed], new Map([['shop#42', 'closed']]))[0]?.prEndedAt).toBe(closed.prEndedAt)
    for (const status of ['ready', 'merged'] as const) {
      expect(withForgeStates([closed], new Map([['shop#42', status]]))[0]?.prEndedAt).toBeUndefined()
    }
  })
})
