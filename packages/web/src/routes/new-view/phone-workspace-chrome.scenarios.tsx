import type { GoalSummary, GoalTaskEntry, ManagerSummary, RunsIndexResponse } from '@open-mercato/cezar-api-client'
import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { z } from 'zod'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { goalPath, NEW_VIEW_FOR_YOU, NEW_VIEW_TASKS, workspaceGoalsPath } from './paths'
import { PhoneHistory } from './phone-back'
import { NEW_VIEW_WORKSPACES } from './phone-navigation'
import { NewViewTabBar } from './phone-workspace-chrome'
import type { WorkspaceIndex } from './workspace-index'

// Synthetic fixtures only: a made-up workspace, goal and tasks.
const NOW = Date.now()
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
const WS = 'design-storefront'
const GOAL = 'goal-checkout'

const dataSchema = z.object({
  /** The page under the bar: decides the current tab and the place tab's name. */
  page: z.enum(['for-you', 'tasks', 'workspaces', 'workspace', 'goal']),
  /** Tasks running across the workspace: the Tasks count. */
  running: z.number().int().nonnegative(),
  /** The goal's branches: the Branches count inside a goal. */
  branches: z.number().int().nonnegative(),
  workspaceName: z.string(),
  goalTitle: z.string(),
})
type Data = z.infer<typeof dataSchema>

const base: Data = { page: 'for-you', running: 2, branches: 3, workspaceName: 'Widget storefront', goalTitle: 'Ship the checkout redesign' }

const PATHS: Record<Data['page'], string> = {
  'for-you': NEW_VIEW_FOR_YOU,
  tasks: NEW_VIEW_TASKS,
  workspaces: NEW_VIEW_WORKSPACES,
  workspace: workspaceGoalsPath(WS),
  goal: goalPath(WS, GOAL),
}

function indexOf(data: Data): WorkspaceIndex {
  const workspace = {
    id: WS, name: data.workspaceName, instructions: '', avatar: 7, projects: [], cronMinutes: 0, status: 'idle', connectedProjectIds: [],
    unread: 0, important: 0, pendingActions: 0, pendingQuestions: 0, costUsd: 0, followedTasks: [], createdAt: ago(9000), updatedAt: ago(10),
  } as unknown as ManagerSummary
  const goal = {
    id: GOAL, managerId: WS, title: data.goalTitle, kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: ago(9000), updatedAt: ago(30),
    taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0, effectiveMergeProposals: 'off',
  } as unknown as GoalSummary
  return { workspaces: [workspace], goals: new Map([[WS, [goal]]]), routines: new Map(), checklistTasks: new Map([[WS, { [GOAL]: Array.from({ length: data.branches }, (_, n): GoalTaskEntry => ({
    projectId: 'acme-widget', runId: `branch-${n}`, linkedAt: ago(60), title: `Branch ${n + 1}`, status: 'review', taskState: 'done',
    workflow: 'quick-task', branch: `cez/design-${n}`, hasBranchChanges: true, lastActivityAt: ago(20), createdAt: ago(60),
  })) }]]), loading: false, confirmedEmpty: false }
}

function runsOf(data: Data): RunsIndexResponse {
  return {
    runs: Array.from({ length: data.running }, (_, n) => ({ projectId: 'acme-widget', id: `run-${n}`, title: `Running task ${n + 1}`, status: 'running', createdAt: ago(20), lastActivityAt: ago(1), archived: false, workflow: 'quick-task' })),
    referenceStatuses: {},
    perProjectLimit: 200,
    truncated: [],
  } as unknown as RunsIndexResponse
}

/** The canvas's router starts at `/`: move to the scenario's page, then let the tab stacks record that visit. */
function At({ path, children }: { path: string; children: ReactNode }) {
  const navigate = useNavigate()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    void navigate(path, { replace: true })
    setReady(true)
  }, [navigate, path])
  return ready ? <PhoneHistory>{children}</PhoneHistory> : null
}

export default defineScenarios<Data>({
  component: 'NewViewTabBar',
  tags: ['navigation', 'badge', 'button'],
  widths: [375, 390],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => queryClient.setQueryData(workspaceQueryKeys.runsIndex, runsOf(data)),
    render: (data) => (
      <At path={PATHS[data.page]}>
        <div className="-mx-4 -mb-6 flex min-h-40 flex-col justify-end">
          <NewViewTabBar index={indexOf(data)} onSay={() => {}} />
        </div>
      </At>
    ),
  },
  scenarios: [
    { id: 'for-you', label: 'For you current · 2 running', group: 'Tabs', data: base },
    { id: 'tasks', label: 'Tasks current', group: 'Tabs', data: { ...base, page: 'tasks' } },
    { id: 'workspaces', label: 'Workspaces current', group: 'Tabs', data: { ...base, page: 'workspaces', running: 0 } },
    { id: 'in-workspace', label: 'In a workspace (Workspaces leads up)', group: 'In context', data: { ...base, page: 'workspace' } },
    { id: 'in-goal', label: 'In a goal · Branches 3', group: 'In context', data: { ...base, page: 'goal' } },
    { id: 'in-goal-long', label: 'In a goal · long names truncate', group: 'In context', data: { ...base, page: 'goal', branches: 12, goalTitle: 'Rework the catalogue import so partner feeds share one queue' } },
  ],
  // Running tasks are seeded; For you's attention stays pending (no badge).
  api: () => undefined,
})
