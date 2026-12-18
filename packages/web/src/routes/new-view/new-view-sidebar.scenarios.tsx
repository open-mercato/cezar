import type { QueryClient } from '@tanstack/react-query'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { goalQueryKeys } from '@/api/goals'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import { defineScenarios } from '../../../design/types'
import type { GoalSummary } from './goal/goal-data'
import type { ShellGoal } from './goals-source'
import { GoalRow, SubRow, WorkspaceRow } from './new-view-sidebar'
import { goalPath } from './paths'
import { CheckIcon, RepeatIcon } from 'lucide-react'

// Synthetic workspaces and goals only.
const ws = (id: string, name: string, over: Partial<ManagerSummary> = {}) =>
  managerFixture({ id, name, avatar: id.length % 6, createdAt: `2026-11-0${id.length % 9 + 1}T10:00:00.000Z`, connectedProjectIds: ['widget'], ...over })

const WIDGETS = ws('widgets', 'Widget shop', { preview: 'Merged the cart fix; two goals left' })
const WORKSPACES: ManagerSummary[] = [
  WIDGETS,
  ws('gadgets', 'Gadget platform', { pendingQuestions: 1 }),
  ws('docs', 'Docs site', { unread: 3, preview: 'The broken links report is ready' }),
  ws('sprockets', 'Sprocket migration', { pendingActions: 2 }),
  ws('lab', 'Research lab', { inactive: { since: '2026-11-20T10:00:00.000Z' } }),
  ws('archive', 'Legacy gizmo', { closed: { reason: 'Shipped', closedAt: '2026-11-25T10:00:00.000Z' } }),
]

const goal = (id: string, title: string, over: Partial<GoalSummary> = {}): GoalSummary => ({
  id, title, status: 'active', kind: 'once', routineRefs: [], taskRefs: [], taskCount: 2, routineCount: 0, waitingTaskCount: 0,
  effectiveMergeProposals: 'card', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-10T00:00:00.000Z', ...over,
} as GoalSummary)

const attention = (over: Partial<NonNullable<GoalSummary['attention']>>): NonNullable<GoalSummary['attention']> => ({
  unread: false, tasks: [], pullRequests: [], decisions: [], ...over,
})

const GOALS: GoalSummary[] = [
  goal('checkout', 'Ship one-page checkout', { attention: attention({ openCards: { questions: 1, approvals: 0 } }) }),
  goal('search', 'Faster product search', { attention: attention({ unread: true }) }),
  goal('a11y', 'Keyboard access for every dialog in the storefront and the admin panel'),
  goal('nightly', 'Nightly dependency check', { kind: 'ongoing', color: 'violet' } as Partial<GoalSummary>),
  goal('launch', 'Spring launch', { status: 'done' }),
  goal('pricing', 'Pricing page refresh', { status: 'done' }),
]

function seedGoals(queryClient: QueryClient, goals: readonly GoalSummary[]) {
  queryClient.setQueryData(goalQueryKeys.list(WIDGETS.id), { goals })
}

/** The sidebar's Workspaces list, current workspace open on a goal. */
function Workspaces({ current, pathname, list = WORKSPACES }: { current: string | null; pathname: string; list?: readonly ManagerSummary[] }) {
  return (
    <nav aria-label="Workspaces" className="max-w-[260px] px-2 pb-2.5">
      <h2 className="pt-2.5 pr-0.5 pb-1.5 pl-2 text-label font-normal text-soft-foreground">Workspaces</h2>
      {list.map((workspace) => (
        <WorkspaceRow key={workspace.id} workspace={workspace} workspaces={list} current={workspace.id === current} pathname={pathname} dense={false} />
      ))}
    </nav>
  )
}

const shell = (id: string, title: string, over: Partial<ShellGoal> = {}): ShellGoal => ({
  id, title, kind: 'one-off', done: false, hasOpenCard: false, attentionReason: null, unread: false, ...over,
})

/** Every goal row state, laid out like the open workspace's goal list. */
function GoalRows({ dense }: { dense: boolean }) {
  const rows: Array<{ goal: ShellGoal; current?: boolean }> = [
    { goal: shell('plain', 'Ship one-page checkout') },
    { goal: shell('current', 'Faster product search'), current: true },
    { goal: shell('working', 'Resize product images', { working: true }) },
    { goal: shell('card', 'Pick a payment provider', { hasOpenCard: true, attentionReason: '1 question' }) },
    { goal: shell('card-working', 'Pick a shipping partner', { hasOpenCard: true, attentionReason: '1 question', working: true }) },
    { goal: shell('unread', 'Image CDN rollout', { unread: true }) },
    { goal: shell('ready', 'Fix flaky cart tests', { attentionReason: 'PR #24821 ready to merge' }) },
    { goal: shell('recurring', 'Nightly dependency check', { kind: 'recurring', color: 'violet' }) },
    { goal: shell('long', 'Keyboard access for every dialog in the storefront and the admin panel, including the legacy ones', { unread: true }) },
  ]
  return (
    <div className="flex max-w-[244px] flex-col gap-1 border-l border-border pl-2">
      {rows.map(({ goal, current }) => (
        <GoalRow key={goal.id} goal={goal} workspace={managerFixture({ id: 'widgets' })} to={goalPath('widgets', goal.id)} current={current ?? false} dense={dense} />
      ))}
      <SubRow to="/done" current={false} icon={<CheckIcon className="size-3" aria-hidden="true" />} label="Done" count={4} dense={dense} />
      <SubRow to="/routines" current={false} icon={<RepeatIcon className="size-3" aria-hidden="true" />} label="Routines" count="2 to look at" needs dense={dense} />
    </div>
  )
}

export default defineScenarios({
  component: 'WorkspaceRow',
  tags: ['navigation', 'list', 'avatar', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    {
      id: 'open-workspace',
      label: 'Open workspace with its goals',
      group: 'Workspaces',
      seed: (queryClient) => seedGoals(queryClient, GOALS),
      render: () => <Workspaces current="widgets" pathname={goalPath('widgets', 'search')} />,
    },
    {
      id: 'all-collapsed',
      label: 'Needs you, unread, inactive, closed',
      group: 'Workspaces',
      render: () => <Workspaces current={null} pathname="/" />,
    },
    { id: 'goal-rows', label: 'Goal rows: current, working, open card, unread, ready', group: 'Goal rows', render: () => <GoalRows dense={false} /> },
    { id: 'goal-rows-dense', label: 'Dense goal rows', group: 'Goal rows', render: () => <GoalRows dense /> },
    {
      id: 'goals-loading',
      label: 'Open workspace, goals still loading',
      group: 'Loading',
      render: () => <Workspaces current="widgets" pathname="/" list={[WIDGETS]} />,
    },
  ],
})
