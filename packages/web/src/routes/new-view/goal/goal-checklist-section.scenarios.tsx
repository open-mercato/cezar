import type { ReferenceStatus } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { workspaceQueryKeys } from '@/api/queries'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { managerFixture } from '@/routes/manager/manager-fixtures'

import { defineScenarios } from '../../../../design/types'
import { NewViewPhoneProvider } from '../new-view-shell'
import { GoalChecklistSection } from './goal-checklist-section'
import type { GoalSummary, GoalTask } from './goal-data'
import type { GoalScope } from './goal-panel'

// Synthetic workspace, project, goal and tasks only.
const PROJECT = 'widget'
const MANAGER = managerFixture({ id: 'design-ws', name: 'Widget shop', connectedProjectIds: [PROJECT] })
const SCOPE: GoalScope = { workspaceId: MANAGER.id, goalId: 'design-goal' }
const prUrl = (n: number) => `https://github.com/acme/widget/pull/${n}`

const goal = (over: Partial<GoalSummary> = {}): GoalSummary => ({
  id: SCOPE.goalId, title: 'Ship one-page checkout', status: 'active', kind: 'once', routineRefs: [], taskRefs: [], taskCount: 3,
  routineCount: 0, waitingTaskCount: 0, effectiveMergeProposals: 'card',
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-10T00:00:00.000Z', ...over,
} as GoalSummary)

const task = (runId: string, title: string, over: Partial<GoalTask> = {}): GoalTask => ({
  projectId: PROJECT, runId, linkedAt: '2026-11-02T00:00:00.000Z', title, status: 'done', taskState: 'done', workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z', createdAt: '2026-11-02T10:00:00.000Z', ...over,
})

const item = (id: string, title: string, done = false, over: object = {}) => ({ id, title, done, ...over })

const RUNNING = task('run-cart', 'Persist the cart between sessions', { status: 'running', taskState: 'in_progress' })
const WAITING = task('run-tax', 'Tax line for EU addresses', { status: 'waiting', taskState: 'waiting_on_you' })
const REVIEW = task('run-badge', 'Badge spacing on the summary', { prNumber: 24821, prUrl: prUrl(24821) })

const EVERYDAY = goal({
  checklist: { mine: [
    item('cart', 'Persist the cart between sessions', false, { task: { projectId: PROJECT, runId: RUNNING.runId } }),
    item('tax', 'Show the tax line for EU addresses', false, { task: { projectId: PROJECT, runId: WAITING.runId } }),
    item('badge', 'Fix badge spacing on the order summary', false),
    item('copy', `Follow up on [[pr:${PROJECT}/24790]] after the copy review`, false),
    item('promo', 'Promo code field accepts lowercase codes', false),
    item('address', 'Address autocomplete', true, { doneAt: '2026-11-08T10:00:00.000Z' }),
    item('totals', 'Totals rounding', true, { doneAt: '2026-11-09T10:00:00.000Z' }),
  ] },
  itemWork: {
    tax: { state: 'waiting' },
    badge: { state: 'fixed', prs: [{ projectId: PROJECT, number: 24821, url: prUrl(24821) }] },
  },
} as Partial<GoalSummary>)

const EVERYDAY_TASKS = [RUNNING, WAITING, REVIEW]

const GROUPED = goal({
  checklist: { mine: [
    item('a', 'Fix badge spacing', false),
    item('b', 'Polish the empty basket state', false),
    item('c', 'Tidy the checkout toolbar', false),
    item('d', 'Write the release notes', false),
    item('e', 'Separate shipping fix', false),
  ] },
  checklistOrder: ['d', 'b', 'a', 'c', 'e'],
  itemWork: {
    a: { state: 'fixed', prs: [{ projectId: PROJECT, number: 24830, url: prUrl(24830) }] },
    b: { state: 'fixed', prs: [{ projectId: PROJECT, number: 24830, url: prUrl(24830) }] },
    c: { state: 'fixed', prs: [{ projectId: PROJECT, number: 24830, url: prUrl(24830) }] },
    e: { state: 'fixed', prs: [{ projectId: PROJECT, number: 24831, url: prUrl(24831) }] },
  },
} as Partial<GoalSummary>)

const ROUTINE = goal({
  title: 'Weekly widget upkeep',
  kind: 'ongoing',
  routineItems: [
    { id: 'deps', title: 'Bump the widget dependencies', state: 'working', task: { projectId: PROJECT, runId: RUNNING.runId } },
    { id: 'links', title: 'Check the docs for broken links', state: 'awaiting-you' },
    { id: 'invoice', title: 'Send the hosting invoice to finance', state: 'open', due: '2026-01-05', source: 'notes/weekly.md' },
    { id: 'licence', title: 'Renew the font licence', state: 'open', due: '2031-03-14' },
    { id: 'flaky', title: 'Fix the flaky snapshot test', state: 'done', subject: { kind: 'pr', number: 4840, url: prUrl(4840) }, prOutcome: 'ci-failing' },
    { id: 'review', title: 'Review the sprocket refactor', state: 'done', reviewNotPosted: 'needs-decision' },
    { id: 'queued', title: 'Archive old release branches', state: 'queued' },
    { id: 'merged', title: 'Upgrade the test runner', state: 'done', prOutcome: 'merged', doneAt: '2026-11-09T10:00:00.000Z' },
  ],
} as Partial<GoalSummary>)

const LONG = goal({
  checklist: { mine: [
    item('long', 'Make every dialog in the storefront and the admin panel reachable and dismissable from the keyboard, including the legacy settings ones', false, { fromMessageId: 'design-msg-1' }),
    item('short', 'Focus ring on the pay button', false),
  ] },
} as Partial<GoalSummary>)

const STATUSES = new Map<string, ReferenceStatus>([
  [`${PROJECT}#24821`, 'ready'], [`${PROJECT}#24790`, 'review-required'], [`${PROJECT}#24830`, 'ready'], [`${PROJECT}#24831`, 'draft'],
])

function seed(queryClient: QueryClient) {
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: PROJECT, name: 'widget', root: '/work/widget', repoUrl: 'https://github.com/acme/widget', status: 'ok' }] })
  queryClient.setQueryData(workspaceQueryKeys.runsIndex, { runs: [RUNNING, WAITING, REVIEW].map((t) => ({ projectId: t.projectId, id: t.runId, title: t.title, status: t.status, archived: false, createdAt: t.createdAt })), referenceStatuses: {}, perProjectLimit: 200, truncated: [] })
}

/** The goal panel's phone layout by the app's own `PHONE_QUERY`, which the cell's width answers. */
function Phone({ children }: { children: ReactNode }) {
  return <NewViewPhoneProvider value={useMediaQuery(PHONE_QUERY)}>{children}</NewViewPhoneProvider>
}

function Section({ goal, tasks = [], mode, focus, markDone }: { goal: GoalSummary; tasks?: GoalTask[]; mode?: 'sidebar' | 'done'; focus?: string; markDone?: boolean }) {
  return (
    <Phone>
      <div className="max-w-sm">
        <GoalChecklistSection
          manager={MANAGER}
          goal={goal}
          view={{ tasks, prStatuses: STATUSES }}
          scope={SCOPE}
          {...(mode ? { mode } : {})}
          onShowDone={() => {}}
          {...(focus ? { focusItem: { id: focus, key: 'design' } } : {})}
          {...(markDone ? { onMarkDone: () => {} } : {})}
        />
      </div>
    </Phone>
  )
}

export default defineScenarios({
  component: 'GoalChecklistSection',
  tags: ['list', 'status', 'card'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'everyday', label: 'Working, awaiting you, PR ready, Done (2)', group: 'Open items', seed, render: () => <Section goal={EVERYDAY} tasks={EVERYDAY_TASKS} /> },
    { id: 'pr-group', label: 'Items sharing one PR, grouped', group: 'Open items', seed, render: () => <Section goal={GROUPED} /> },
    { id: 'expanded', label: 'Long title expanded, raised in the chat', group: 'Open items', seed, render: () => <Section goal={LONG} focus="long" /> },
    { id: 'routine', label: 'Routine rows: due, overdue, CI failing, review not posted', group: 'Routines', seed, render: () => <Section goal={ROUTINE} tasks={[RUNNING]} /> },
    { id: 'done-list', label: 'Done list', group: 'Done', seed, render: () => <Section goal={EVERYDAY} tasks={EVERYDAY_TASKS} mode="done" /> },
    { id: 'mark-done', label: 'Mark goal done from the list (phone)', group: 'Done', seed, render: () => <Section goal={EVERYDAY} tasks={EVERYDAY_TASKS} markDone /> },
    { id: 'empty', label: 'Nothing on the checklist yet', group: 'Empty', seed, render: () => <Section goal={goal()} /> },
  ],
})
