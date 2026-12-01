/**
 * The Routines page's read model (spec 2026-11-26-manager-workspace, IMPLEMENTATION-MAP § 6).
 *
 * A seam on purpose, like `goals-source.ts`: the data-layer branch (`cez/9cf88e49`) owns the
 * routine read model. Until it lands, this file adapts the two things that run on their own today
 * — a manager's jobs and the automations of the workspace's projects — into one `Routine` list.
 * Swapping in the data layer's query is a change to this file only.
 */
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'

import { cez, unwrap } from '@/api/client'
import { onWorkspaceEvent } from '@/api/global-events'
import { managerKeys, updateManager } from '@/api/managers'
import { useHealth, useProjects } from '@/api/queries'
import { triggerLabel } from '@/lib/automation-format'
import type {
  AutomationListEntry,
  AutomationLogResponse,
  AutomationsResponse,
  CreateAutomationInput,
  ManagerJob,
  ManagerSummary,
  RunStatus,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'

import { useWorkspaceGoals } from './goals-source'

// ---- the shape the page reads ------------------------------------------------------------------

/** One run's plain state (prototype `OST`). `nothing` needs an outcome the server does not record yet. */
export type RoutineRunState = 'done' | 'nothing' | 'cancelled' | 'failed' | 'running' | 'queued'

/** Where a run's result went, and how to open it (prototype `runDest`, scenario `run-dest`). */
export interface RunDestination {
  label: string
  /** An in-app link (a task, the workspace chat) … */
  to?: string
  /** … or a GitHub page. */
  href?: string
  openLabel?: string
}

export interface RoutineRun {
  id: string
  at: string
  state: RoutineRunState
  text: string
  /** A plain reason, for failed and cancelled runs. */
  why?: string
  dest: RunDestination
}

/** How a run reports: after every run, only on failure, or never (prototype `JREP`). */
export type RoutineReport = 'every' | 'fail' | 'silent'

export type RoutineSource =
  | { kind: 'job'; managerId: string; job: ManagerJob }
  | { kind: 'automation'; projectId: string; projectName: string; automation: AutomationListEntry }

export interface Routine {
  /** `job:<jobId>` or `auto:<projectId>:<automationId>`, stable across reads. */
  id: string
  title: string
  source: RoutineSource
  /** The goal it serves; null = the workspace itself. Always null until the data layer links them. */
  goalId: string | null
  on: boolean
  /** Created and never turned on: it waits for the user's yes [routine-approval]. */
  pending: boolean
  /** The sentence's three parts: when → what → how it reports. */
  when: string
  what: { kind: 'ask'; prompt: string } | { kind: 'task'; workflow: string; project: string; skill?: string; prompt: string }
  report: RoutineReport
  /** Where it reports when it is not this workspace's chat (an automation linked to another manager). */
  reportsElsewhere?: string
  /** The schedule or the GitHub events cezar listens to, verbatim. */
  raw: string
  nextRunAt?: string
  /** Launches in the last 7 days, when the source counts them. */
  runs7d?: number
  /** Newest first. Jobs keep no history today: at most their last run. */
  runs: RoutineRun[]
  /** The poll itself is failing (GitHub unreachable, rate limited): no run could even start. */
  checkProblem?: string
  canRunNow: boolean
}

export interface WorkspaceRoutines {
  routines: Routine[]
  loading: boolean
  /** Automations are off on this cockpit: only manager jobs show. */
  automationsOff: boolean
  /** The projects a new automation may go to. */
  projects: Array<{ id: string; name: string }>
}

// ---- project-scoped reads that name their project (the shared client follows the open project) --

const param = (projectId: string) => ({ projectId })

async function projectAutomations(projectId: string, signal?: AbortSignal): Promise<AutomationsResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].automations.$get({ param: param(projectId) }, { init: { signal } }), '/automations')
}

async function projectAutomationLog(projectId: string, signal?: AbortSignal): Promise<AutomationLogResponse> {
  return unwrap(await cez.api.v1.p[':projectId']['automation-log'].$get({ param: param(projectId), query: {} }, { init: { signal } }), '/automation-log')
}

export async function projectWorkflows(projectId: string, signal?: AbortSignal): Promise<WorkflowsResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].workflows.$get({ param: param(projectId) }, { init: { signal } }), '/workflows')
}

const routineKeys = {
  automations: (projectId: string) => ['new-view', 'routines', projectId, 'automations'] as const,
  log: (projectId: string) => ['new-view', 'routines', projectId, 'log'] as const,
  workflows: (projectId: string) => ['new-view', 'routines', projectId, 'workflows'] as const,
}
export { routineKeys }

// ---- adapters ----------------------------------------------------------------------------------

function runState(status: RunStatus): RoutineRunState {
  switch (status) {
    case 'queued': return 'queued'
    case 'running': case 'waiting': return 'running'
    case 'failed': return 'failed'
    case 'cancelled': return 'cancelled'
    default: return 'done'
  }
}

const RUN_TEXT: Record<RoutineRunState, string> = {
  done: 'Did something',
  nothing: 'Nothing to do',
  cancelled: 'Cancelled',
  failed: 'Failed',
  running: 'Running',
  queued: 'Queued',
}

function automationReport(automation: AutomationListEntry, workspaceId: string): { report: RoutineReport; elsewhere?: string } {
  const report = automation.report
  if (!report || report.mode === 'none') return { report: 'silent' }
  const mode: RoutineReport = report.mode === 'post-result' ? 'every' : 'fail'
  return report.managerId === workspaceId ? { report: mode } : { report: mode, elsewhere: report.managerId }
}

/** Where one automation run's result went: its task, the GitHub item it worked on, and whether the chat got it. */
function automationDest(projectId: string, report: RoutineReport, state: RoutineRunState, workspaceId: string, runId?: string, githubUrl?: string, githubNumber?: number): RunDestination {
  const task = runId ? `/p/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(runId)}` : undefined
  const item = githubNumber ? ` · #${githubNumber}` : ''
  const posted = state !== 'cancelled' && state !== 'queued' && state !== 'running' && (report === 'every' || (report === 'fail' && state === 'failed'))
  const label = state === 'queued' || state === 'running'
    ? `Its task${item}`
    : state === 'cancelled'
      ? `Nothing posted${item}`
      : posted
        ? `Posted in the workspace chat${item}`
        : report === 'silent' ? `Not posted · silent${item}` : `Not posted · reports only failures${item}`
  if (task) return { label, to: task, openLabel: 'Open its task' }
  if (githubUrl) return { label, href: githubUrl, openLabel: `Open #${githubNumber ?? ''} on GitHub` }
  if (posted) return { label, to: `/manager/${encodeURIComponent(workspaceId)}`, openLabel: 'Open the workspace chat' }
  return { label }
}

function automationRuns(projectId: string, automation: AutomationListEntry, log: AutomationLogResponse | undefined, report: RoutineReport, workspaceId: string): RoutineRun[] {
  if (!log) {
    const last = automation.lastRun
    if (!last) return []
    const state = runState(last.status)
    return [{ id: last.runId, at: last.ts, state, text: RUN_TEXT[state], dest: automationDest(projectId, report, state, workspaceId, last.runId) }]
  }
  const out: RoutineRun[] = []
  for (const record of log.records) {
    if (record.automationId !== automation.id) continue
    // Polls that found nothing, baselines and previews are bookkeeping, not runs.
    if (record.result === 'launched' || record.result === 'manual' || record.result === 'catch-up') {
      const run = record.runId ? log.runs[record.runId] : undefined
      const state = run ? runState(run.status) : 'done'
      const title = run?.title ?? record.githubTitle ?? record.trackerTitle
      out.push({
        id: `${record.seq}`,
        at: record.ts,
        state,
        text: title ? `${RUN_TEXT[state]}: ${title}` : RUN_TEXT[state],
        dest: automationDest(projectId, report, state, workspaceId, record.runId, record.githubUrl ?? record.trackerUrl, record.githubNumber),
      })
    } else if (record.result === 'failed' || record.result === 'error') {
      out.push({ id: `${record.seq}`, at: record.ts, state: 'failed', text: 'Could not start', why: record.reason ?? 'The launch failed.', dest: { label: 'Nothing started' } })
    } else if (record.result === 'skipped') {
      out.push({ id: `${record.seq}`, at: record.ts, state: 'cancelled', text: 'Skipped', why: record.reason ?? 'An occurrence was skipped.', dest: { label: 'Nothing started' } })
    }
  }
  return out
}

function checkProblemOf(automation: AutomationListEntry): string | undefined {
  const failures = automation.state?.consecutiveFailures ?? 0
  if (failures < 2) return undefined
  const reason = automation.latestLog?.reason
  return `Its last ${failures} checks failed${reason ? `: ${reason}` : ''}. No run could start.`
}

function fromAutomation(projectId: string, projectName: string, automation: AutomationListEntry, log: AutomationLogResponse | undefined, workspaceId: string): Routine {
  const { report, elsewhere } = automationReport(automation, workspaceId)
  const workflow = automation.task.workflow ?? 'quick-task'
  const neverOn = !automation.enabled && !automation.state?.baselineAt && !automation.lastRun && automation.runs7d === 0
  return {
    id: `auto:${projectId}:${automation.id}`,
    title: automation.name,
    source: { kind: 'automation', projectId, projectName, automation },
    goalId: null,
    on: automation.enabled,
    pending: neverOn,
    when: whenOfAutomation(automation),
    what: { kind: 'task', workflow, project: projectName, prompt: automation.task.prompt },
    report,
    ...(elsewhere ? { reportsElsewhere: elsewhere } : {}),
    raw: triggerLabel(automation),
    ...(automation.nextRunAt ? { nextRunAt: automation.nextRunAt } : {}),
    runs7d: automation.runs7d,
    runs: automationRuns(projectId, automation, log, report, workspaceId),
    ...(automation.enabled && checkProblemOf(automation) ? { checkProblem: checkProblemOf(automation) } : {}),
    canRunNow: automation.kind === 'schedule',
  }
}

const EVENT_WORDS: Record<string, string> = {
  'pull_request.opened': 'a pull request opens',
  'pull_request.review_requested': 'someone asks for a review',
  'pull_request.rereview_requested': 'someone asks for a review again',
  'pull_request.labeled': 'a pull request gets a label',
  'issues.opened': 'an issue opens',
  'issues.labeled': 'an issue gets a label',
}

function whenOfAutomation(automation: AutomationListEntry): string {
  if (automation.kind === 'schedule') {
    const label = triggerLabel(automation)
    return label.charAt(0).toUpperCase() + label.slice(1)
  }
  if (automation.kind === 'tracker') return `When the tracker reports a change`
  const events = automation.events ?? []
  const author = automation.filters?.authors?.join(', ')
  const first = events[0]
  const words = first ? EVENT_WORDS[first] ?? first : 'GitHub changes'
  return `When ${words}${events.length > 1 ? ` (+${events.length - 1})` : ''}${author ? ` by ${author}` : ''}`
}

export function everyText(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'Every day' : `Every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`
  return `Every ${minutes} minutes`
}

function fromJob(manager: ManagerSummary, job: ManagerJob): Routine {
  const runs: RoutineRun[] = job.lastRunAt
    ? [{ id: `${job.id}-last`, at: job.lastRunAt, state: 'done', text: 'Answered in the workspace chat', dest: { label: 'Posted in the workspace chat', to: `/manager/${encodeURIComponent(manager.id)}`, openLabel: 'Open the workspace chat' } }]
    : []
  return {
    id: `job:${job.id}`,
    title: job.name,
    source: { kind: 'job', managerId: manager.id, job },
    goalId: null,
    on: job.enabled && !manager.inactive,
    pending: !job.enabled && !job.lastRunAt,
    when: everyText(job.everyMinutes),
    what: { kind: 'ask', prompt: job.prompt },
    report: 'every',
    raw: `every ${job.everyMinutes} min`,
    runs,
    canRunNow: false,
  }
}

// ---- the hook ----------------------------------------------------------------------------------

export function useWorkspaceRoutines(workspace: ManagerSummary): WorkspaceRoutines {
  const health = useHealth()
  const automationsOff = health.data !== undefined && health.data.capabilities?.automations !== true
  const projectsQuery = useProjects()
  const projectIds = workspace.connectedProjectIds
  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const project of projectsQuery.data?.projects ?? []) map.set(project.id, project.name)
    return map
  }, [projectsQuery.data])
  const enabled = health.data !== undefined && !automationsOff
  const automations = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: routineKeys.automations(projectId),
      queryFn: ({ signal }: { signal: AbortSignal }) => projectAutomations(projectId, signal),
      enabled,
    })),
  })
  const logs = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: routineKeys.log(projectId),
      queryFn: ({ signal }: { signal: AbortSignal }) => projectAutomationLog(projectId, signal),
      enabled,
    })),
  })
  const queryClient = useQueryClient()
  useEffect(() => onWorkspaceEvent((name, payload) => {
    if (name !== 'automation-change') return
    const project = (payload as { project?: unknown }).project
    if (typeof project !== 'string' || !projectIds.includes(project)) return
    void queryClient.invalidateQueries({ queryKey: routineKeys.automations(project) })
    void queryClient.invalidateQueries({ queryKey: routineKeys.log(project) })
  }), [projectIds, queryClient])

  const { goals } = useWorkspaceGoals(workspace.id)
  const routines = useMemo(() => {
    const list: Routine[] = workspace.jobs.map((job) => fromJob(workspace, job))
    projectIds.forEach((projectId, index) => {
      const data = automations[index]?.data
      if (!data) return
      const log = logs[index]?.data
      for (const automation of data.automations) list.push(fromAutomation(projectId, names.get(projectId) ?? projectId, automation, log, workspace.id))
    })
    // A goal id the workspace no longer has falls back to the workspace itself.
    const known = new Set(goals.map((goal) => goal.id))
    return list.map((routine) => (routine.goalId && !known.has(routine.goalId) ? { ...routine, goalId: null } : routine))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `useQueries` arrays are new every render; their data is the dependency.
  }, [workspace, projectIds, names, goals, ...automations.map((q) => q.data), ...logs.map((q) => q.data)])

  return {
    routines,
    loading: enabled && automations.some((q) => q.isPending),
    automationsOff,
    projects: projectIds.map((id) => ({ id, name: names.get(id) ?? id })),
  }
}

// ---- writes ------------------------------------------------------------------------------------

export interface RoutineActions {
  setOn: (routine: Routine, on: boolean) => Promise<void>
  runNow: (routine: Routine) => Promise<void>
  remove: (routine: Routine) => Promise<void>
  createJob: (input: { name: string; prompt: string; everyMinutes: number }) => Promise<string>
  createAutomation: (projectId: string, input: CreateAutomationInput) => Promise<string>
  busy: boolean
}

export function useRoutineActions(workspace: ManagerSummary): RoutineActions {
  const queryClient = useQueryClient()
  const refresh = async (routine?: Routine | { projectId: string }) => {
    const projectId = routine && 'source' in routine ? (routine.source.kind === 'automation' ? routine.source.projectId : null) : routine?.projectId ?? null
    if (projectId) {
      await queryClient.invalidateQueries({ queryKey: routineKeys.automations(projectId) })
      await queryClient.invalidateQueries({ queryKey: routineKeys.log(projectId) })
    }
    await queryClient.invalidateQueries({ queryKey: managerKeys.all })
  }
  const saveJobs = (jobs: ManagerJob[]) =>
    updateManager(workspace.id, { jobs: jobs.map(({ lastRunAt: _last, ...job }) => job) })

  const mutation = useMutation({
    mutationFn: async (work: () => Promise<unknown>) => work(),
  })
  const run = <T,>(work: () => Promise<T>) => mutation.mutateAsync(work) as Promise<T>

  return {
    busy: mutation.isPending,
    setOn: (routine, on) => run(async () => {
      if (routine.source.kind === 'job') {
        const id = routine.source.job.id
        await saveJobs(workspace.jobs.map((job) => (job.id === id ? { ...job, enabled: on } : job)))
      } else {
        const { projectId, automation } = routine.source
        const p = { projectId, id: encodeURIComponent(automation.id) }
        await unwrap(on ? await cez.api.v1.p[':projectId'].automations[':id'].enable.$post({ param: p }) : await cez.api.v1.p[':projectId'].automations[':id'].pause.$post({ param: p }), '/automations/:id')
      }
      await refresh(routine)
    }),
    runNow: (routine) => run(async () => {
      if (routine.source.kind !== 'automation') return
      const { projectId, automation } = routine.source
      await unwrap(await cez.api.v1.p[':projectId'].automations[':id'].run.$post({ param: { projectId, id: encodeURIComponent(automation.id) }, query: {} }), '/automations/:id/run')
      await refresh(routine)
    }),
    remove: (routine) => run(async () => {
      if (routine.source.kind === 'job') {
        const id = routine.source.job.id
        await saveJobs(workspace.jobs.filter((job) => job.id !== id))
      } else {
        const { projectId, automation } = routine.source
        const res = await cez.api.v1.p[':projectId'].automations[':id'].$delete({ param: { projectId, id: encodeURIComponent(automation.id) }, query: { expectedRevision: String(automation.revision) } })
        if (!res.ok) await unwrap(res, '/automations/:id')
      }
      await refresh(routine)
    }),
    createJob: (input) => run(async () => {
      const id = `job-${Date.now().toString(36)}`
      await saveJobs([...workspace.jobs, { id, name: input.name, prompt: input.prompt, everyMinutes: input.everyMinutes, enabled: false }])
      await refresh()
      return `job:${id}`
    }),
    createAutomation: (projectId, input) => run(async () => {
      const created = await unwrap(await cez.api.v1.p[':projectId'].automations.$post({ param: { projectId }, json: input }), '/automations')
      await refresh({ projectId })
      return `auto:${projectId}:${created.automation.id}`
    }),
  }
}

export { projectAutomations }
