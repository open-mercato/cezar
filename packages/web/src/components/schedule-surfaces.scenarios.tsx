import type { AutomationsResponse, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { AutomationEditor } from '@/routes/automations/editor'
import { managerFixture } from '@/routes/manager/manager-fixtures'
import { JobsDialog } from '@/routes/manager/manager-settings'
import { NewViewPhoneProvider } from '@/routes/new-view/new-view-shell'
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
const week = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 }
const routine = routineFromReadModel({
  id: 'job:check', source: { kind: 'manager-job', managerId: workspace.id, jobId: 'check' },
  managerId: workspace.id, goalId: null, name: jobs[0]!.name, enabled: true, pausedWithGoal: false,
  trigger: { kind: 'schedule', schedules: jobs[0]!.schedules, label: 'weekdays at 09:00' },
  target: { kind: 'ask-manager', prompt: jobs[0]!.prompt }, reportMode: 'every', runs: [], week,
} satisfies ReadModelRoutine, workspace, new Map())
const actions: RoutineActions = {
  busy: false, setOn: done, runNow: done, remove: done, setGoal: done, setReport: done, edit: done,
  createJob: async () => 'job:sample', createAutomation: async () => 'automation:sample:new',
  moveToProject: async () => 'automation:sample:new',
}
const automations: AutomationsResponse = {
  available: true, scheduler: { state: 'idle' }, timeZone: 'Europe/Warsaw', automations: [],
  stats: { runs: 0, failed: 0, agentSeconds: 0, agentRunsAvoided: 0, scriptSeconds: 0 },
}

export default defineScenarios({
  component: 'ScheduleSurfaces',
  tags: ['form', 'editor'],
  scenarios: [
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
