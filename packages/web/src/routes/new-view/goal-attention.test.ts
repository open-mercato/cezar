import type { AttentionItem, GoalSummary } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { goalActions, goalAttentionReason, goalSidebarAttention } from './goal-attention'

const pr = (number: number) => `https://github.com/fixture-workshop/paper-sample/pull/${number}`
const goal: Pick<GoalSummary, 'id' | 'status' | 'attention'> = {
  id: 'print', status: 'active',
  attention: {
    unread: false,
    tasks: [
      { projectId: 'paper', runId: 'verdict' },
      { projectId: 'paper', runId: 'ink-check', failure: 'failed' },
      { projectId: 'paper', runId: 'wait-for-answer' },
    ],
    pullRequests: [16, 18, 19, 20].map((number) => ({ projectId: 'paper', number, url: pr(number) })),
    decisions: [{ kind: 'question', messageId: 'paper stock / 2', title: 'Which stock?' }],
  },
}
const attention = (item: Partial<AttentionItem>): AttentionItem => ({ key: 'key', kind: 'task', title: '', since: '', counted: true, ...item })

describe('goal actions', () => {
  it('only links the current actionable question for each routine task', () => {
    const routineGoal = {
      ...goal,
      attention: {
        unread: false,
        tasks: [
          { projectId: 'paper', runId: 'working', routineQuestionId: null },
          { projectId: 'paper', runId: 'awaiting', routineQuestionId: 'current' },
        ],
        pullRequests: [],
        decisions: [],
      },
    }
    const items = [
      attention({ kind: 'question', projectId: 'paper', runId: 'working', questionKey: 'r:paper:working:stale' }),
      attention({ kind: 'question', projectId: 'paper', runId: 'awaiting', questionKey: 'r:paper:awaiting:previous' }),
      attention({ kind: 'question', projectId: 'paper', runId: 'awaiting', questionKey: 'r:paper:awaiting:current' }),
    ]
    expect(goalActions('stamps', routineGoal, items, () => ({ state: 'unavailable' })).map(({ href }) => href)).toEqual([
      '/ws/stamps/goals/print/tasks/paper/awaiting#ask-current',
    ])
  })

  it('links real decisions, writable PRs and failures with the exact scope', () => {
    const actions = goalActions('stamps', goal, [
      attention({ projectId: 'paper', runId: 'verdict' }),
      attention({ kind: 'failed', title: 'Check the ink', projectId: 'paper', runId: 'ink-check', counted: false }),
      attention({ kind: 'failed', projectId: 'stone', runId: 'ink-check' }),
      attention({ kind: 'failed', projectId: 'paper', runId: 'verdict' }),
      attention({ kind: 'question', projectId: 'paper', runId: 'wait-for-answer', questionKey: 'r:paper:wait-for-answer:ask', title: 'Choose a font' }),
      attention({ kind: 'question', projectId: 'paper', runId: 'verdict', settled: { why: 'work-ended', detail: 'done' } }),
      attention({ kind: 'approval', managerId: 'another-workspace', goalId: goal.id, actionId: 'wrong-scope' }),
      attention({ kind: 'approval', managerId: 'stamps', goalId: goal.id, actionId: 'placement', title: 'Approve the placement' }),
    ], ({ number }) => {
      if (number === 16) return { state: 'ready', status: 'ready', mergeReadyUrl: pr(16) }
      if (number === 18) return { state: 'ready', status: 'ready', conflicting: true }
      if (number === 19) return { state: 'ready', status: 'ready', mergeReadyUrl: 'https://github.com/fixture-workshop/stone-sample/pull/19' }
      return { state: 'unavailable', status: 'ready' }
    })
    expect(actions.map((action) => action.href)).toEqual([
      '/ws/stamps/goals/print#decision-paper%20stock%20%2F%202',
      '/ws/stamps/goals/print/tasks/paper/wait-for-answer#ask',
      '/ws/stamps/goals/print#decision-placement',
      pr(16),
      '/ws/stamps/goals/print/tasks/paper/ink-check',
    ])
    expect(goalAttentionReason(actions)).toBe('PR #16 ready to merge · 2 questions · 1 approval · 1 failure')
  })
})

describe('sidebar bold state (item-e188be)', () => {
  const base = { unread: false, tasks: [], pullRequests: [], decisions: [], openCards: { questions: 0, approvals: 0 } }
  it('bolds a goal whose routine rows wait on the user, even with no open card', () => {
    expect(goalSidebarAttention({ ...base, routineSteps: [{ itemId: 'a', title: 'Post your review of PR 7' }] }, [])).toEqual({
      hasOpenCard: true, attentionReason: '1 step needs you',
    })
    expect(goalSidebarAttention(base, [])).toEqual({ hasOpenCard: false, attentionReason: null })
  })
})
