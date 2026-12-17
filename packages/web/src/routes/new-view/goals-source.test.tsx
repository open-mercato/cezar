import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { createQueryClient } from '@/api/query-client'

import { goalIsWorking, useWorkspaceGoals } from './goals-source'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function render(workspaceId: string | null, goals?: unknown[], workingGoalIds?: string[]) {
  const client = createQueryClient()
  if (goals && workspaceId) client.setQueryData(goalQueryKeys.list(workspaceId), { goals })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useWorkspaceGoals(workspaceId, true, workingGoalIds), { wrapper }).result.current
}

describe('useWorkspaceGoals', () => {
  it('uses the scoped open-card count for emphasis even when task attention and navigation differ', () => {
    const result = render('m1', [
      {
        id: 'release', title: 'Release notes', kind: 'once', status: 'active', waitingTaskCount: 1,
        attention: { unread: false, tasks: [], pullRequests: [], decisions: [{ kind: 'question' }], openCards: { questions: 0, approvals: 0 } },
      },
      {
        id: 'print', title: 'Print samples', kind: 'once', status: 'active', waitingTaskCount: 0,
        attention: { unread: false, tasks: [], pullRequests: [], decisions: [], openCards: { questions: 1, approvals: 1 } },
      },
    ])
    expect(result.goals.map(({ hasOpenCard, attentionReason }) => ({ hasOpenCard, attentionReason }))).toEqual([
      { hasOpenCard: false, attentionReason: null },
      { hasOpenCard: true, attentionReason: '1 question · 1 approval' },
    ])
  })

  it('keeps verdict-only waits quiet while showing unread finished work', () => {
    const result = render('m1', [{
      id: 'release', title: 'Release notes', kind: 'once', status: 'active', waitingTaskCount: 1,
      attention: { unread: true, tasks: [{ projectId: 'stamps', runId: 'review-verdict' }], pullRequests: [], decisions: [] },
    }])
    expect(result.goals[0]).toMatchObject({ attentionReason: null, unread: true })
  })

  it('maps the data layer goal list to the shell rows', () => {
    const result = render('m1', [
      { id: 'g1', title: 'Ship it', kind: 'once', status: 'active', waitingTaskCount: 0 },
      { id: 'g2', title: 'Keep deps fresh', kind: 'ongoing', status: 'done', waitingTaskCount: 2 },
    ])
    expect(result).toEqual({
      available: true,
      goals: [
        { id: 'g1', title: 'Ship it', kind: 'one-off', done: false, hasOpenCard: false, attentionReason: null, unread: false },
        { id: 'g2', title: 'Keep deps fresh', kind: 'recurring', done: true, hasOpenCard: false, attentionReason: null, unread: false },
      ],
    })
  })

  it('is unavailable, not empty, until the list answers, and with no workspace', () => {
    expect(render('m1')).toEqual({ available: false, goals: [] })
    expect(render(null)).toEqual({ available: false, goals: [] })
  })

  it('marks goals with running work as working', () => {
    const result = render('m1', [
      { id: 'g1', title: 'Ship it', kind: 'once', status: 'active', activeTaskCount: 1, waitingTaskCount: 0 },
      { id: 'g2', title: 'Plan it', kind: 'once', status: 'active', activeTaskCount: 0, waitingTaskCount: 0 },
      { id: 'g3', title: 'Wait on it', kind: 'once', status: 'active', activeTaskCount: 0, waitingTaskCount: 1 },
    ], ['g2'])
    expect(result.goals.map((goal) => goal.working ?? false)).toEqual([true, true, false])
  })
})

describe('goalIsWorking', () => {
  const goal = { id: 'g1', status: 'active' as const, activeTaskCount: 0 }
  it('is true for a running or queued task, or a manager turn for the goal', () => {
    expect(goalIsWorking({ ...goal, activeTaskCount: 2 }, undefined)).toBe(true)
    expect(goalIsWorking(goal, ['g1'])).toBe(true)
  })
  it('is false when idle, when only another goal has a turn, and for a done goal', () => {
    expect(goalIsWorking(goal, undefined)).toBe(false)
    expect(goalIsWorking(goal, ['g2'])).toBe(false)
    expect(goalIsWorking({ ...goal, status: 'done', activeTaskCount: 1 }, ['g1'])).toBe(false)
  })
})
