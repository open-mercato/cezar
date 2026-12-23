import { useEffect, useState } from 'react'
import type { AutomationDetailResponse, AutomationLogResponse, ManagerSummary, PrepareTryInput, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { goalQueryKeys } from '@/api/goals'
import { queryKeys } from '@/api/queries'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'

import { defineScenarios } from '../../../design/types'
import { useNavigate } from 'react-router'

import { GoalRoutineSidecard, GoalRoutines, goalRoutineHref } from './goal/goal-routines'
import { NewViewPhoneProvider } from './new-view-shell'
import { RoutineSheet } from './routine-detail'
import { routineFromReadModel, type RoutineActions, type WorkspaceRoutines } from './routines-source'

const GOAL = 'dependencies'
const PROJECT = 'widget-kit'
const JOB = { id: 'check-in', name: 'Dependency check-in', prompt: 'Summarise the latest dependency updates.', everyMinutes: 240, enabled: true }
const WORKSPACE = { id: 'sample', name: 'Sample workspace', jobs: [JOB], connectedProjectIds: [PROJECT], pendingActions: 0 } as ManagerSummary
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0, waiting: 0 }
const task: ReadModelRoutine = {
  id: `automation:${PROJECT}:audit`, managerId: WORKSPACE.id, goalId: GOAL, name: 'Dependency audit', enabled: true,
  pausedWithGoal: false, reportMode: 'failure',
  source: { kind: 'automation', projectId: PROJECT, automationId: 'audit', automationKind: 'schedule' },
  trigger: { kind: 'schedule', schedules: [{ type: 'daily', hour: 4, minute: 0 }], label: 'every day at 04:00' },
  target: { kind: 'run-task', projectId: PROJECT, workflow: 'quick-task', prompt: 'Review the dependency findings.' },
  runs: [], week: WEEK,
}
const job: ReadModelRoutine = {
  ...task, id: `job:${JOB.id}`, name: JOB.name, reportMode: 'every',
  source: { kind: 'manager-job', managerId: WORKSPACE.id, jobId: JOB.id },
  trigger: { kind: 'interval', everyMinutes: JOB.everyMinutes, label: 'every 4 hours' },
  target: { kind: 'ask-manager', prompt: JOB.prompt },
  // Each turn says what it cost, the tasks it started included.
  runs: [
    { id: 'turn-2', at: '2026-12-14T08:00:00.000Z', outcome: 'done', summary: 'Two sample updates are waiting; started one task.', tokensUsed: 184_000,
      destination: { kind: 'message', label: 'Posted in “Keep dependencies current”', managerId: WORKSPACE.id, goalId: GOAL, messageId: 'turn-2' } },
    { id: 'turn-1', at: '2026-12-14T04:00:00.000Z', outcome: 'done', summary: 'No new sample updates since the last check.', tokensUsed: 36_000,
      destination: { kind: 'message', label: 'Posted in “Keep dependencies current”', managerId: WORKSPACE.id, goalId: GOAL, messageId: 'turn-1' } },
  ],
  week: { ...WEEK, runs: 2, done: 2 },
}
const failedAt = '2026-12-14T04:00:03.000Z'
const quietAt = '2026-12-13T04:00:02.000Z'
const command = 'bash scripts/audit.sh'
const failure = 'The script failed with exit code 2: sample registry unavailable.'
const script = { ...task, target: { ...task.target, prepareMode: 'script-agent' } } as ReadModelRoutine
const unapproved = { ...script, enabled: false, target: { ...script.target, scriptApprovalRequired: true } } as ReadModelRoutine
// An automation that runs its own steps (a skill) instead of a named workflow.
const STEPS = [{ id: 'review', name: 'Review the findings', skill: 'sample-review' }]
const withSteps = { ...unapproved, target: { ...unapproved.target, steps: STEPS } } as ReadModelRoutine
const history: ReadModelRoutine = {
  ...script,
  runs: [
    { id: 'log:2', at: failedAt, outcome: 'failed', summary: failure, destination: { kind: 'none', label: 'Script' } },
    { id: 'log:1', at: quietAt, outcome: 'nothing', summary: 'Nothing to do: the script printed nothing.', destination: { kind: 'none', label: 'Script' } },
  ],
  week: { ...WEEK, runs: 2, failed: 1, nothing: 1 },
}
const automation: AutomationDetailResponse = { automation: {
  id: 'audit', revision: 1, name: task.name, kind: 'schedule', enabled: true,
  schedule: { type: 'daily', hour: 4, minute: 0 }, task: { prompt: 'Review the dependency findings.' },
  prepare: { run: command, pins: [] }, createdAt: quietAt, updatedAt: quietAt,
} }
const log: AutomationLogResponse = {
  records: [
    { seq: 2, ts: failedAt, automationId: 'audit', revision: 1, result: 'failed', reason: failure, receiptId: 'audit-2',
      script: { verdict: 'failed', exitCode: 2, durationMs: 3000, agentStarted: false, stderrTail: 'Sample registry unavailable.' } },
    { seq: 1, ts: quietAt, automationId: 'audit', revision: 1, result: 'nothing-to-do',
      script: { verdict: 'nothing', exitCode: 0, durationMs: 2000, agentStarted: false } },
  ],
  retryableReceiptIds: ['audit-2'], runs: {},
}
const project = { id: PROJECT, name: 'Widget kit' }
const OTHER = 'gadget-kit'
const otherProject = { id: OTHER, name: 'Gadget kit' }
// Attach and Combine (spec 2026-12-16-multi-project-automations): the same script routine in two projects.
const review = (id: string, projectId: string, goalId: string | null): ReadModelRoutine => ({
  ...task, id: `automation:${projectId}:${id}`, goalId, name: 'Review next ready PR', reportMode: 'failure',
  source: { kind: 'automation', projectId, automationId: id, automationKind: 'schedule' },
  trigger: { kind: 'schedule', schedules: [{ type: 'daily', hour: 9, minute: 0 }], label: 'every day at 09:00' },
  target: { kind: 'run-task', projectId, workflow: 'quick-task', prompt: 'Self-review {{script.json.url}}', prepareMode: 'script-agent', prepareRun: 'bash scripts/next-ready-pr.sh' },
})
const READY_GOAL = { title: 'Review ready PRs', purpose: 'Every ready PR gets a self-review first.' }
const actions: RoutineActions = {
  busy: false, setOn: async () => {}, runNow: async () => {}, remove: async () => {},
  createJob: async () => job.id, createAutomation: async () => task.id, setGoal: async () => {},
  setReport: async () => {}, edit: async () => {}, moveToProject: async () => task.id,
  changeRepos: async () => ({ projects: [] }),
}
// "Its repos": one script checks every repo on the routine's list, each item's task starts in its own repo.
const DOCS = 'docs-site'
const docsProject = { id: DOCS, name: 'Docs site' }
const repoUrls: Record<string, string> = { [PROJECT]: 'https://github.com/acme/widget-kit', [OTHER]: 'https://github.com/acme/gadget-kit', [DOCS]: 'https://github.com/acme/docs-site' }
const acrossRepos = (repos: NonNullable<Extract<ReadModelRoutine['target'], { kind: 'run-task' }>['repos']>, runIn: 'once' | 'each' = 'once'): ReadModelRoutine => {
  const base = review('ready', PROJECT, GOAL)
  return { ...base, name: 'Review my ready PRs', target: { ...base.target, prepareJson: true, projectIds: repos.map((repo) => repo.projectId), repos, reposRunIn: runIn } as ReadModelRoutine['target'] }
}
const oneRepo = (() => { const base = review('ready', PROJECT, GOAL); return { ...base, name: 'Review my ready PRs', target: { ...base.target, prepareJson: true, repos: [{ projectId: PROJECT }] } as ReadModelRoutine['target'] } })()
const twoRepos = acrossRepos([{ projectId: PROJECT }, { projectId: OTHER }])
const threeRepos = acrossRepos([{ projectId: PROJECT }, { projectId: OTHER }, { projectId: DOCS, state: 'joining' }])
const approvalRepos = { ...acrossRepos([{ projectId: PROJECT }, { projectId: OTHER }, { projectId: DOCS, state: 'approval' }], 'each'), enabled: false }
const ownDocsRoutine = { ...review('docs-ready', DOCS, null), name: 'Review my ready PRs' }

function Preview({ selected, editAction = false, demo = 'edit', goal, routines }: { selected?: string; editAction?: boolean; demo?: 'edit' | 'new' | 'preview' | 'log' | 'approval' | 'steps' | 'combine' | 'repos' | 'repos-closed' | 'repos-add'; goal?: { title: string; purpose?: string }; routines?: ReadModelRoutine[] }) {
  const phone = useMediaQuery(PHONE_QUERY)
  const [actionOpen, setActionOpen] = useState(editAction)
  const data: WorkspaceRoutines = {
    routines: (routines ?? [demo === 'log' ? history : demo === 'approval' ? unapproved : demo === 'steps' ? withSteps : script, job]).map(entry => routineFromReadModel(entry, WORKSPACE, new Map([[PROJECT, project.name], [OTHER, otherProject.name], [DOCS, docsProject.name]]))),
    loading: false, automationsOff: false, projects: routines ? [project, otherProject, docsProject] : [project], canEditScripts: true,
  }
  useEffect(() => {
    if (demo === 'edit' || demo === 'approval' || demo === 'steps' || demo === 'repos-closed') return
    const frame = requestAnimationFrame(() => {
      if (demo === 'repos' || demo === 'repos-add') {
        document.querySelector<HTMLButtonElement>('[data-slot="routine-chip-project"]')?.click()
        if (demo === 'repos-add') requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-slot="routine-repo-add"]')?.click())
      } else if (demo === 'combine') {
        document.querySelector<HTMLButtonElement>('[data-slot="goal-routine-combine-hint"]')?.click()
      } else if (demo === 'new') {
        Array.from(document.querySelectorAll<HTMLButtonElement>('[data-slot="routine-sentence"] button'))
          .find(button => button.textContent === 'ask the manager')?.click()
      } else if (demo === 'preview') {
        Array.from(document.querySelectorAll<HTMLButtonElement>('[data-slot="editor-prepare"] button'))
          .find(button => button.textContent === 'Try it')?.click()
      } else {
        document.querySelector<HTMLButtonElement>('[data-slot="routine-runs"] button[aria-label*="exit code 2"]')?.click()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [demo])
  return (
    <NewViewPhoneProvider value={phone}>
        <main className="mx-auto min-h-[720px] max-w-3xl p-4 sm:p-8">
          <h1 className="mb-4 text-xl font-semibold">{goal?.title ?? 'Keep dependencies current'}</h1>
          <GoalRoutines manager={WORKSPACE} goalId={GOAL} {...(goal ? { goal } : {})} />
        </main>
        {selected ? <RoutineSheet workspace={WORKSPACE} data={data} actions={actions} selected={selected} editAction={actionOpen} onCloseAction={() => setActionOpen(false)} goalId={GOAL} attention={null} onOpen={() => {}} onClose={() => {}} onShowOverlap={() => {}} /> : null}
    </NewViewPhoneProvider>
  )
}

const costlyJob: ReadModelRoutine = { ...job, conversion: { status: 'idle', tokensThisWeek: 42_000, tokensPerRun: 7_000, nothingShare: null, signal: null } }

/** The goal page's side card: a routine link opens it in place (`?routine=`), not on the Routines page. */
function SidecardPreview({ action }: { action?: 'optimize' }) {
  const phone = useMediaQuery(PHONE_QUERY)
  const navigate = useNavigate()
  useEffect(() => { void navigate(goalRoutineHref('/ws/sample/goals/dependencies', '', costlyJob.id, action), { replace: true }) }, [navigate, action])
  return (
    <NewViewPhoneProvider value={phone}>
      <main className="mx-auto min-h-[720px] max-w-3xl p-4 sm:p-8">
        <h1 className="mb-4 text-xl font-semibold">Keep dependencies current</h1>
        <GoalRoutines manager={WORKSPACE} goalId={GOAL} />
      </main>
      <GoalRoutineSidecard manager={WORKSPACE} />
    </NewViewPhoneProvider>
  )
}

export default defineScenarios({
  component: 'GoalRoutineEditor',
  tags: ['form', 'list', 'editor'],
  widths: [375, 1280],
  themes: ['dark'],
  api: ({ path, body }, { queryClient }) => {
    if (path === '/automations/audit') return queryClient.getQueryData([PROJECT, 'routine-automation', 'audit']) ?? automation
    if (path === '/automations/audit/script') return { files: [{ path: 'scripts/audit.sh', sha256: 'a'.repeat(64), content: '#!/bin/sh\nprintf "Sample audit complete\\n"\n', changed: false }] }
    if (path === '/automation-log') return queryClient.getQueryData([PROJECT, 'automation-log', 'audit']) ?? log
    if (path === '/automations/prepare/try') {
      const { prepare, prompt } = body as PrepareTryInput
      const stdout = 'Sample helper has one update.'
      const agentStarts = prepare.agentWhen !== 'never'
      return { verdict: 'work', exitCode: 0, durationMs: 1100, agentStarts, timedOut: false, stdout, stderr: '', ...(agentStarts && prompt ? { prompt: `${prompt}\n\n${stdout}` } : {}) }
    }
    if (path === '/automation-log/audit-2/retry') {
      queryClient.setQueryData([PROJECT, 'automation-log', 'audit'], { ...log, retryableReceiptIds: [] })
      return { receiptId: 'audit-2', preparing: true }
    }
    if (path === '/workflows') return { workflows: [{ name: 'quick-task', description: 'Review the findings in a project worktree.', steps: [{ id: 'review', kind: 'agent', name: 'Review findings' }], capabilities: {} }], issues: [] }
    if (path === '/projects') return { projects: [project, otherProject, docsProject].map((entry) => ({ ...entry, repoUrl: repoUrls[entry.id] })) }
    if (path.endsWith('/routines')) return queryClient.getQueryData(goalQueryKeys.routines(WORKSPACE.id)) ?? { routines: [script, job] }
    if (path.endsWith('/goals')) return { goals: [] }
    return undefined
  },
  scenarios: [
    { id: 'goal', label: 'Routines inside a goal', group: 'Goal', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [script, job] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview /> },
    { id: 'sidecard', label: 'A routine opened beside the goal', group: 'Goal', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [script, costlyJob] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <SidecardPreview /> },
    { id: 'sidecard-optimize', label: 'Optimize usage opened beside the goal', group: 'Goal', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [script, costlyJob] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <SidecardPreview action="optimize" /> },
    { id: 'attach', label: 'A routine in no goal that does this goal’s work', group: 'Goal', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [review('web', PROJECT, GOAL), review('api', OTHER, null)] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview goal={READY_GOAL} /> },
    { id: 'combine', label: 'Combine two per-project routines', group: 'Goal', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [review('web', PROJECT, GOAL), review('api', OTHER, GOAL)] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview goal={READY_GOAL} demo="combine" /> },
    { id: 'repos-closed', label: 'A routine across three repos, its repos closed', group: 'Repos', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [threeRepos, ownDocsRoutine] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview selected={threeRepos.id} demo="repos-closed" routines={[threeRepos, ownDocsRoutine]} goal={READY_GOAL} /> },
    { id: 'repos-open', label: '“in 3 repos” opens its repos', group: 'Repos', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [threeRepos] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview selected={threeRepos.id} demo="repos" routines={[threeRepos]} goal={READY_GOAL} /> },
    { id: 'repos-add', label: 'Add a repo that has its own routine', group: 'Repos', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [twoRepos, ownDocsRoutine] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview selected={twoRepos.id} demo="repos-add" routines={[twoRepos, ownDocsRoutine]} goal={READY_GOAL} /> },
    { id: 'repos-single', label: 'A single-repo routine keeps its move picker', group: 'Repos', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [oneRepo] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview selected={oneRepo.id} demo="repos" routines={[oneRepo]} goal={READY_GOAL} /> },
    { id: 'repos-approval', label: 'A repo waits for script approval', group: 'Repos', seed: client => {
      client.setQueryData(goalQueryKeys.routines(WORKSPACE.id), { routines: [approvalRepos] })
      client.setQueryData(queryKeys.health, { capabilities: { localHandoff: true, automations: true } })
    }, render: () => <Preview selected={approvalRepos.id} demo="repos" routines={[approvalRepos]} goal={READY_GOAL} /> },
    { id: 'new', label: 'Choose what a new routine runs', group: 'Editor', render: () => <Preview selected="new" demo="new" /> },
    { id: 'edit', label: 'Edit and preview an existing script', group: 'Editor', seed: client => {
      client.setQueryData([PROJECT, 'routine-automation', 'audit'], automation)
    }, render: () => <Preview key="action-preview" selected={task.id} editAction demo="preview" /> },
    { id: 'manager-job', label: 'A manager check-in', group: 'Editor', render: () => <Preview selected={job.id} /> },
    { id: 'approval', label: 'Review the saved command and pin targets', group: 'Editor', seed: client => {
      client.setQueryData([PROJECT, 'routine-automation', 'audit'], { automation: { ...automation.automation, enabled: false, prepare: { run: command } } })
    }, render: () => <Preview selected={task.id} demo="approval" /> },
    { id: 'approval-steps', label: 'Approve a script whose agent runs a skill step', group: 'Editor', seed: client => {
      client.setQueryData([PROJECT, 'routine-automation', 'audit'], { automation: { ...automation.automation, enabled: false, prepare: { run: command },
        task: { prompt: 'Review the dependency findings.', steps: [{ ...STEPS[0], prompt: '{{task}}' }] } } })
    }, render: () => <Preview selected={task.id} demo="steps" /> },
    { id: 'runs', label: 'Script output and a retryable round', group: 'Runs', seed: client => {
      client.setQueryData([PROJECT, 'routine-automation', 'audit'], automation)
      client.setQueryData([PROJECT, 'automation-log', 'audit'], log)
    }, render: () => <Preview selected={task.id} demo="log" /> },
  ],
})
