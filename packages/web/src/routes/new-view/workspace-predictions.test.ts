import type { ManagerMessage } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { sayKind } from './say-route'
import {
  MAX_PREDICTIONS,
  predictWorkspaceActions,
  requestKey,
  userRequests,
  type PredictionGoal,
  type PredictionInput,
  type PredictionTask,
} from './workspace-predictions-model'

const NOW = Date.parse('2026-12-06T12:00:00.000Z')
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

const goal = (over: Partial<PredictionGoal> & { id: string }): PredictionGoal => ({
  title: over.id, status: 'active', updatedAt: ago(1), activeTaskCount: 0, ...over,
})
const items = (open: number, done = 0) => ({
  mine: [
    ...Array.from({ length: open }, (_, i) => ({ id: `o${i}`, title: `Open ${i}`, done: false })),
    ...Array.from({ length: done }, (_, i) => ({ id: `d${i}`, title: `Done ${i}`, done: true })),
  ],
})
const task = (over: Partial<PredictionTask> & { runId: string }): PredictionTask => ({
  projectId: 'p1', title: over.runId, taskState: 'done', lastActivityAt: ago(2), ...over,
})
const input = (over: Partial<PredictionInput>): PredictionInput => ({ workspaceId: 'ws', goals: [], tasks: {}, ...over })
const predict = (over: Partial<PredictionInput>) => predictWorkspaceActions(input(over), NOW)
const ids = (over: Partial<PredictionInput>) => predict(over).map((row) => row.id)

describe('predictWorkspaceActions', () => {
  it('returns nothing for an empty workspace', () => {
    expect(predict({})).toEqual([])
    expect(predict({ changes: [], userMessages: [] })).toEqual([])
  })

  it('offers to fix failing CI as a prefilled request the Say routing files as a task', () => {
    const [row] = predict({ tasks: { g1: [task({ runId: 'r1', prNumber: 2616, prStatus: 'checks-failing' })] } })
    expect(row).toEqual({
      id: 'fix-ci:p1/2616', icon: 'fix', label: 'Fix', title: 'failing CI on PR 2616',
      detail: 'Prefills the request; you press Send', action: { kind: 'prefill', text: 'Fix the failing CI on PR 2616' },
    })
    expect(sayKind('Fix the failing CI on PR 2616')).toBe('task')
  })

  it('offers requested changes after failing checks', () => {
    const rows = predict({ tasks: { g1: [
      task({ runId: 'r1', prNumber: 10, prStatus: 'changes-requested', lastActivityAt: ago(1) }),
      task({ runId: 'r2', prNumber: 11, prStatus: 'checks-failing', lastActivityAt: ago(5) }),
    ] } })
    expect(rows.map((row) => row.id)).toEqual(['fix-ci:p1/11', 'fix-review:p1/10'])
    expect(sayKind((rows[1]!.action as { text: string }).text)).toBe('task')
  })

  it('skips a PR a task is already working on, a landed one, and a stale one', () => {
    expect(ids({ tasks: {
      g1: [task({ runId: 'r1', prNumber: 1, prStatus: 'checks-failing' })],
      g2: [task({ runId: 'r2', prNumber: 1, taskState: 'in_progress' })],
      g3: [task({ runId: 'r3', prNumber: 2, prStatus: 'checks-failing', landed: true })],
      g4: [task({ runId: 'r4', prNumber: 3, prStatus: 'checks-failing', lastActivityAt: ago(24 * 20) })],
    } })).toEqual([])
  })

  it('keeps one row per PR even when several goals list it', () => {
    expect(ids({ tasks: {
      g1: [task({ runId: 'r1', prNumber: 7, prStatus: 'checks-failing' })],
      g2: [task({ runId: 'r2', prNumber: 7, prStatus: 'checks-failing', lastActivityAt: ago(1) })],
      g3: [task({ runId: 'r3', prNumber: 7, prStatus: 'changes-requested' })],
    } })).toEqual(['fix-ci:p1/7'])
  })

  it('tells the same PR number in two projects apart', () => {
    expect(ids({ tasks: { g1: [
      task({ runId: 'r1', prNumber: 7, prStatus: 'checks-failing' }),
      task({ runId: 'r2', projectId: 'p2', prNumber: 7, prStatus: 'checks-failing' }),
    ] } })).toHaveLength(2)
  })

  it('continues an active goal with open checklist items by opening it', () => {
    const [row] = predict({ goals: [goal({ id: 'g1', title: 'Say something', checklist: items(2, 1) })] })
    expect(row).toEqual({
      id: 'continue:g1', icon: 'continue', label: 'Continue', title: 'the Say something work',
      detail: 'Opens the goal; 2 items left', action: { kind: 'open', to: '/ws/ws/goals/g1' },
    })
  })

  it('does not count done or dismissed items, and needs recent activity to continue', () => {
    const dismissed = { ...items(1), dismissed: { o0: true } }
    expect(ids({ goals: [goal({ id: 'g1', checklist: dismissed, updatedAt: ago(24 * 5) })] })).toEqual([])
    // A task's activity counts as the goal's.
    expect(ids({
      goals: [goal({ id: 'g1', checklist: items(1), updatedAt: ago(24 * 30) })],
      tasks: { g1: [task({ runId: 'r1', lastActivityAt: ago(24 * 2) })] },
    })).toEqual(['continue:g1'])
    expect(ids({ goals: [goal({ id: 'g1', checklist: items(1), updatedAt: ago(24 * 8) })] })).toEqual([])
  })

  it('opens a recently active goal with nothing left, and skips paused, done and Quick tasks goals', () => {
    expect(predict({ goals: [goal({ id: 'g1', title: 'Mobile app' })] })[0]).toMatchObject({
      id: 'open:g1', icon: 'open', label: 'Open', title: 'the Mobile app goal', detail: 'Opens the goal',
    })
    expect(ids({ goals: [
      goal({ id: 'g1', status: 'paused', checklist: items(1) }),
      goal({ id: 'g2', status: 'done' }),
      goal({ id: 'quick-tasks', title: 'Quick tasks', checklist: items(3) }),
      goal({ id: 'g3', updatedAt: ago(24 * 4) }),
    ] })).toEqual([])
  })

  it('offers a request the user sends often, with the newest wording', () => {
    const rows = predict({ userMessages: [
      { text: 'keep dependencies up to date in cezar', at: ago(48) },
      { text: 'Keep dependencies up to date in cezar.', at: ago(3) },
      { text: 'Tidy the changelog for the docs', at: ago(1) },
    ] })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      icon: 'start', label: 'Again', title: 'Keep dependencies up to date in cezar',
      action: { kind: 'prefill', text: 'Keep dependencies up to date in cezar' },
    })
  })

  it('ranks habits by how often they were sent', () => {
    const rows = predict({ userMessages: [
      { text: 'Run the docs check again', at: ago(1) },
      { text: 'Run the docs check again', at: ago(2) },
      { text: 'Bump all the dependencies please', at: ago(10) },
      { text: 'Bump all the dependencies please', at: ago(20) },
      { text: 'Bump all the dependencies please', at: ago(30) },
    ] })
    expect(rows.map((row) => row.title)).toEqual(['Bump all the dependencies please', 'Run the docs check again'])
  })

  it('ignores short replies, old messages and requests about one PR', () => {
    expect(ids({ userMessages: [
      { text: 'yes', at: ago(1) }, { text: 'yes', at: ago(2) },
      { text: 'Review PR 2690 please', at: ago(1) }, { text: 'Review PR 2691 please', at: ago(2) },
      { text: 'Clean up old branches now', at: ago(24 * 40) }, { text: 'Clean up old branches now', at: ago(24 * 41) },
    ] })).toEqual([])
  })

  it('suggests a follow-up only when something just landed and the user asked for it before', () => {
    const asked = [{ text: 'Start a release snapshot', at: ago(24 * 10) }]
    const landed = { g1: [task({ runId: 'r1', landed: true as const, landedAt: ago(3) })] }
    expect(predict({ tasks: landed, userMessages: asked })[0]).toMatchObject({
      icon: 'release', label: 'Next', title: 'Start a release snapshot', action: { kind: 'prefill', text: 'Start a release snapshot' },
    })
    expect(ids({ userMessages: asked })).toEqual([])
    expect(ids({ tasks: landed })).toEqual([])
    expect(ids({ tasks: { g1: [task({ runId: 'r1', landed: true, landedAt: ago(24 * 3) })] }, userMessages: asked })).toEqual([])
  })

  it('reads a landing from the brief too, and shows a frequent follow-up once', () => {
    const rows = predict({
      changes: [{ kind: 'task', projectId: 'p1', runId: 'r9', title: 'Ship it', at: ago(1), taskState: 'landed' }, { kind: 'routine' }],
      userMessages: [{ text: 'Publish the docs site please', at: ago(5) }, { text: 'publish the docs site please', at: ago(9) }],
    })
    expect(rows.map((row) => row.label)).toEqual(['Next'])
  })

  it('ranks problems, then goals to continue, then follow-ups, habits and recent goals, capped at three', () => {
    const full = input({
      goals: [goal({ id: 'recent' }), goal({ id: 'active', checklist: items(1) })],
      tasks: { active: [
        task({ runId: 'r1', prNumber: 5, prStatus: 'checks-failing' }),
        task({ runId: 'r2', landed: true, landedAt: ago(1) }),
      ] },
      userMessages: [
        { text: 'Start a release snapshot', at: ago(30) },
        { text: 'Run the docs check again', at: ago(1) }, { text: 'Run the docs check again', at: ago(2) },
      ],
    })
    const rows = predictWorkspaceActions(full, NOW)
    expect(rows).toHaveLength(MAX_PREDICTIONS)
    expect(rows.map((row) => row.id)).toEqual(['fix-ci:p1/5', 'continue:active', expect.stringMatching(/^follow-up:/)])
    // Without the top three, the rest come through in order.
    const rest = predictWorkspaceActions({ ...full, tasks: {}, goals: [goal({ id: 'recent' })] }, NOW)
    expect(rest.map((row) => row.label)).toEqual(['Again', 'Open'])
  })

  it('keeps ids stable across refetches and input order', () => {
    const tasks = { g1: [task({ runId: 'r1', prNumber: 5, prStatus: 'checks-failing' })] }
    const goals = [goal({ id: 'a', checklist: items(1) }), goal({ id: 'b', checklist: items(1) })]
    const first = predict({ tasks, goals })
    const again = predict({ tasks: structuredClone(tasks), goals: [...goals].reverse() })
    expect(again).toEqual(first)
  })

  it('never turns waiting work into a row', () => {
    expect(ids({
      tasks: { g1: [
        task({ runId: 'r1', taskState: 'waiting_on_you', prNumber: 9, prStatus: 'review-required' }),
        task({ runId: 'r2', taskState: 'waiting_on_you', prNumber: 10, prStatus: 'ready' }),
        task({ runId: 'r3', taskState: 'failed' }),
      ] },
      changes: [{ kind: 'task', projectId: 'p1', runId: 'r1', title: 'Waiting', at: ago(1), taskState: 'waiting_on_you' }],
    })).toEqual([])
  })
})

describe('userRequests', () => {
  it('keeps what the user typed and drops card answers', () => {
    const base = { seq: 1, at: ago(1) }
    const messages = [
      { ...base, id: 'a', kind: 'user', text: 'Plain request' },
      { ...base, id: 'b', kind: 'user', text: 'Approve', reviewReceiptAnswer: true },
      { ...base, id: 'c', kind: 'assistant', text: 'Reply', turn: 'chat', streaming: false },
    ] as unknown as ManagerMessage[]
    expect(userRequests(messages)).toEqual([{ text: 'Plain request', at: ago(1) }])
    expect(userRequests(undefined)).toEqual([])
  })
})

describe('requestKey', () => {
  it('folds case, punctuation, spacing and numbers', () => {
    expect(requestKey('Cut  a Release!')).toBe(requestKey('cut a release'))
    expect(requestKey('Review PR 12')).toBe('review pr #')
  })
})
