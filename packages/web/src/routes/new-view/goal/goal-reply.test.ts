import { describe, expect, it } from 'vitest'

import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import { actionMessage, assistantMessage } from '@/routes/manager/manager-fixtures'

import type { GoalTask } from './goal-data'
import { selectGoalDecisions } from './goal-reply'

const task = (overrides: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'alpha', runId: 'run1', linkedAt: 't', title: 'Fix it', status: 'running', taskState: 'in_progress', workflow: 'quick-task',
  lastActivityAt: '2026-11-30T10:00:00.000Z', createdAt: '2026-11-30T09:00:00.000Z', ...overrides,
})

const ask = (seq: number, about: NonNullable<Extract<ManagerMessage, { kind: 'assistant' }>['ask']>['about'], extra: Partial<Extract<ManagerMessage, { kind: 'assistant' }>> = {}) =>
  assistantMessage(seq, { at: `2026-11-30T10:0${seq}:00.000Z`, ...extra, ask: { ...(extra.ask ?? {}), ...(about ? { about } : {}), questions: [{ header: `Pick ${seq}`, question: `Question ${seq}?`, options: [{ label: 'a' }, { label: 'b' }] }] } })

const merge = (seq: number, number: number, at = `2026-11-30T10:0${seq}:00.000Z`) =>
  actionMessage(seq, { at, action: { type: 'merge-pr', projectId: 'alpha', number, title: `PR ${number}`, method: 'squash' } })

const tasks = [task({ prNumber: 12 }), task({ runId: 'run2' })]

describe('selectGoalDecisions', () => {
  it('a blind publishing card is superseded by a later card with the drafts from the same task (#2616)', () => {
    const post = (seq: number, preview?: object) => assistantMessage(seq, {
      at: `2026-11-30T10:0${seq}:00.000Z`,
      ask: { about: [{ task: 'alpha/run2' }, { pr: 12 }], ...(preview ? { preview } : {}), questions: [{ header: `Post ${seq}`, question: 'Post the review drafts?', options: [{ label: 'Post' }, { label: "Don't post" }] }] },
    })
    expect(selectGoalDecisions(tasks, [], [post(1)], 'card').map((m) => m.id)).toEqual(['m1'])
    expect(selectGoalDecisions(tasks, [], [post(1), post(2, { items: [{ body: 'x' }] })], 'card').map((m) => m.id)).toEqual(['m2'])
  })

  it('takes the workspace merges and asks that name one of the goal’s pull requests or tasks', () => {
    const workspace = [merge(1, 12), merge(2, 99), ask(3, [{ pr: 12 }]), ask(4, [{ task: 'alpha/run2' }]), ask(5, [{ pr: 99 }]), ask(6, undefined)]
    expect(selectGoalDecisions(tasks, [], workspace, 'card').map((m) => m.id)).toEqual(['a1', 'm3', 'm4'])
  })

  it('keeps the goal’s own open decisions and orders everything oldest first', () => {
    const own = [ask(7, undefined), merge(2, 55)]
    const workspace = [merge(1, 12, '2026-11-30T10:05:00.000Z')]
    expect(selectGoalDecisions(tasks, own, workspace, 'card').map((m) => m.id)).toEqual(['a2', 'a1', 'm7'])
  })

  it('drops answered, closed and settled items', () => {
    const workspace = [
      actionMessage(1, { status: 'done' }),
      ask(2, [{ pr: 12 }], { askAnswer: { answers: {} } as never }),
      ask(3, [{ pr: 12 }], { askClosed: { reason: 'dismissed', at: 't' } as never }),
    ]
    expect(selectGoalDecisions(tasks, [], workspace, 'card')).toEqual([])
  })

  it('drops a superseded ask, in the workspace and in the goal’s own chat', () => {
    const older = ask(1, [{ pr: 12 }], { ask: { id: 'card', questions: [] } })
    const newer = ask(2, [{ pr: 12 }], { ask: { id: 'card', questions: [] } })
    expect(selectGoalDecisions(tasks, [], [older, newer], 'card').map((m) => m.id)).toEqual(['m2'])
    expect(selectGoalDecisions(tasks, [older, newer], [], 'card').map((m) => m.id)).toEqual(['m2'])
  })

  it('hides merge proposals when merges are not proposed, but keeps questions', () => {
    expect(selectGoalDecisions(tasks, [], [merge(1, 12), ask(2, [{ pr: 12 }])], 'off').map((m) => m.id)).toEqual(['m2'])
  })

  it('counts a message the approvals list and the chat both hold once', () => {
    expect(selectGoalDecisions(tasks, [], [merge(1, 12), merge(1, 12)], 'chip')).toHaveLength(1)
  })

  it('takes a pending split filed under this goal, and no other goal’s', () => {
    const split = (seq: number, goalId: string) => actionMessage(seq, { at: `2026-11-30T10:0${seq}:00.000Z`, action: { type: 'split', goalId, title: 'Speed up filters', projectId: 'alpha', runId: 'run9' } })
    expect(selectGoalDecisions(tasks, [], [split(1, 'reviews'), split(2, 'search')], 'card', 'reviews').map((m) => m.id)).toEqual(['a1'])
  })

  it('takes a pending handoff raised in this goal, and no other goal’s (#uc=handoff)', () => {
    const handoff = (seq: number, goalId: string) => actionMessage(seq, { at: `2026-11-30T10:0${seq}:00.000Z`, action: { type: 'handoff', goalId, projectId: 'storefront', workspaceId: 'delivery', workspaceName: 'Delivery', title: 'Retry 451s', text: 'A 451 drops the email.' } })
    expect(selectGoalDecisions(tasks, [], [handoff(1, 'login'), handoff(2, 'search')], 'card', 'login').map((m) => m.id)).toEqual(['a1'])
  })
})
