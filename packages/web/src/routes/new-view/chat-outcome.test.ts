import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { movedOutcome, moveTargets, outcomesOf } from './chat-outcome'

type User = Extract<ManagerMessage, { kind: 'user' }>
const at = '2026-12-10T10:00:00.000Z'
const task = { projectId: 'sample', runId: 'r1' }
const goal = (id: string, title: string, extra: { status?: 'active' | 'done'; tasks?: (typeof task)[] } = {}) =>
  ({ id, title, status: extra.status ?? 'active', taskRefs: (extra.tasks ?? []).map((ref) => ({ ...ref, linkedAt: at })) }) as const

describe('the outcome line’s Move (item-a7bf0f)', () => {
  const said: User = { id: 'u1', seq: 1, at, kind: 'user', text: 'Fix the login redirect', landed: { kind: 'goal', goalId: 'login', goalTitle: 'Login flow', task } }

  it('carries the task a message started, landed or picked on its card', () => {
    expect(outcomesOf(said, [said])).toEqual([{ state: 'done', text: 'Added to “Login flow”, a task started', goalId: 'login', task }])
    const plain: User = { id: 'u2', seq: 1, at, kind: 'user', text: 'Make search faster' }
    const card = { id: 'p', seq: 2, at, kind: 'action', status: 'done', reason: 'r', result: 'New goal “Make search faster”, tracking it', action: { type: 'goal-proposal', proposalKind: 'new-goal', sourceMessageId: 'u2', title: 'Make search faster', projectId: 'sample', runId: 'r1', resultGoalId: 'g1' } } as unknown as ManagerMessage
    expect(outcomesOf(plain, [plain, card])).toEqual([{ state: 'done', text: 'New goal “Make search faster”, tracking it', goalId: 'g1', task }])
    // Passed to another workspace: its task is not this workspace's to move.
    const there = { ...card, action: { ...(card as { action: object }).action, resultWorkspaceId: 'other' } } as unknown as ManagerMessage
    expect(outcomesOf(plain, [plain, there])[0]).not.toHaveProperty('task')
  })

  it('offers the workspace’s other open goals, then Quick tasks, then a new goal', () => {
    const goals = [goal('login', 'Login flow'), goal('search', 'Search speed'), goal('old', 'Old work', { status: 'done' }), goal('quick-tasks', 'Quick tasks')]
    expect(moveTargets(goals, 'login')).toEqual([
      { kind: 'goal', goalId: 'search', title: 'Search speed' },
      { kind: 'quick-tasks', goalId: 'quick-tasks' },
      { kind: 'new-goal' },
    ])
    // Already in Quick tasks: no Quick tasks; none yet: the pinned id, made on the move.
    expect(moveTargets(goals, 'quick-tasks').map((target) => target.kind)).toEqual(['goal', 'goal', 'new-goal'])
    expect(moveTargets([goal('login', 'Login flow')], 'login')).toEqual([{ kind: 'quick-tasks', goalId: 'quick-tasks' }, { kind: 'new-goal' }])
  })

  it('follows the task once moved, and stays put while it is where it landed or goals are loading', () => {
    const [landed] = outcomesOf(said, [said])
    expect(movedOutcome(landed!, undefined)).toBe(landed)
    expect(movedOutcome(landed!, [goal('login', 'Login flow', { tasks: [task] })])).toBe(landed)
    expect(movedOutcome(landed!, [goal('login', 'Login flow'), goal('search', 'Search speed', { tasks: [task] })]))
      .toMatchObject({ text: 'Moved to “Search speed”', goalId: 'search', task })
    expect(movedOutcome(landed!, [goal('q', 'Quick tasks', { tasks: [task] })])).toMatchObject({ text: 'Moved to Quick tasks', goalId: 'q' })
  })
})
