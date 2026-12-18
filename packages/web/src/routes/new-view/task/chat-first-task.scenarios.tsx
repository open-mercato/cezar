import { API_PREFIX, type ApiRun, type GoalBranchSessionsResponse, type GoalTaskEntry } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import { MoreHorizontalIcon } from 'lucide-react'
import { useState } from 'react'

import { goalQueryKeys } from '@/api/goals'
import { ProjectScopeContext } from '@/api/project-scope-context'
import { queryKeys } from '@/api/queries'
import { DESIGN_PROJECT, referenceStatusApi } from '@/components/reference-chip.scenarios'
import { Button } from '@/components/ui/button'
import type { ViewId } from '@/routes/task-workspace/layout-state'

import { defineScenarios, type DesignApiRequest } from '../../../../design/types'
import { BranchModeContext, type BranchMode } from './branch-mode'
import { ChatFirstTask } from './chat-first-task'

// Synthetic run, diff, commits and sessions only. The goal page's branch mode: the tools beside
// the goal chat (the chat itself is the goal's, so ChatFirstTask draws none).
const RUN_ID = 'run-design-branch'
const WORKSPACE = 'acme'
const GOAL = 'goal-1'
const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`

const run = {
  id: RUN_ID, title: 'Speed up the widget parser', task: 'Speed up the widget parser', workflow: 'quick-task', status: 'review',
  createdAt: at(0), lastActivityAt: at(30), tokensUsed: 0, archived: false, steps: [], branch: 'cez/widget-parser',
  worktreePath: '/tmp/design/widget-parser', diffStat: { files: 2, adds: 18, dels: 6 },
} as unknown as ApiRun

const summary: GoalTaskEntry = {
  projectId: DESIGN_PROJECT, runId: RUN_ID, linkedAt: at(0), title: 'Speed up the widget parser', status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at(30), createdAt: at(0), branch: 'cez/widget-parser', hasBranchChanges: true,
}

const PATCH = [
  'diff --git a/packages/widget/src/parser/tokenizer.ts b/packages/widget/src/parser/tokenizer.ts',
  '--- a/packages/widget/src/parser/tokenizer.ts',
  '+++ b/packages/widget/src/parser/tokenizer.ts',
  '@@ -10,6 +10,9 @@ export function tokenize(source: string): Token[] {',
  '   const tokens: Token[] = []',
  '-  for (const char of source.split(\'\')) {',
  '+  // One pass over the string: no intermediate array for large widget files.',
  '+  for (let index = 0; index < source.length; index++) {',
  '+    const char = source[index]!',
  '     if (isSpace(char)) continue',
  '     tokens.push(classify(char))',
  '   }',
].join('\n')
const CHANGES = {
  files: [
    { path: 'packages/widget/src/parser/tokenizer.ts', status: 'modified', adds: 3, dels: 1, binary: false, patch: PATCH },
    { path: 'packages/widget/src/parser/tokenizer.test.ts', status: 'modified', adds: 15, dels: 5, binary: false, patch: '' },
  ],
  stat: { files: 2, adds: 18, dels: 6 },
}
const COMMITS = { commits: [{ sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', subject: 'Speed up the tokenizer', author: 'Design Author', when: '2 hours ago' }] }
const GIT_STATUS = { uncommitted: 0, unpushed: 1, behind: 0, ahead: 1 }
const SESSIONS: GoalBranchSessionsResponse = {
  branch: 'cez/widget-parser',
  sessions: [{
    projectId: DESIGN_PROJECT, runId: RUN_ID, role: 'main', title: 'Speed up the widget parser', state: 'waiting', runner: 'claude', model: 'sonnet',
    activeMs: 12 * 60_000, runs: 2, startedAt: at(0), lastFinishedAt: at(30), lastActivityAt: at(30), inputTokens: 210_000, outputTokens: 18_000, costUsd: 1.94,
  }],
  totals: { activeMs: 12 * 60_000, inputTokens: 210_000, outputTokens: 18_000, costUsd: 1.94 },
}
const HEALTH = { capabilities: { terminal: false, localHandoff: true } }

function api(request: DesignApiRequest): unknown {
  const { method, path } = request
  if (method !== 'GET') return undefined
  if (path === '/health') return HEALTH
  if (path === `/runs/${RUN_ID}/changes`) return CHANGES
  if (path === `/runs/${RUN_ID}/commits`) return COMMITS
  if (path === `/runs/${RUN_ID}/git/status`) return GIT_STATUS
  if (path === `/runs/${RUN_ID}/artifacts`) return { artifacts: [] }
  if (path.endsWith('/branch-sessions')) return SESSIONS
  return referenceStatusApi(request)
}

const seed = (queryClient: QueryClient) => {
  queryClient.setQueryData(queryKeys.health, HEALTH)
  queryClient.setQueryData(queryKeys.runs.changes(RUN_ID), CHANGES)
  queryClient.setQueryData(queryKeys.runs.commits(RUN_ID), COMMITS)
  queryClient.setQueryData(queryKeys.runs.gitStatus(RUN_ID), GIT_STATUS)
  queryClient.setQueryData(goalQueryKeys.branchSessions(WORKSPACE, GOAL, DESIGN_PROJECT, RUN_ID), SESSIONS)
}

const menu = (
  <Button type="button" variant="ghost" size="icon-sm" aria-label="Branch menu">
    <MoreHorizontalIcon aria-hidden="true" />
  </Button>
)

function Branch({ view, pane }: { view?: ViewId; pane?: 'sessions' | 'assets' }) {
  // The pane a desktop branch was left on is remembered per task (`cez-branch-pane:<runId>`).
  useState(() => {
    try {
      if (pane) localStorage.setItem(`cez-branch-pane:${RUN_ID}`, pane)
      else localStorage.removeItem(`cez-branch-pane:${RUN_ID}`)
    } catch {
      // No storage: the branch opens on Changes.
    }
    return null
  })
  const branch: BranchMode = { onClose: () => {}, menu, workspaceId: WORKSPACE, goalId: GOAL, summary, onAskSession: () => {} }
  return (
    // Context only (the module API scope stays put): the Sessions pane needs the page's project id.
    <ProjectScopeContext.Provider value={{ projectId: DESIGN_PROJECT, apiBase: API_PREFIX }}>
      <BranchModeContext.Provider value={branch}>
        <div className="flex h-[640px] min-h-0 flex-col border border-border">
          <ChatFirstTask run={run} onMarkedUnread={() => {}} {...(view ? { deepLinkView: view } : {})} />
        </div>
      </BranchModeContext.Provider>
    </ProjectScopeContext.Provider>
  )
}

export default defineScenarios({
  component: 'ChatFirstTask',
  tags: ['header', 'navigation', 'diff'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'branch-changes', label: 'A goal branch on its diff', group: 'Goal branch', seed, render: () => <Branch /> },
    { id: 'branch-commits', label: 'A goal branch on its commits', group: 'Goal branch', seed, render: () => <Branch view="commits" /> },
    { id: 'branch-sessions', label: 'A goal branch on its sessions', group: 'Goal branch', seed, render: () => <Branch pane="sessions" /> },
  ],
})
