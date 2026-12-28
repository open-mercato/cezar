import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerMessage } from '@open-mercato/cezar-api-client'

import { createQueryClient } from '@/api/query-client'
import { actionMessage, assistantMessage, managerFixture } from '@/routes/manager/manager-fixtures'

import type { GoalTask } from './goal-data'
import { decisionSuccessor, selectGoalDecisions, selectGoalMerges, useGoalDecisions } from './goal-reply'

const task = (overrides: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'alpha', runId: 'run1', linkedAt: 't', title: 'Fix it', status: 'running', taskState: 'in_progress', workflow: 'quick-task',
  lastActivityAt: '2026-11-30T10:00:00.000Z', createdAt: '2026-11-30T09:00:00.000Z', ...overrides,
})

const ask = (seq: number, about: NonNullable<Extract<ManagerMessage, { kind: 'assistant' }>['ask']>['about'], extra: Partial<Extract<ManagerMessage, { kind: 'assistant' }>> = {}) =>
  assistantMessage(seq, { at: `2026-11-30T10:0${seq}:00.000Z`, ...extra, ask: { ...(extra.ask ?? {}), ...(about ? { about } : {}), questions: [{ header: `Pick ${seq}`, question: `Question ${seq}?`, options: [{ label: 'a' }, { label: 'b' }] }] } })

const merge = (seq: number, number: number, at = `2026-11-30T10:0${seq}:00.000Z`) =>
  actionMessage(seq, { at, action: { type: 'merge-pr', projectId: 'alpha', number, title: `PR ${number}`, method: 'squash' } })

const tasks = [task({ prNumber: 12 }), task({ runId: 'run2' })]

describe('useGoalDecisions review receipt transitions', () => {
  const pending = ask(1, [{ pr: 12 }], { ask: { questions: [], preview: { kind: 'review', body: 'Synthetic summary' } } })
  const posted = ask(1, [{ pr: 12 }], { askAnswer: 'Post selected', reviewPublishReceipt: {
    status: 'posted', action: 'approve', prNumber: 12, commentCount: 0, attemptId: '00000000-0000-4000-8000-000000000012',
    startedAt: '2026-11-30T10:01:00Z', reviewUrl: 'https://github.com/example/widgets/pull/12#pullrequestreview-1',
  } })
  const discarded = ask(1, [{ pr: 12 }], { askAnswer: "Don't post", reviewPublishReceipt: { status: 'discarded', prNumber: 12 } })
  const next = ask(2, undefined)
  const manager = managerFixture({ pendingActions: 0 })

  beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {}))))
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  function mountDecision(first: ManagerMessage) {
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client, children })
    return renderHook(({ message }: { message: ManagerMessage }) =>
      useGoalDecisions(manager, tasks, [message, next], 'card', 'g1'), { wrapper, initialProps: { message: first } })
  }

  it.each([['posted', posted], ['discarded', discarded]] as const)('holds an open review that becomes %s until advanced', (_status, receipt) => {
    if (receipt.kind !== 'assistant') throw new Error('Expected an assistant review receipt')
    const { result, rerender } = mountDecision(pending)
    const ids = () => result.current.decisions.map((message) => message.id)
    expect(ids()).toEqual([pending.id, next.id])
    rerender({ message: receipt })
    expect(ids()).toEqual([pending.id, next.id])
    rerender({ message: { ...receipt, reviewPublishAdvanced: true } })
    expect(ids()).toEqual([next.id])
  })

  it('leaves a review already posted on first load in the transcript', () => {
    const { result } = mountDecision(posted)
    expect(result.current.decisions.map((message) => message.id)).toEqual([next.id])
  })
})

describe('selectGoalDecisions', () => {
  it('a blind publishing card is superseded by a later card with the drafts from the same task (#2616)', () => {
    const post = (seq: number, preview?: object) => assistantMessage(seq, {
      at: `2026-11-30T10:0${seq}:00.000Z`,
      ask: { about: [{ task: 'alpha/run2' }, { pr: 12 }], ...(preview ? { preview } : {}), questions: [{ header: `Post ${seq}`, question: 'Post the review drafts?', options: [{ label: 'Post' }, { label: "Don't post" }] }] },
    })
    expect(selectGoalDecisions(tasks, [], [post(1)], 'card').map((m) => m.id)).toEqual(['m1'])
    expect(selectGoalDecisions(tasks, [], [post(1), post(2, { items: [{ body: 'x' }] })], 'card').map((m) => m.id)).toEqual(['m2'])
  })

  describe('Show drafts keeps the same card current (#2616)', () => {
    const post = (seq: number, extra: Partial<Extract<ManagerMessage, { kind: 'assistant' }>> = {}, preview?: object) => assistantMessage(seq, {
      at: `2026-11-30T10:0${seq}:00.000Z`,
      ...extra,
      ask: { about: [{ task: 'alpha/run2', ask: 'q1' }, { pr: 12 }], ...(preview ? { preview } : {}), questions: [{ header: `Post ${seq}`, question: 'Post the review drafts?', options: [{ label: 'Post' }, { label: "Don't post" }] }] },
    })
    const later = ask(5, [{ pr: 12 }])
    beforeEach(() => localStorage.clear())

    it('a blind card closed by its own drafts round trip stays first in the stack', () => {
      localStorage.setItem('cez:drafts-asked:m1', '2026-11-30T11:00:00.000Z')
      // The task re-asked with the drafts: the relayed ask was replaced, and the inbox closed this copy.
      const closed = post(1, { askClosed: { reason: 'replaced', at: '2026-11-30T11:01:00.000Z' } as never })
      expect(selectGoalDecisions(tasks, [], [closed, later], 'card').map((m) => m.id)).toEqual(['m1', 'm5'])
      // Nothing asked for: a replaced card leaves as before.
      localStorage.clear()
      expect(selectGoalDecisions(tasks, [], [closed, later], 'card').map((m) => m.id)).toEqual(['m5'])
    })

    it('a dismissed or answered card is never held', () => {
      localStorage.setItem('cez:drafts-asked:m1', '2026-11-30T11:00:00.000Z')
      const skipped = post(1, { askClosed: { reason: 'dismissed', at: '2026-11-30T11:01:00.000Z' } as never })
      expect(selectGoalDecisions(tasks, [], [skipped, later], 'card').map((m) => m.id)).toEqual(['m5'])
    })

    it('the manager’s re-ask with the drafts takes the blind card’s slot, not the end of the stack', () => {
      localStorage.setItem('cez:drafts-asked:m1', '2026-11-30T11:00:00.000Z')
      const reasked = post(7, {}, { items: [{ body: 'x' }] })
      expect(selectGoalDecisions(tasks, [], [post(1), later, reasked], 'card').map((m) => m.id)).toEqual(['m7', 'm5'])
    })
  })

  it('takes the workspace merges and asks that name one of the goal’s pull requests or tasks', () => {
    const workspace = [merge(1, 12), merge(2, 99), ask(3, [{ pr: 12 }]), ask(4, [{ task: 'alpha/run2' }]), ask(5, [{ pr: 99 }]), ask(6, undefined)]
    expect(selectGoalDecisions(tasks, [], workspace, 'card').map((m) => m.id)).toEqual(['a1', 'm3', 'm4'])
  })

  it('matches review cards and projected receipts by task or qualified PR across goals', () => {
    const here = 'https://github.com/fixture-owner/goal-alpha/pull/42'
    const other = 'https://github.com/fixture-owner/goal-beta/pull/42'
    const owned = [task({ prNumber: 42, prUrl: here })]
    const foreign = ask(1, [{ pr: 42 }], { ask: { questions: [], preview: { kind: 'review', prUrl: other, report: 'beta/run1' } } })
    const exact = ask(2, [{ pr: 42 }], { ask: { questions: [], preview: { kind: 'review', prUrl: here, report: 'alpha/run1' } } })
    const bare = ask(3, [{ pr: 42 }], { ask: { questions: [], preview: { kind: 'review', body: 'Review summary' } } })
    const qualified = { ...bare, id: 'm4', text: 'Review [[pr:alpha/42]]' }
    const projected = { ...foreign, reviewPublishReceipt: { status: 'discarded' as const, workspace: true as const, prNumber: 42, prUrl: other, report: 'beta/run1' } }
    expect(selectGoalDecisions(owned, [projected], [foreign, exact, bare, qualified], 'card').map((message) => message.id))
      .toEqual(['m2', 'm4'])
    expect(selectGoalDecisions([task({ projectId: 'beta', prNumber: 42, prUrl: other })], [projected], [foreign, exact, bare, qualified], 'card').map((message) => message.id))
      .toEqual(['m1'])
  })

  it('shows a goal cleanup card in the goal it was raised in and in its target, nowhere else', () => {
    const cleanup = actionMessage(3, { action: { type: 'cleanup-goals', mode: 'merge-and-delete', goalId: 'g-asked', goalIds: ['g-dup'], targetGoalId: 'g-keep' } })
    expect(selectGoalDecisions([], [], [cleanup], 'card', 'g-asked').map((m) => m.id)).toEqual(['a3'])
    expect(selectGoalDecisions([], [], [cleanup], 'card', 'g-keep').map((m) => m.id)).toEqual(['a3'])
    expect(selectGoalDecisions([], [], [cleanup], 'card', 'g-dup')).toEqual([])
  })

  it('keeps the goal’s own open decisions and orders everything oldest first', () => {
    const own = [ask(7, undefined), merge(2, 55)]
    const workspace = [merge(1, 12, '2026-11-30T10:05:00.000Z')]
    expect(selectGoalDecisions(tasks, own, workspace, 'card').map((m) => m.id)).toEqual(['a2', 'a1', 'm7'])
  })

  it('keeps the approved review current until the user chooses Next', () => {
    const posting = {
      status: 'posting' as const, action: 'request-changes' as const, attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e',
      startedAt: '2026-11-30T10:01:00Z', prNumber: 12, commentCount: 4, includesBody: true,
    }
    const question = ask(1, [{ pr: 12 }], { askAnswer: 'Post selected', reviewPublishReceipt: posting })
    if (question.kind !== 'assistant') throw new Error('Expected an assistant question')
    const later = ask(2, undefined)
    expect(selectGoalDecisions(tasks, [question, later], [], 'card').map((m) => m.id)).toEqual(['m1', 'm2'])
    const posted = { ...question, reviewPublishReceipt: { ...posting, status: 'posted' as const, reviewUrl: 'https://github.com/acme/widget/pull/12#pullrequestreview-1' } }
    const watched = new Set(['m1'])
    expect(selectGoalDecisions(tasks, [posted, later], [], 'card', undefined, watched).map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(selectGoalDecisions(tasks, [{ ...posted, reviewPublishAdvanced: true }, later], [], 'card', undefined, watched).map((m) => m.id)).toEqual(['m2'])
  })

  it('never re-queues a review card answered before the page opened, but keeps a failed one (item-57061c)', () => {
    const base = {
      action: 'approve' as const, attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e', startedAt: '2026-11-30T10:01:00Z',
      prNumber: 12, commentCount: 1, includesBody: false,
    }
    const card = (n: number, receipt: object) => ask(n, [{ pr: 12 }], { askAnswer: 'Post selected', reviewPublishReceipt: receipt as never })
    const posted = card(1, { ...base, status: 'posted', reviewUrl: 'https://github.com/acme/widget/pull/12#pullrequestreview-1' })
    const discarded = card(2, { status: 'discarded', prNumber: 12 })
    const failed = card(3, { ...base, status: 'failed', error: 'GitHub has not confirmed review 1.', failure: 'ambiguous', retryable: false })
    const open = ask(4, undefined)
    expect(selectGoalDecisions(tasks, [posted, discarded, failed, open], [], 'card').map((m) => m.id)).toEqual(['m3', 'm4'])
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

  it('surfaces merge cards matched via action.goalId or one of its tasks’ PRs, and excludes ones homed to another goal', () => {
    const homed = actionMessage(1, { at: '2026-11-30T10:01:00.000Z', action: { type: 'merge-pr', projectId: 'alpha', number: 88, goalId: 'goal-a' } })
    const otherGoal = actionMessage(2, { at: '2026-11-30T10:02:00.000Z', action: { type: 'merge-pr', projectId: 'alpha', number: 12, goalId: 'goal-b' } })
    // A PR only a former checklist item named (never a task's) no longer reaches the goal.
    const unlinked = actionMessage(3, { at: '2026-11-30T10:03:00.000Z', action: { type: 'merge-pr', projectId: 'alpha', number: 55 } })
    expect(selectGoalDecisions(tasks, [], [homed, otherGoal, unlinked], 'card', 'goal-a').map((m) => m.id)).toEqual(['a1'])
    expect(selectGoalMerges(tasks, [homed, otherGoal, unlinked], 'goal-a').map((m) => m.id)).toEqual(['a1'])
  })
})

describe('a revised card keeps its place (item-cefad9)', () => {
  const card = (seq: number, header: string, extra: Partial<Extract<ManagerMessage, { kind: 'assistant' }>> = {}) => assistantMessage(seq, {
    at: `2026-11-30T10:0${seq}:00.000Z`,
    ...extra,
    ask: { id: `card-${header}`, about: [{ pr: 12 }], questions: [{ header, question: `${header}?`, options: [{ label: 'a' }, { label: 'b' }] }] },
  })

  it('the re-asked copy takes the slot of the card it replaced, and is that card\'s successor', () => {
    const first = card(1, 'One')
    const second = card(2, 'Two')
    const revised = card(5, 'One')
    const messages = [first, second, revised]
    const decisions = selectGoalDecisions(tasks, [], messages, 'card')
    expect(decisions.map((m) => m.id)).toEqual(['m5', 'm2'])
    expect(decisionSuccessor([], messages, decisions, 'm1')).toBe('m5')
    expect(decisionSuccessor([], messages, decisions, 'm2')).toBeUndefined()
  })

  it('an answered card is not a slot to keep: a later card with its id is a new question', () => {
    const answered = card(1, 'One', { askAnswer: 'a' } as never)
    const second = card(2, 'Two')
    const again = card(5, 'One')
    expect(selectGoalDecisions(tasks, [], [answered, second, again], 'card').map((m) => m.id)).toEqual(['m2', 'm5'])
  })
})
