import { scheduleSentence, updateManagerInputSchema, type AutomationsResponse, type ManagerJob, type Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'
import { Route, Routes } from 'react-router'

import { goalQueryKeys } from '@/api/goals'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { AutomationEditor } from '@/routes/automations/editor'
import { managerFixture } from '@/routes/manager/manager-fixtures'
import { JobsDialog } from '@/routes/manager/manager-settings'
import { GoalRoutines } from '@/routes/new-view/goal/goal-routines'
import { GoalPanel } from '@/routes/new-view/goal/goal-panel'
import { NewGoalPage } from '@/routes/new-view/new-goal-page'
import { NewViewPhoneProvider, useNewViewPhone } from '@/routes/new-view/new-view-shell'
import { routinesPath } from '@/routes/new-view/paths'
import { RoutinesPage } from '@/routes/new-view/routines-page'
import { RoutineSheet } from '@/routes/new-view/routine-detail'
import { routineFromReadModel, type RoutineActions } from '@/routes/new-view/routines-source'

import { defineScenarios } from '../../design/types'

const noop = () => {}
const done = async () => {}
const jobs = [{
  id: 'check', name: 'Morning check', prompt: 'Summarize the sample queue.', everyMinutes: 1440,
  enabled: true, schedules: [{ type: 'weekdays' as const, hour: 9, minute: 0 }],
}]
const workspace = managerFixture({ name: 'Sample workspace', instructions: '', jobs })
const { schedules: _schedules, ...intervalJob } = jobs[0]!
const goalWorkspace = { ...workspace, jobs: [intervalJob] }
const week = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0, waiting: 0 }
const goalId = 'sample-goal'
const goal = 'Check the sample queue'
const routineData = {
  id: 'job:check', source: { kind: 'manager-job', managerId: workspace.id, jobId: 'check' },
  managerId: workspace.id, goalId: null, name: jobs[0]!.name, enabled: true, pausedWithGoal: false,
  trigger: { kind: 'schedule', schedules: jobs[0]!.schedules, label: 'weekdays at 09:00' },
  target: { kind: 'ask-manager', prompt: jobs[0]!.prompt }, reportMode: 'every', runs: [], week,
} satisfies ReadModelRoutine
const routine = routineFromReadModel(routineData, workspace, new Map())
const goalData = { id: goalId, title: goal, kind: 'ongoing', status: 'active' }
const intervalRoutine = { ...routineData, goalId, trigger: { kind: 'interval', everyMinutes: intervalJob.everyMinutes, label: 'Every day' } } satisfies ReadModelRoutine
const jobKey = ['schedule-surfaces', 'sample-job'] as const
const actions: RoutineActions = {
  busy: false, setOn: done, runNow: done, remove: done, setGoal: done, setReport: done, edit: done,
  createJob: async () => 'job:sample', createAutomation: async () => 'automation:sample:new',
  moveToProject: async () => 'automation:sample:new',
  changeRepos: async () => ({ projects: [] }),
}
const automations: AutomationsResponse = {
  available: true, scheduler: { state: 'idle' }, timeZone: 'Europe/Warsaw', automations: [],
  stats: { runs: 0, failed: 0, agentSeconds: 0, agentRunsAvoided: 0, scriptSeconds: 0 },
}

function GoalSurface() {
  const phone = useNewViewPhone()
  const panel = <GoalPanel tasks={[]} allOpen={false} onToggleAll={noop}
    routines={<GoalRoutines manager={goalWorkspace} goalId={goalId} />}
    className="min-w-0 flex-1" />
  return phone ? (
    <Sheet defaultOpen>
      <SheetContent side="bottom" aria-describedby={undefined} className="h-[46dvh] gap-0 rounded-t-2xl">
        <SheetHeader><SheetTitle>{goal}</SheetTitle></SheetHeader>
        {panel}
      </SheetContent>
    </Sheet>
  ) : (
    <section className="mx-auto flex h-[560px] w-80 flex-col rounded-lg border border-border">
      <h2 className="px-4 py-3 text-lead font-semibold">{goal}</h2>
      {panel}
    </section>
  )
}

export default defineScenarios({
  component: 'ScheduleSurfaces',
  tags: ['form', 'editor'],
  api: ({ path, method, body }, { queryClient }) => {
    const root = `/workspace/managers/${workspace.id}`
    if (path === root && method === 'PATCH') {
      const { jobs: updated } = updateManagerInputSchema.parse(body)
      if (updated?.[0]) queryClient.setQueryData(jobKey, updated[0])
      return { ...goalWorkspace, jobs: updated }
    }
    if (path === `${root}/routines`) {
      const job = queryClient.getQueryData<ManagerJob>(jobKey)
      const schedules = job?.schedules
      const trigger: ReadModelRoutine['trigger'] = schedules
        ? { kind: 'schedule', schedules, ...(job?.timeZone ? { timeZone: job.timeZone } : {}), label: scheduleSentence({ schedules }) }
        : { kind: 'interval', everyMinutes: job?.everyMinutes ?? intervalJob.everyMinutes, label: 'Every day' }
      return { routines: [{ ...routineData, goalId, trigger }] }
    }
    if (path === `${root}/goals`) return { goals: [goalData] }
    if (path === '/projects') return { projects: [] }
    if (path === '/health') return { capabilities: { automations: true } }
  },
  scenarios: [
    { id: 'goal', label: 'Goal routines', group: 'Schedule editors', seed: (client) => {
      client.setQueryData(goalQueryKeys.routines(workspace.id), { routines: [intervalRoutine] })
      client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [goalData] })
    }, render: () => (
      <NewViewPhoneProvider value={matchMedia('(max-width: 640px)').matches}>
        <Routes>
          <Route path={routinesPath(workspace.id)} element={<RoutinesPage workspace={goalWorkspace} />} />
          <Route path="*" element={<GoalSurface />} />
        </Routes>
      </NewViewPhoneProvider>
    ) },
    { id: 'new-goal', label: 'New goal routine', group: 'Schedule editors', render: () => (
      <NewViewPhoneProvider value={matchMedia('(max-width: 640px)').matches}>
        <div className="mx-auto max-w-[640px]"><NewGoalPage workspace={goalWorkspace} /></div>
      </NewViewPhoneProvider>
    ) },
    { id: 'automation', label: 'Automation editor', group: 'Schedule editors', render: () => (
      <AutomationEditor data={automations} initialKind="schedule" onBack={noop} onSaved={noop} />
    ) },
    { id: 'routine', label: 'Routines sheet', group: 'Schedule editors', render: () => (
      <NewViewPhoneProvider value={matchMedia('(max-width: 640px)').matches}>
        <RoutineSheet workspace={workspace} data={{ routines: [routine], projects: [], loading: false, automationsOff: false }}
          actions={actions} selected={routine.id} goalId={null} attention={null} onClose={noop} onOpen={noop} onShowOverlap={noop} />
      </NewViewPhoneProvider>
    ) },
    { id: 'jobs', label: 'Manager jobs', group: 'Schedule editors', render: () => (
      <JobsDialog manager={workspace} open onOpenChange={noop} onSave={done} />
    ) },
  ],
})
