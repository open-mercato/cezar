import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'

import { goalQueryKeys } from '@/api/goals'
import { workspaceQueryKeys } from '@/api/queries'
import { managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import type { GoalSummary, GoalTask } from '@/routes/new-view/goal/goal-data'
import { GoalPage } from '@/routes/new-view/goal/goal-page'
import { NewViewPhoneProvider } from '@/routes/new-view/new-view-shell'
import '@/styles/index.css'

const today = new Date()
today.setHours(0, 0, 0, 0)
const yesterday = new Date(today)
yesterday.setDate(yesterday.getDate() - 1)
const at = today.toISOString()
const before = yesterday.toISOString()
const reorder = new URLSearchParams(location.search).has('reorder')
const manager = managerFixture({ id: 'fixture', name: 'Sample workspace', connectedProjectIds: ['sample'] })
const projectId = 'sample'
const ref = (runId: string) => ({ projectId, runId })
const task = (runId: string, title: string, prNumber: number, lastActivityAt: string): GoalTask => ({
  ...ref(runId), title, prNumber, prStatus: 'merged',
  prUrl: `https://github.com/example/sample/pull/${prNumber}`,
  status: 'done', taskState: 'done', workflow: 'quick-task', createdAt: before, linkedAt: before, lastActivityAt,
  viaItem: true, items: [{ id: 'rollback', title: 'Verify rollback' }],
})
const tasks = [task('fix', 'Guard the rollout', 41, before), task('check', 'Check the rollout', 42, at)]
let goal: GoalSummary = {
  id: 'checkout', managerId: manager.id, title: 'Ship checkout',
  kind: 'once', status: 'active', taskRefs: [], routineRefs: [],
  taskCount: tasks.length, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card', createdAt: before, updatedAt: at,
  checklist: { mine: [
    { id: 'legacy', title: 'Legacy checklist entry', done: true, doneBy: 'user', addedAt: at },
    { id: 'notes', title: 'Write rollout notes', done: true, fixedIn: { at: before } },
    { id: 'rollback', title: 'Verify rollback', done: true, doneBy: 'landed', doneAt: at, task: ref('fix') },
    { id: 'open', title: reorder ? 'Read the onboarding guide' : 'Review onboarding', done: false, ...(reorder ? { task: ref('check') } : {}) },
    ...(reorder ? [
      { id: 'copy', title: 'Check the confirmation copy', done: false },
      { id: 'empty', title: 'Try the empty cart', done: false },
    ] : []),
  ] },
  ...(reorder ? { itemWork: { copy: { state: 'working' }, empty: { state: 'waiting' } } } : {}),
}

const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
client.setQueryData(goalQueryKeys.detail(manager.id, goal.id), { goal, tasks, routines: [] })
client.setQueryData(goalQueryKeys.list(manager.id), { goals: [goal] })
client.setQueryData(goalQueryKeys.messages(manager.id, goal.id), {
  messages: Array.from({ length: 60 }, (_, index) => userMessage(index, `Synthetic checkout transcript message ${index + 1}`)),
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

const page = <GoalPage manager={manager} goalId={goal.id} back={{ to: '/ws/fixture', label: 'Back' }} />
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <BrowserRouter>
      <NewViewPhoneProvider value={matchMedia('(max-width: 767px)').matches}>
        <div className="h-dvh">
          <Routes>
            <Route path="/ws/:workspaceId/goals/:goalId" element={page} />
            <Route path="/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/:view?" element={page} />
          </Routes>
        </div>
      </NewViewPhoneProvider>
    </BrowserRouter>
  </QueryClientProvider>,
)
