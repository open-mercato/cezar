import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { sayKind } from './say-route'
import { useWorkspacePredictions } from './workspace-predictions'
import {
  MAX_PREDICTIONS,
  echoKey,
  lastUserRequest,
  predictWorkspaceActions,
  type PredictionGoal,
  type PredictionInput,
  type PredictionTask,
} from './workspace-predictions-model'

const NOW = Date.parse('2026-12-06T12:00:00.000Z')
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()

const goal = (over: Partial<PredictionGoal> & { id: string }): PredictionGoal => ({
  title: over.id, status: 'active', updatedAt: ago(1), activeTaskCount: 0, ...over,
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
    expect(predict({ exclude: [undefined, ''] })).toEqual([])
  })

  it('offers to fix failing CI as a prefilled request the Say routing files as a task', () => {
    const [row] = predict({ tasks: { g1: [task({ runId: 'r1', prNumber: 2616, prStatus: 'checks-failing' })] } })
    expect(row).toEqual({
      id: 'fix-ci:p1/2616', icon: 'fix', label: 'Fix', title: 'failing CI on PR 2616',
      detail: 'Prefills the request; you press Send', action: { kind: 'prefill', text: 'Fix the failing CI on PR 2616' },
    })
    expect(sayKind('Fix the failing CI on PR 2616')).toBe('task')
  })

  it('offers requested changes, ranked after failing checks', () => {
    const rows = predict({ tasks: { g1: [
      task({ runId: 'r1', prNumber: 10, prStatus: 'changes-requested', lastActivityAt: ago(1) }),
      task({ runId: 'r2', prNumber: 11, prStatus: 'checks-failing', lastActivityAt: ago(5) }),
    ] } })
    expect(rows.map((row) => row.id)).toEqual(['fix-ci:p1/11', 'fix-review:p1/10'])
    expect(rows[1]!.action).toEqual({ kind: 'prefill', text: 'Fix the requested changes on PR 10' })
    expect(sayKind('Fix the requested changes on PR 10')).toBe('task')
  })

  it('skips a PR a task is already working on, a landed one, and a stale one', () => {
    expect(ids({ tasks: {
      g1: [task({ runId: 'r1', prNumber: 1, prStatus: 'checks-failing' })],
      g2: [task({ runId: 'r2', prNumber: 1, taskState: 'in_progress' })],
      g3: [task({ runId: 'r3', prNumber: 2, prStatus: 'changes-requested' }), task({ runId: 'r3b', prNumber: 2, taskState: 'queued' })],
      g4: [task({ runId: 'r4', prNumber: 3, prStatus: 'checks-failing', landed: true })],
      g5: [task({ runId: 'r5', prNumber: 4, prStatus: 'checks-failing', lastActivityAt: ago(24 * 20) })],
    } })).toEqual([])
  })

  it('keeps one row per PR and tells the same number in two projects apart', () => {
    expect(ids({ tasks: {
      g1: [task({ runId: 'r1', prNumber: 7, prStatus: 'checks-failing' })],
      g2: [task({ runId: 'r2', prNumber: 7, prStatus: 'changes-requested' })],
      g3: [task({ runId: 'r3', projectId: 'p2', prNumber: 7, prStatus: 'checks-failing', lastActivityAt: ago(3) })],
    } })).toEqual(['fix-ci:p1/7', 'fix-ci:p2/7'])
  })

  it('never offers Continue, Open, Next or Again rows, even with active goals, a fresh landing and repeated requests', () => {
    const rows = predict({
      goals: [goal({ id: 'g1' }), goal({ id: 'g2', updatedAt: ago(0.5) })],
      tasks: {
        g1: [task({ runId: 'r1', taskState: 'waiting_on_you' })],
        g2: [task({ runId: 'r2', landed: true, landedAt: ago(1), taskState: 'done' })],
      },
    })
    expect(rows).toEqual([])
  })

  it('never echoes the draft or the last sent request', () => {
    const tasks = { g1: [
      task({ runId: 'r1', prNumber: 5, prStatus: 'checks-failing' }),
      task({ runId: 'r2', prNumber: 6, prStatus: 'changes-requested' }),
    ] }
    expect(ids({ tasks })).toEqual(['fix-ci:p1/5', 'fix-review:p1/6'])
    expect(ids({ tasks, exclude: ['fix the failing CI on PR 5!'] })).toEqual(['fix-review:p1/6'])
    expect(ids({ tasks, exclude: ['Please fix the requested changes on PR 6 today'] })).toEqual(['fix-ci:p1/5'])
    expect(ids({ tasks, exclude: ['failing CI on PR 5'] })).toEqual(['fix-review:p1/6'])
    // A few typed letters hide nothing; the PR number tells the rows apart.
    expect(ids({ tasks, exclude: ['fix', 'Fix the failing CI on PR 50'] })).toEqual(['fix-ci:p1/5', 'fix-review:p1/6'])
  })

  it('ranks CI, then requested changes, capped at three', () => {
    const rows = ids({ tasks: { g2: [
      task({ runId: 'r1', prNumber: 1, prStatus: 'changes-requested' }),
      task({ runId: 'r2', prNumber: 2, prStatus: 'checks-failing' }),
      task({ runId: 'r3', prNumber: 3, prStatus: 'changes-requested', lastActivityAt: ago(4) }),
      task({ runId: 'r4', prNumber: 4, prStatus: 'checks-failing', lastActivityAt: ago(5) }),
    ] } })
    expect(rows).toHaveLength(MAX_PREDICTIONS)
    expect(rows).toEqual(['fix-ci:p1/2', 'fix-ci:p1/4', 'fix-review:p1/1'])
  })

  it('keeps ids stable across input order', () => {
    const a = [task({ runId: 'r1', prNumber: 1, prStatus: 'checks-failing' }), task({ runId: 'r2', prNumber: 2, prStatus: 'checks-failing' })]
    expect(ids({ tasks: { g1: a } })).toEqual(ids({ tasks: { g1: [...a].reverse() } }))
  })
})

describe('lastUserRequest', () => {
  it('returns the newest typed request and skips card answers', () => {
    const message = (over: Partial<ManagerMessage>) => ({ kind: 'user', text: '', at: ago(1), ...over }) as ManagerMessage
    expect(lastUserRequest(undefined)).toBeUndefined()
    expect(lastUserRequest([
      message({ text: 'older', at: ago(3) }),
      message({ text: 'newest', at: ago(2) }),
      message({ text: 'answer', at: ago(1), reviewReceiptAnswer: true } as Partial<ManagerMessage>),
      message({ kind: 'assistant', text: 'reply', at: ago(0.5) } as Partial<ManagerMessage>),
    ])).toBe('newest')
  })
})

describe('echoKey', () => {
  it('folds case, punctuation and spacing but keeps numbers', () => {
    expect(echoKey('  Fix the failing CI on PR 7!! ')).toBe('fix the failing ci on pr 7')
  })
})

describe('useWorkspacePredictions', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns no rows and issues no requests without a workspace', () => {
    const fetchMock = vi.fn(() => new Promise<never>(() => {}))
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
    const { result } = renderHook(() => useWorkspacePredictions(undefined as ManagerSummary | undefined, { exclude: ['draft'] }), { wrapper })
    expect(result.current).toEqual({ predictions: [], loading: false })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(client.getQueryCache().getAll().every((query) => query.state.fetchStatus === 'idle')).toBe(true)
  })
})
