import type { BranchSessionEntry, GoalBranchSessionsResponse } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { goalQueryKeys } from '@/api/goals'
import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'

import { defineScenarios, type DesignApiRequest } from '../../../../design/types'
import type { TaskActivityStore } from '../goal/goal-working-line'
import { BranchSessionsView } from './branch-sessions'

// Synthetic sessions only: a made-up branch in a made-up workspace.
const WORKSPACE = 'acme'
const GOAL = 'goal-1'
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const session = (runId: string, extra: Partial<BranchSessionEntry>): BranchSessionEntry => ({
  projectId: DESIGN_PROJECT, runId, role: 'main', title: 'Speed up the widget parser', state: 'done', runner: 'claude', model: 'sonnet',
  activeMs: 0, runs: 1, lastActivityAt: ago(5), ...extra,
})

const ledger = (): GoalBranchSessionsResponse => {
  const sessions: BranchSessionEntry[] = [
    session('s-main', { state: 'running', activeMs: 18 * 60_000, runningSince: ago(3), runs: 3, startedAt: ago(95), inputTokens: 412_000, outputTokens: 38_400, cacheReadTokens: 2_100_000, cacheCreationTokens: 140_000, costUsd: 4.18, currentActivity: 'Run npm test -- packages/widget/src/parser' }),
    session('s-review', { role: 'review', title: 'Review the parser change', state: 'done', activeMs: 6 * 60_000 + 40_000, startedAt: ago(60), lastFinishedAt: ago(52), inputTokens: 96_000, outputTokens: 7_200, costUsd: 0.92, note: 'Two findings, both fixed in the next run.' }),
    session('s-child', { role: 'child', parentRunId: 's-main', title: 'Add tokenizer benchmarks', state: 'waiting', runner: 'codex', model: 'gpt-5', activeMs: 4 * 60_000, startedAt: ago(40), lastFinishedAt: ago(30), inputTokens: 51_000, outputTokens: 4_100, costUsd: 0.38 }),
    session('s-fix', { role: 'fix', title: 'Fix the failing lint step', state: 'failed', activeMs: 90_000, startedAt: ago(25), lastFinishedAt: ago(24), error: 'The account ran out of usage. It resets in 2 hours.' }),
  ]
  return {
    branch: 'cez/widget-parser', prNumber: 20101, prStatus: 'checks-pending', sessions,
    totals: { activeMs: 0, inputTokens: 559_000, outputTokens: 49_700, cacheReadTokens: 2_100_000, cacheCreationTokens: 140_000, costUsd: 5.48 },
  }
}
const EMPTY: GoalBranchSessionsResponse = { branch: 'cez/widget-parser', sessions: [], totals: { activeMs: 0 } }

const FIXTURES: Record<string, () => GoalBranchSessionsResponse> = { 'run-ledger': ledger, 'run-empty': () => EMPTY }

function api(request: DesignApiRequest): unknown {
  if (request.method === 'GET' && request.path.endsWith('/branch-sessions')) {
    const fixture = FIXTURES[request.query.get('runId') ?? '']
    return fixture ? fixture() : undefined
  }
  return referenceStatusApi(request)
}

const seed = (runId: string) => (queryClient: QueryClient) => {
  const fixture = FIXTURES[runId]
  if (fixture) queryClient.setQueryData(goalQueryKeys.branchSessions(WORKSPACE, GOAL, DESIGN_PROJECT, runId), fixture())
  seedReferenceStatuses(queryClient, DESIGN_PROJECT, [20101])
}

/** The goal's live stream, fixed: the running session's newest step. */
function useLiveStep(): TaskActivityStore {
  const [store] = useState<TaskActivityStore>(() => {
    const feeds = { [`${DESIGN_PROJECT}/s-main`]: { recent: [{ text: 'Edit packages/widget/src/parser/tokenizer.ts', at: Date.now() }], heardAt: Date.now() } }
    return { subscribe: () => () => {}, get: () => feeds }
  })
  return store
}

function Sessions({ runId, live = false }: { runId: string; live?: boolean }) {
  const feeds = useLiveStep()
  return (
    <div className="flex h-[560px] min-h-0 flex-col border border-border">
      <BranchSessionsView
        workspaceId={WORKSPACE}
        goalId={GOAL}
        projectId={DESIGN_PROJECT}
        runId={runId}
        fallbackBranch="cez/widget-parser"
        {...(live ? { activityFeeds: feeds } : {})}
        onAskSession={() => {}}
      />
    </div>
  )
}

export default defineScenarios({
  component: 'BranchSessionsView',
  tags: ['list', 'status', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'ledger', label: 'Main, review, child and fix sessions', group: 'Sessions', seed: seed('run-ledger'), render: () => <Sessions runId="run-ledger" /> },
    { id: 'live-step', label: 'Running session with a live step', group: 'Sessions', seed: seed('run-ledger'), render: () => <Sessions runId="run-ledger" live /> },
    { id: 'empty', label: 'No sessions yet', group: 'Empty & loading', seed: seed('run-empty'), render: () => <Sessions runId="run-empty" /> },
    { id: 'loading', label: 'Loading', group: 'Empty & loading', render: () => <Sessions runId="run-pending" /> },
  ],
})
