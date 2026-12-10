import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'

import type { GoalItemRemoval, ManagerMessage } from '@open-mercato/cezar-api-client'

import { goalQueryKeys } from '@/api/goals'
import { workspaceQueryKeys } from '@/api/queries'
import { managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import type { GoalSummary, GoalTask } from '@/routes/new-view/goal/goal-data'
import { GoalPage } from '@/routes/new-view/goal/goal-page'
import { NewViewPhoneProvider } from '@/routes/new-view/new-view-shell'
import { PhoneHistory } from '@/routes/new-view/phone-back'
import { NewViewTabBar } from '@/routes/new-view/phone-workspace-chrome'
import type { WorkspaceIndex } from '@/routes/new-view/workspace-index'
import '@/styles/index.css'

const today = new Date()
today.setHours(0, 0, 0, 0)
const yesterday = new Date(today)
yesterday.setDate(yesterday.getDate() - 1)
const at = today.toISOString()
const before = yesterday.toISOString()
const params = new URLSearchParams(location.search)
const checklistFixture = params.get('checklist')
const emptyChecklist = checklistFixture === 'empty'
const reorder = params.has('reorder')
const single = params.has('single')
const removal = params.has('removal') || sessionStorage.getItem('checklist-removal-fixture') === 'on'
if (removal) sessionStorage.setItem('checklist-removal-fixture', 'on')
const fixtureRemovals = () => JSON.parse(sessionStorage.getItem('checklist-removal-requests') ?? '[]') as GoalItemRemoval[]
const fixtureMessages = (): ManagerMessage[] => [
  ...Array.from({ length: 60 }, (_, index) => userMessage(index, `Synthetic checkout transcript message ${index + 1}`)),
  ...fixtureRemovals().map((request, index) => userMessage(60 + index, `Please remove checklist item “${request.title}” (${request.itemId}).`)),
]
const manager = managerFixture({ id: 'fixture', name: 'Sample workspace', connectedProjectIds: ['sample'] })
const projectId = 'sample'
const ref = (runId: string) => ({ projectId, runId })
const task = (runId: string, title: string, prNumber: number, lastActivityAt: string): GoalTask => ({
  ...ref(runId), title, prNumber, prStatus: 'merged',
  prUrl: `https://github.com/example/sample/pull/${prNumber}`,
  status: 'done', taskState: 'done', workflow: 'quick-task', createdAt: before, linkedAt: before, lastActivityAt,
  viaItem: true, items: [{ id: 'rollback', title: 'Verify rollback' }],
})
const removalTasks: GoalTask[] = [
  { ...task('failed', 'Retry the validation', 61, at), items: [], status: 'failed', taskState: 'failed', prStatus: 'checks-failing' },
  { ...task('cancelled', 'Adjust the billing copy', 62, at), items: [], status: 'cancelled', taskState: 'cancelled', prStatus: 'closed' },
  { ...ref('idle'), title: 'Inspect the receipt history', linkedAt: before, lastActivityAt: before, createdAt: before, workflow: 'quick-task', status: 'waiting', taskState: 'closed_after_inactivity', viaItem: true },
  { ...task('closed', 'Retire the experiment', 63, at), viaItem: undefined, items: [], status: 'cancelled', taskState: 'cancelled', prStatus: 'closed', prEndedAt: at },
]
const tasks = emptyChecklist ? [] : [
  task('fix', 'Guard the rollout', 41, before),
  task('check', 'Check the rollout', 42, at),
  ...(removal ? removalTasks : []),
  ...(reorder ? [{
    ...ref('copy'), title: 'Update confirmation copy', linkedAt: before, lastActivityAt: at,
    createdAt: before, workflow: 'quick-task', status: 'running' as const, taskState: 'in_progress' as const, viaItem: true as const,
  }] : []),
]
let goal: GoalSummary = {
  id: 'checkout', managerId: manager.id, title: 'Ship checkout',
  kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
  taskCount: tasks.length, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card', createdAt: before, updatedAt: at,
  checklist: emptyChecklist ? {} : {
    mine: [
      { id: 'legacy', title: 'Legacy checklist entry', done: true, doneBy: 'user', addedAt: at },
      { id: 'notes', title: 'Write rollout notes', done: true, fixedIn: { at: before } },
      { id: 'rollback', title: 'Verify rollback', done: true, doneBy: 'landed', doneAt: at, task: ref('fix') },
      ...(!single ? [{ id: 'open', title: reorder ? 'Read the onboarding guide' : 'Review onboarding', done: false, ...(reorder ? { task: ref('check') } : {}) }] : []),
      ...(removal ? [
        { id: 'failed', title: 'Validate the export', done: false, task: ref('failed') },
        { id: 'cancelled', title: 'Review the billing copy', done: false, task: ref('cancelled') },
        { id: 'idle', title: 'Review the receipt history', done: false, task: ref('idle') },
      ] : []),
      ...(reorder ? [
        { id: 'copy', title: 'Check the confirmation copy', done: false, task: ref('copy') },
        ...(!single ? [{ id: 'empty', title: 'Try the empty cart', done: false }] : []),
      ] : []),
    ],
    ...(checklistFixture === 'populated' ? { gaps: [{ id: 'tax', title: 'Verify tax calculations' }] } : {}),
  },
  ...(removal ? {
    checklistRemovals: fixtureRemovals(),
    routineItems: [
      { id: 'routine-open', title: 'Scheduled review', state: 'working', task: ref('scheduled-review') },
      { id: 'routine-done', title: 'Scheduled audit', state: 'done', task: ref('scheduled-audit'), doneAt: at },
    ],
  } : {}),
  ...(reorder ? { itemWork: { copy: { state: single ? 'working' : 'waiting' }, empty: { state: 'waiting' } } } : {}),
}

const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
client.setQueryData(goalQueryKeys.detail(manager.id, goal.id), { goal, tasks, routines: [] })
client.setQueryData(goalQueryKeys.list(manager.id), { goals: [goal] })
client.setQueryData(goalQueryKeys.messages(manager.id, goal.id), {
  messages: fixtureMessages(), hasMore: false,
})
client.setQueryData(workspaceQueryKeys.projects, { projects: [], bootProject: projectId })
client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
window.fetch = async (input, init) => {
  const request = new Request(input, init)
  const path = new URL(request.url).pathname
  if (request.method !== 'GET' && path.includes('/goals/')) {
    const data = document.documentElement.dataset
    data.goalWrites = String(Number(data.goalWrites ?? 0) + 1)
  }
  if (removal) {
    const goalsPath = '/api/v1/workspace/managers/fixture/goals'
    const match = new RegExp(`^${goalsPath}/checkout/items/([^/]+)/removal$`).exec(path)
    if (match && request.method === 'POST') {
      const itemId = decodeURIComponent(match[1]!)
      const item = goal.checklist?.mine?.find((entry) => entry.id === itemId)
      if (!item) return Response.json({ error: 'Checklist item not found.' }, { status: 404 })
      const data = document.documentElement.dataset
      data.removalRequests = JSON.stringify([...JSON.parse(data.removalRequests ?? '[]'), { path, body: await request.json() }])
      const requests = fixtureRemovals()
      const receipt = requests.find((entry) => entry.itemId === itemId) ?? {
        itemId, kind: 'saved' as const, title: item.title, done: item.done, tasks: item.task ? [item.task] : [],
        status: 'pending' as const, attemptId: crypto.randomUUID(),
      }
      goal = { ...goal, checklistRemovals: [...requests.filter((entry) => entry.itemId !== itemId), receipt] }
      sessionStorage.setItem('checklist-removal-requests', JSON.stringify(goal.checklistRemovals))
      return Response.json({ request: receipt })
    }
    if (path === `${goalsPath}/checkout`) return Response.json({ goal, tasks, routines: [] })
    if (path === `${goalsPath}/checkout/messages`) return Response.json({ messages: fixtureMessages(), hasMore: false })
  }
  if (reorder) {
    const goalsPath = '/api/v1/workspace/managers/fixture/goals'
    if (path === `${goalsPath}/checkout/checklist-order` && request.method === 'PATCH') {
      const { order } = await request.json() as { order: string[] }
      goal = { ...goal, checklistOrder: order }
      return Response.json({ goal })
    }
    if (path === `${goalsPath}/checkout`) return Response.json({ goal, tasks, routines: [] })
    if (path === goalsPath) return Response.json({ goals: [goal] })
  }
  return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
}

// The phone's bottom bar, as the shell renders it: its Checklist tab opens the goal's checklist sheet (item-0f5839).
const phone = matchMedia('(max-width: 767px)').matches
const index: WorkspaceIndex = { workspaces: [manager], goals: new Map([[manager.id, [goal]]]), routines: new Map(), checklistTasks: new Map(), loading: false, confirmedEmpty: false }
const page = <GoalPage manager={manager} goalId={goal.id} back={{ to: '/ws/fixture', label: 'Back' }} />
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <BrowserRouter>
      <PhoneHistory>
        <NewViewPhoneProvider value={phone}>
          <div className="grid h-dvh grid-rows-[minmax(0,1fr)_auto]">
            <div className="min-h-0">
              <Routes>
                <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
                <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
              </Routes>
            </div>
            {phone ? <NewViewTabBar index={index} onSay={() => {}} /> : null}
          </div>
        </NewViewPhoneProvider>
      </PhoneHistory>
    </BrowserRouter>
  </QueryClientProvider>,
)
