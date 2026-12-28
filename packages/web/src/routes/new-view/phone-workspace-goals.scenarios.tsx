import type { GoalListResponse, GoalSummary, GoalTaskEntry, ManagerSummary } from '@open-mercato/cezar-api-client'
import { z } from 'zod'

import { goalQueryKeys } from '@/api/goals'

import { defineScenarios } from '../../../design/types'
import { NewViewPhoneProvider } from './new-view-shell'
import { PhoneWorkspacesContext } from './phone-workspace-chrome'
import { PhoneWorkspaceGoals } from './phone-workspace-goals'

// Synthetic fixtures only: a made-up workspace and goals.
const NOW = Date.now()
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const dataSchema = z.object({
  name: z.string(),
  closed: z.boolean(),
  goals: z.array(z.object({
    title: z.string(),
    kind: z.enum(['once', 'ongoing']),
    color: z.enum(['red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink']),
    status: z.enum(['active', 'paused', 'done']),
    /** Branches waiting on you: "N need you". */
    needYou: z.number().int().nonnegative(),
    /** Tasks running for it: "Work in progress". */
    running: z.number().int().nonnegative(),
    updatedMinutesAgo: z.number().int().nonnegative(),
  })),
  /** The goals request never answers. */
  loading: z.boolean(),
})
type Data = z.infer<typeof dataSchema>
type GoalData = Data['goals'][number]

const goal = (title: string, extra: Partial<GoalData> = {}): GoalData => ({ title, kind: 'once', color: 'blue', status: 'active', needYou: 0, running: 0, updatedMinutesAgo: 90, ...extra })

const base: Data = {
  name: 'Widget storefront',
  closed: false,
  loading: false,
  goals: [
    goal('Ship the checkout redesign', { color: 'violet', needYou: 2 }),
    goal('Cut cold-start time in half', { color: 'teal', running: 2 }),
    goal('Keep dependencies current', { kind: 'ongoing', color: 'green', updatedMinutesAgo: 1500 }),
    goal('Launch the gift-card flow', { status: 'done', color: 'amber' }),
  ],
}

function workspaceOf(data: Data): ManagerSummary {
  return {
    id: 'design-storefront', name: data.name, instructions: '', avatar: 7, projects: [], cronMinutes: 0, status: 'idle',
    connectedProjectIds: [], unread: 0, important: 0, pendingActions: 0, pendingQuestions: 0, costUsd: 0, followedTasks: [],
    ...(data.closed ? { closed: true } : {}),
  } as unknown as ManagerSummary
}

function goalsOf(data: Data): GoalListResponse {
  return {
    goals: data.goals.map((g, i) => ({
      id: `goal-${i + 1}`, managerId: 'design-storefront', title: g.title, kind: g.kind, color: g.color, status: g.status,
      taskRefs: [], routineRefs: [], createdAt: ago(9000), updatedAt: ago(g.updatedMinutesAgo),
      taskCount: g.running, activeTaskCount: g.running, waitingTaskCount: 0, routineCount: 0, memoryCount: 0, effectiveMergeProposals: 'off',
    })) as unknown as GoalSummary[],
    checklistTasks: Object.fromEntries(data.goals.map((g, i) => [`goal-${i + 1}`, Array.from({ length: g.needYou }, (_, n): GoalTaskEntry => ({
      projectId: 'design-project', runId: `run-${i}-${n}`, linkedAt: ago(120), title: `Branch ${n + 1}`, status: 'review', taskState: 'waiting_on_you',
      workflow: 'quick-task', branch: `cez/design-${i}-${n}`, hasBranchChanges: true, lastActivityAt: ago(30 + n), createdAt: ago(120),
    }))])),
  }
}

export default defineScenarios<Data>({
  component: 'PhoneWorkspaceGoals',
  tags: ['list', 'header', 'navigation'],
  widths: [375, 390],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => {
      if (!data.loading) queryClient.setQueryData(goalQueryKeys.list('design-storefront'), goalsOf(data))
    },
    render: (data) => {
      const workspace = workspaceOf(data)
      return (
        <NewViewPhoneProvider value>
          <PhoneWorkspacesContext.Provider value={{ active: workspace, all: [workspace] }}>
            <div className="-m-4 flex min-h-64 flex-col">
              <PhoneWorkspaceGoals workspace={workspace} />
            </div>
          </PhoneWorkspacesContext.Provider>
        </NewViewPhoneProvider>
      )
    },
  },
  scenarios: [
    { id: 'goals', label: 'Open goals · need you, work, updated', group: 'Goals', data: base },
    { id: 'long-names', label: 'Long workspace and goal names', group: 'Goals', data: { ...base, name: 'Widget storefront and the partner integrations platform', goals: [goal('Rework the catalogue import so partner feeds, price overrides and stock syncs share one queue', { needYou: 5 }), ...base.goals.slice(1)] } },
    { id: 'closed', label: 'Closed workspace (no New goal)', group: 'Goals', data: { ...base, closed: true } },
    { id: 'no-open-goals', label: 'No open goals', group: 'Empty', data: { ...base, goals: [goal('Launch the gift-card flow', { status: 'done' })] } },
  ],
  // Goals are seeded; questions and attention stay pending, so no question card shows.
  api: () => undefined,
})
