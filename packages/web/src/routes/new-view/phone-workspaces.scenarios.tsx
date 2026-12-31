import type { GoalListResponse, GoalSummary, GoalTaskEntry, HealthResponse, ManagerSummary } from '@open-mercato/cezar-api-client'
import { z } from 'zod'

import { goalQueryKeys } from '@/api/goals'
import { managerKeys } from '@/api/managers'
import { queryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { NewViewPhoneProvider } from './new-view-shell'
import { PhoneWorkspacesContext } from './phone-workspace-chrome'
import { PhoneWorkspaces } from './phone-workspaces'

// Synthetic fixtures only: made-up workspaces and goals.
const NOW = Date.now()
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const dataSchema = z.object({
  workspaces: z.array(z.object({
    name: z.string(),
    avatar: z.number().int().min(0).max(63),
    goals: z.number().int().nonnegative(),
    /** Branches across its goals that need you. */
    needYou: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    closed: z.boolean(),
  })),
  /** Workspaces never answer. */
  loading: z.boolean(),
})
type Data = z.infer<typeof dataSchema>
type Row = Data['workspaces'][number]

const row = (name: string, avatar: number, extra: Partial<Row> = {}): Row => ({ name, avatar, goals: 2, needYou: 0, running: 0, closed: false, ...extra })

const base: Data = {
  loading: false,
  workspaces: [
    row('Widget storefront', 7, { goals: 3, needYou: 2, running: 2 }),
    row('Billing service', 21, { goals: 1, needYou: 1 }),
    row('Docs site', 40, { goals: 2 }),
    row('Legacy importer', 12, { goals: 0, closed: true }),
  ],
}

const idOf = (i: number) => `design-ws-${i + 1}`

const health = {
  version: '0.0.0-design', runtimeId: '00000000-0000-4000-8000-000000000001', repoRoot: '/repos/acme-widget', repo: null, checks: [], defaultRunner: 'claude', forge: null,
  projects: [], bootProject: 'acme-widget',
  capabilities: { localHandoff: true, terminal: false, designMode: false, followups: true, phonePairing: false, singleProject: true, automations: false, webhooks: false, dispatch: false, fileEdit: false, managers: true },
} as unknown as HealthResponse

function workspace(r: Row, i: number): ManagerSummary {
  return {
    id: idOf(i), name: r.name, instructions: '', avatar: r.avatar, projects: [], cronMinutes: 0, status: 'idle', connectedProjectIds: [],
    unread: 0, important: 0, pendingActions: 0, pendingQuestions: 0, costUsd: 0, followedTasks: [], createdAt: ago(9000 - i), updatedAt: ago(10 + i),
    ...(r.closed ? { closed: true } : {}),
  } as unknown as ManagerSummary
}

function goals(r: Row, i: number): GoalListResponse {
  return {
    goals: Array.from({ length: r.goals }, (_, n) => ({
      id: `goal-${n}`, managerId: idOf(i), title: `Goal ${n + 1}`, kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: ago(9000), updatedAt: ago(60),
      taskCount: n === 0 ? r.running : 0, activeTaskCount: n === 0 ? r.running : 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0, effectiveMergeProposals: 'off',
    })) as unknown as GoalSummary[],
    // The first goal's branches waiting on you: "N need you".
    checklistTasks: r.goals > 0 ? { 'goal-0': Array.from({ length: r.needYou }, (_, k): GoalTaskEntry => ({
      projectId: 'design-project', runId: `run-${k}`, linkedAt: ago(120), title: `Branch ${k + 1}`, status: 'review', taskState: 'waiting_on_you',
      workflow: 'quick-task', branch: `cez/design-${k}`, hasBranchChanges: true, lastActivityAt: ago(30 + k), createdAt: ago(120),
    })) } : {},
  }
}

export default defineScenarios<Data>({
  component: 'PhoneWorkspaces',
  tags: ['list', 'navigation', 'avatar'],
  widths: [375, 390],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => {
      queryClient.setQueryData(queryKeys.health, health)
      if (data.loading) return
      queryClient.setQueryData(managerKeys.list, { managers: data.workspaces.map(workspace) })
      data.workspaces.forEach((r, i) => queryClient.setQueryData(goalQueryKeys.list(idOf(i)), goals(r, i)))
    },
    render: (data) => {
      const all = data.loading ? [] : data.workspaces.map(workspace)
      return (
        <NewViewPhoneProvider value>
          <PhoneWorkspacesContext.Provider value={{ active: all[0], all }}>
            <div className="-m-4 flex min-h-64 flex-col">
              <PhoneWorkspaces />
            </div>
          </PhoneWorkspacesContext.Provider>
        </NewViewPhoneProvider>
      )
    },
  },
  scenarios: [
    { id: 'workspaces', label: 'Workspaces · goals, need you, running', group: 'Workspaces', data: base },
    { id: 'long-names', label: 'Long names truncate', group: 'Workspaces', data: { ...base, workspaces: [row('Widget storefront and the partner integrations platform', 7, { goals: 12, needYou: 5, running: 4 }), ...base.workspaces.slice(1)] } },
    { id: 'one-workspace', label: 'Only one workspace', group: 'Workspaces', data: { ...base, workspaces: [row('Widget storefront', 7, { goals: 1 })] } },
    { id: 'no-workspaces', label: 'No workspaces yet', group: 'Empty', data: { ...base, workspaces: [] } },
  ],
  // Health, workspaces and goals are seeded; any other request stays pending.
  api: () => undefined,
})
