/**
 * The Routines page's view of a workspace's routines (spec 2026-11-26-manager-workspace,
 * IMPLEMENTATION-MAP § 6), read from the data layer's routine read model
 * (`GET /workspace/managers/:id/routines`, `contract/routines.ts`): manager jobs and the
 * automations of the workspace's projects, with runs, outcomes and destinations. This file maps
 * that model to what the page renders and owns the writes, which still go to the jobs and
 * automations routes the read model is built over.
 */
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef } from 'react'

import { cez, runManagerJobNow, unwrap } from '@/api/client'
import { changeRoutineRepos, goalQueryKeys, linkRoutineToGoal, unlinkRoutineFromGoal, useWorkspaceRoutines as useRoutineReadModel } from '@/api/goals'
import { onWorkspaceEvent } from '@/api/global-events'
import { managerKeys, updateManager } from '@/api/managers'
import { useHealth, useProjects } from '@/api/queries'
import { inlineReferenceText } from '@/lib/managers'
import { fromDefinition, pickSource, toBody, type EditorDraft } from '@/routes/automations/editor-draft'
import type {
  AutomationConvertStartInput,
  AutomationConvertStartResponse,
  AutomationEnableInput,
  AutomationKind,
  AutomationDetailResponse,
  AutomationProposalApplyInput,
  AutomationProposalResponse,
  CreateAutomationInput,
  ManagerJob,
  ManagerSummary,
  PrepareInput,
  AutomationProposalScriptResponse,
  PrepareTryInput,
  PrepareTryResponse,
  QueueWaitReason,
  Routine as ReadModelRoutine,
  RoutineConversionSummary,
  RoutineResult,
  RoutineReposResponse,
  RoutineRunDestination,
  RoutinesResponse,
  WorkflowsResponse,
} from '@open-mercato/cezar-api-client'

import { goalPath, newViewTaskPath, workspaceChatPath } from './paths'
import { scheduleOf, schedulesOf, whenOf, type When } from './routines-model'
import { fallbackEveryMinutes } from '@/lib/schedule-builder'

// ---- the shape the page reads ------------------------------------------------------------------

/** One run's plain state (prototype `OST`). */
export type RoutineRunState = 'done' | 'nothing' | 'cancelled' | 'failed' | 'running' | 'queued' | 'waiting'

/** Where a run's result went, and how to open it (prototype `runDest`, scenario `run-dest`). */
export interface RunDestination {
  label: string
  /** An in-app link (a task, a chat) … */
  to?: string
  /** … or a GitHub page. */
  href?: string
  openLabel?: string
  /** A pull request or issue by number: drawn as cezar's reference chip, not its label. */
  reference?: RunReference
  /** A chat message it posted: the goal thread already shows that message. */
  messageId?: string
  /** The task it started. */
  task?: { projectId: string; runId: string }
  /** What else the run produced or referenced (a pull request a task opened, its chat report). */
  extra?: Array<{ label: string; to?: string; href?: string; openLabel?: string; reference?: RunReference; messageId?: string; task?: { projectId: string; runId: string } }>
}

export interface RunReference {
  kind: 'PR' | 'Issue'
  number: number
  projectId?: string
  url?: string
}

export interface RoutineRun {
  id: string
  at: string
  state: RoutineRunState
  text: string
  /** The summary as the run wrote it, `[[pr:…]]` markers and `#12`s included. */
  said?: string
  /** A plain reason, for failed and cancelled runs. */
  why?: string
  dest: RunDestination
  /** A re-read of an item a run already handled: quiet, and listed once per item. */
  handled?: boolean
  /** Started by hand (Run now), not by its schedule or events. */
  manual?: boolean
  /** When its task finished: the goal thread's run row says how long it took. */
  finishedAt?: string
  /** What a finished task run came to; `text` is then the task's title. */
  result?: string
  /** The schedule fire that launched it: runs sharing one were one fire. */
  fire?: string
  retryReceiptId?: string
  /** Why a queued run's task has not started yet. */
  queueWaitReason?: QueueWaitReason
  /** Tokens it used, the tasks a job turn started included. */
  tokens?: number
  /** A waiting run: `you` only while a card asks the user about its task; else its manager has it. */
  waitingOn?: 'manager' | 'you'
}

/** How a run reports: after every run, only on failure, or never (prototype `JREP`). */
export type RoutineReport = 'every' | 'fail' | 'silent'

export type RoutineSource =
  | { kind: 'job'; managerId: string; job: ManagerJob }
  | { kind: 'automation'; projectId: string; projectName: string; automationId: string; automationKind: AutomationKind }

/** An automation's inline step (no workflow name), as the read model lists it. */
export type RoutineStep = NonNullable<Extract<ReadModelRoutine['target'], { kind: 'run-task' }>['steps']>[number]

/** One repo on a script routine's list: `joining` starts from the next round, `approval` waits for its script approval. */
export interface RoutineRepo { projectId: string; state?: 'joining' | 'approval' }

export interface Routine {
  /** The read model's id: `job:<jobId>` or `automation:<projectId>:<automationId>`. */
  id: string
  title: string
  source: RoutineSource
  /** The goal it serves; null = the workspace itself. */
  goalId: string | null
  /** Set while a move to `goalId` is saving: the row shows it and offers no second move. */
  goalMove?: { goalId: string | null }
  on: boolean
  /** Paused because its goal is done; reopening the goal offers to resume it. */
  pausedWithGoal: boolean
  /** Created and never turned on: it waits for the user's yes [routine-approval]. */
  pending: boolean
  /** The sentence's three parts: when → what → how it reports. */
  when: string
  what: { kind: 'ask'; prompt: string } | { kind: 'task'; workflow: string; project: string; prompt: string; prepareMode?: 'script' | 'script-agent'; steps?: RoutineStep[] }
  report: RoutineReport
  /** The "when" as the sheet's picker reads it; `null` when it is not one pickable schedule. */
  whenValue: When | null
  /** The schedule or the events cezar listens to, verbatim. */
  raw: string
  triggerKind: ReadModelRoutine['trigger']['kind']
  nextRunAt?: string
  /** Runs in the last 7 days. */
  runs7d: number
  /** The read model's tallies over every run of the week; `runs` holds only the newest few. */
  week?: { done: number; nothing: number; cancelled: number; failed: number }
  results?: RoutineResult[]
  /** Newest first. */
  runs: RoutineRun[]
  canRunNow: boolean
  /** A routine across projects (spec 2026-12-16-multi-project-automations): every project it covers. */
  projectIds?: string[]
  /** A script routine that prints items: the repos its script checks, home first, with each one's state. */
  repos?: RoutineRepo[]
  /** `once`: one script run checks every repo; `each`: Combine's routine runs the script in each repo. */
  reposRunIn?: 'once' | 'each'
  /** The script it runs, so Combine can offer routines that run the same one. */
  prepareRun?: string
  /** Its script prints JSON items, so Combine may keep it. */
  prepareJson?: boolean
  /** Paused because Combine folded it into this routine (its id). */
  replacedBy?: string
  /** When the automation was created: Combine's "Delete the originals" lasts 30 days. */
  createdAt?: string
  /** Cost metrics, savings signal, and conversion/proposal state. */
  conversion?: RoutineConversionSummary
}

/**
 * An automation that left a goal (deleted, or moved to another project or goal): its runs from
 * while it served the goal stay in the goal's thread, with the project each one ran in.
 */
export interface PastRoutine {
  id: string
  title: string
  goalId: string
  projectId: string
  projectName: string
  runs: RoutineRun[]
}

export interface WorkspaceRoutines {
  routines: Routine[]
  /** Automations that left a goal, with their runs there. */
  pastRoutines?: PastRoutine[]
  loading: boolean
  /** Automations are off on this cockpit: only manager jobs show, and none can be added. */
  automationsOff: boolean
  canEditScripts?: boolean
  /** The projects a new automation may go to. */
  projects: Array<{ id: string; name: string }>
  /** The read model failed: the page says so instead of drawing an empty workspace. */
  error?: Error | null
  refetch?: () => void
}

// ---- project-scoped reads that name their project (the shared client follows the open project) --

export async function projectWorkflows(projectId: string, signal?: AbortSignal): Promise<WorkflowsResponse> {
  return unwrap(await cez.api.v1.p[':projectId'].workflows.$get({ param: { projectId } }, { init: { signal } }), '/workflows')
}

export const routineKeys = {
  workflows: (projectId: string) => ['new-view', 'routines', projectId, 'workflows'] as const,
  automation: (projectId: string, id: string) => [projectId, 'routine-automation', id] as const,
  proposal: (projectId: string, id: string) => [projectId, 'routine-proposal', id] as const,
}

export async function fetchAutomationProposal(projectId: string, automationId: string, signal?: AbortSignal): Promise<AutomationProposalResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].proposal.$get({ param: { projectId, id: automationId } }, { init: { signal } }),
    '/automations/:id/proposal',
  )
}

export async function startAutomationConvert(projectId: string, automationId: string, input: AutomationConvertStartInput = {}): Promise<AutomationConvertStartResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].convert.$post({ param: { projectId, id: automationId }, json: input }),
    '/automations/:id/convert',
  )
}

/** A queued converter: re-routed onto a listed account with capacity and started now. */
export async function startConverterNow(projectId: string, automationId: string) {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].convert['start-now'].$post({ param: { projectId, id: automationId } }),
    '/automations/:id/convert/start-now',
  )
}

export async function applyAutomationProposal(projectId: string, automationId: string, input: AutomationProposalApplyInput = {}) {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].proposal.apply.$post({ param: { projectId, id: automationId }, json: input }),
    '/automations/:id/proposal/apply',
  )
}

export async function discardAutomationProposal(projectId: string, automationId: string) {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].proposal.$delete({ param: { projectId, id: automationId } }),
    '/automations/:id/proposal',
  )
}

export async function revertAutomationConversion(projectId: string, automationId: string) {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].revert.$post({ param: { projectId, id: automationId } }),
    '/automations/:id/revert',
  )
}

export async function dismissConversionSuggestion(projectId: string, automationId: string) {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].conversion['dismiss-suggestion'].$post({ param: { projectId, id: automationId } }),
    '/automations/:id/conversion/dismiss-suggestion',
  )
}

export async function tryPrepareReplay(projectId: string, input: PrepareTryInput): Promise<PrepareTryResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations.prepare.try.$post({ param: { projectId }, json: input }),
    '/automations/prepare/try',
  )
}

/** The files a proposal's script runs and where a try runs it (local cockpit only). */
export async function getProposalScript(projectId: string, automationId: string): Promise<AutomationProposalScriptResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].proposal.script.$get({ param: { projectId, id: automationId } }),
    '/automations/:id/proposal/script',
  )
}

/** Runs a proposal's script once, pinned to the `version` the user read; no agent starts. */
export async function tryProposalScript(projectId: string, automationId: string, input: { replay: boolean; version: string }): Promise<PrepareTryResponse> {
  return unwrap(
    await cez.api.v1.p[':projectId'].automations[':id'].proposal.try.$post({ param: { projectId, id: automationId }, json: { version: input.version, ...(input.replay ? { replay: true } : {}) } }),
    '/automations/:id/proposal/try',
  )
}

// ---- adapter -----------------------------------------------------------------------------------

const RUN_TEXT: Record<RoutineRunState, string> = {
  done: 'Did something',
  nothing: 'Nothing to do',
  cancelled: 'Cancelled',
  failed: 'Failed',
  running: 'Running',
  queued: 'Queued',
  waiting: 'With manager',
}

const REPORT: Record<ReadModelRoutine['reportMode'], RoutineReport> = { every: 'every', failure: 'fail', silent: 'silent' }
export const REPORT_MODE = { every: 'post-result', fail: 'notify-on-failure', silent: 'none' } as const satisfies Record<RoutineReport, string>


/** A read-model link → somewhere the cockpit can open. */
function linkOf(ref: { kind: string; managerId?: string; goalId?: string; projectId?: string; runId?: string; url?: string; number?: number }, workspaceId: string): { to?: string; href?: string; openLabel?: string } {
  if (ref.kind === 'task' && ref.projectId && ref.runId) return { to: newViewTaskPath(ref.projectId, ref.runId), openLabel: 'Open its task' }
  if ((ref.kind === 'pr' || ref.kind === 'issue') && ref.url) return { href: ref.url, openLabel: 'Open it on GitHub' }
  if (ref.kind === 'message') {
    const managerId = ref.managerId ?? workspaceId
    return ref.goalId ? { to: goalPath(managerId, ref.goalId), openLabel: 'Open it in its goal' } : { to: workspaceChatPath(managerId), openLabel: 'Open it in the workspace chat' }
  }
  return {}
}

/** A numbered pull request or issue (`#212`, not a tracker key like `ENG-12`). */
function referenceOf(ref: { kind: string; number?: number; projectId?: string; url?: string }): { reference: RunReference } | Record<string, never> {
  if ((ref.kind !== 'pr' && ref.kind !== 'issue') || !ref.number) return {}
  return { reference: { kind: ref.kind === 'pr' ? 'PR' : 'Issue', number: ref.number, ...(ref.projectId ? { projectId: ref.projectId } : {}), ...(ref.url ? { url: ref.url } : {}) } }
}

/** The message or task a destination names, by id. */
function idsOf(ref: { kind: string; messageId?: string; projectId?: string; runId?: string }): Pick<RunDestination, 'messageId' | 'task'> {
  if (ref.kind === 'message' && ref.messageId) return { messageId: ref.messageId }
  if (ref.kind === 'task' && ref.projectId && ref.runId) return { task: { projectId: ref.projectId, runId: ref.runId } }
  return {}
}

function destOf(destination: RoutineRunDestination, workspaceId: string): RunDestination {
  return {
    label: destination.label,
    ...linkOf(destination, workspaceId),
    ...referenceOf(destination),
    ...idsOf(destination),
    ...(destination.refs?.length ? { extra: destination.refs.map((ref) => ({ label: ref.label, ...linkOf(ref, workspaceId), ...referenceOf(ref), ...idsOf(ref) })) } : {}),
  }
}

function sourceOf(routine: ReadModelRoutine, workspace: ManagerSummary, projectNames: ReadonlyMap<string, string>): RoutineSource {
  const from = routine.source
  if (from.kind === 'automation') {
    return { kind: 'automation', projectId: from.projectId, projectName: projectNames.get(from.projectId) ?? from.projectId, automationId: from.automationId, automationKind: from.automationKind }
  }
  const job = workspace.jobs.find((candidate) => candidate.id === from.jobId) ?? {
    id: from.jobId,
    name: routine.name,
    prompt: routine.target.kind === 'ask-manager' ? routine.target.prompt : '',
    everyMinutes: routine.trigger.kind === 'interval' ? routine.trigger.everyMinutes : 60,
    enabled: routine.enabled,
  }
  return { kind: 'job', managerId: from.managerId, job }
}

/** Exported for tests: the read model's routine as the page reads it. */
export function routineFromReadModel(routine: ReadModelRoutine, workspace: ManagerSummary, projectNames: ReadonlyMap<string, string>): Routine {
  const source = sourceOf(routine, workspace, projectNames)
  const target = routine.target
  const label = routine.trigger.label
  const raw = routine.trigger.kind === 'github-event' || routine.trigger.kind === 'tracker-event' ? routine.trigger.events.join(', ') : label
  return {
    id: routine.id,
    title: routine.name,
    source,
    goalId: routine.goalId,
    on: routine.enabled && !(source.kind === 'job' && workspace.inactive),
    pausedWithGoal: routine.pausedWithGoal,
    // A job's `lastRunAt` is also the engine's due-time baseline, stamped when the job is saved: only runs count.
    pending: !routine.enabled && routine.runs.length === 0 && !routine.pausedWithGoal && (source.kind === 'job' || !routine.lastRunAt),
    when: label.charAt(0).toUpperCase() + label.slice(1),
    what: target.kind === 'ask-manager'
      ? { kind: 'ask', prompt: target.prompt }
      : { kind: 'task', workflow: target.workflow, project: (target.projectIds?.length ? target.projectIds : [target.projectId]).map((id) => projectNames.get(id) ?? id).join(', '), prompt: target.prompt,
          ...(target.prepareMode ? { prepareMode: target.prepareMode } : {}), ...(target.steps?.length ? { steps: target.steps } : {}) },
    report: REPORT[routine.reportMode],
    whenValue: whenValueOf(routine.trigger),
    raw,
    triggerKind: routine.trigger.kind,
    ...(routine.nextRunAt ? { nextRunAt: routine.nextRunAt } : {}),
    runs7d: routine.week.runs,
    week: { done: routine.week.done, nothing: routine.week.nothing, cancelled: routine.week.cancelled, failed: routine.week.failed },
    ...(routine.week.results?.length ? { results: routine.week.results } : {}),
    runs: routine.runs.map((run) => runOf(run, workspace.id)),
    // Jobs run through the manager, schedules launch, event automations check now (Classic's Run now).
    canRunNow: target.kind === 'ask-manager' || target.scriptApprovalRequired !== true,
    ...(target.kind === 'run-task' && target.projectIds && target.projectIds.length > 1 ? { projectIds: target.projectIds } : {}),
    ...(target.kind === 'run-task' && target.repos?.length ? { repos: target.repos } : {}),
    ...(target.kind === 'run-task' && target.reposRunIn ? { reposRunIn: target.reposRunIn } : {}),
    ...(target.kind === 'run-task' && target.prepareRun ? { prepareRun: target.prepareRun } : {}),
    ...(target.kind === 'run-task' && target.prepareJson ? { prepareJson: true } : {}),
    ...(routine.replacedBy ? { replacedBy: routine.replacedBy } : {}),
    ...(routine.createdAt ? { createdAt: routine.createdAt } : {}),
    ...(routine.conversion ? { conversion: routine.conversion } : {}),
  }
}

/** An already-handled read; older servers wrote it as "A durable receipt already exists…". */
const HANDLED_RE = /^(?:Already handled|A durable receipt already exists)/i

function runOf(run: ReadModelRoutine['runs'][number], workspaceId: string): RoutineRun {
  const dest = destOf(run.destination, workspaceId)
  // Started by Run now: the engine records it (a job's reply, a schedule's manual trigger).
  const manual = run.manual ? { manual: true } : {}
  // A skip that started no task is a quiet check, not a cancelled run (older servers sent `cancelled`).
  const state: RoutineRunState = run.outcome === 'cancelled' && run.id.startsWith('log:') ? 'nothing' : run.outcome
  if (state === 'nothing' && run.summary && HANDLED_RE.test(run.summary)) {
    const ref = dest.reference
    return { id: run.id, at: run.at, state, text: `Already handled${ref ? ` · ${ref.kind === 'PR' ? 'PR' : 'Issue'} #${ref.number}` : ''}`, dest, handled: true, ...manual }
  }
  return {
    id: run.id,
    at: run.at,
    state,
    // Words wherever a run is a plain string (a tooltip, an attention line); `said` keeps the
    // markers for the sheet, which draws them as cezar's chips.
    text: run.summary ? inlineReferenceText(run.summary) : RUN_TEXT[state],
    ...(run.summary ? { said: run.summary } : {}),
    ...(state === 'failed' || state === 'cancelled' ? { why: run.summary && inlineReferenceText(run.summary) } : {}),
    dest,
    ...manual,
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(run.result ? { result: inlineReferenceText(run.result) } : {}),
    ...(run.fire ? { fire: run.fire } : {}),
    ...(state === 'queued' && run.queueWaitReason ? { queueWaitReason: run.queueWaitReason } : {}),
    ...(run.tokensUsed ? { tokens: run.tokensUsed } : {}),
    ...(state === 'waiting' ? { waitingOn: run.waitingOn ?? 'manager' } : {}),
  }
}

function whenValueOf(trigger: ReadModelRoutine['trigger']): When | null {
  if (trigger.kind === 'interval') return { k: 'every', minutes: trigger.everyMinutes }
  if (trigger.kind !== 'schedule' || !trigger.schedules.length) return null
  // An hours schedule still uses wall time. Only an interval trigger uses the last run as its base.
  const [first] = trigger.schedules
  const classic = first && first.type !== 'hours' && trigger.schedules.length === 1 && !trigger.timeZone ? whenOf(first) : null
  return classic ?? { k: 'schedule', schedules: trigger.schedules, ...(trigger.timeZone ? { timeZone: trigger.timeZone } : {}) }
}

export function everyText(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'Every day' : `Every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`
  return `Every ${minutes} minutes`
}

// ---- the hook ----------------------------------------------------------------------------------

interface GoalMove { routine: GoalLinkable; goalId: string | null }
const goalMoveKey = (workspaceId: string | undefined) => ['routine-goal-move', workspaceId ?? 'none'] as const
const NO_MOVES: ReadonlyMap<string, string | null> = new Map()

/** Routine id → the goal it is moving to, while that save is in flight (any reader of this workspace). */
export function useGoalMoves(workspaceId: string | undefined): ReadonlyMap<string, string | null> {
  const pending = useMutationState({
    filters: { mutationKey: goalMoveKey(workspaceId), status: 'pending' },
    select: (mutation) => mutation.state.variables as GoalMove | undefined,
  })
  const signature = pending.map((move) => (move ? `${move.routine.id}\u0000${move.goalId ?? ''}` : '')).join('\u0001')
  return useMemo(() => (pending.length ? new Map(pending.flatMap((move) => (move ? [[move.routine.id, move.goalId] as const] : []))) : NO_MOVES), [signature])
}

const NO_PROJECTS: readonly string[] = []
const NO_PAST: PastRoutine[] = []

/** `undefined` while the sidebar has not resolved the workspace yet: reads nothing. */
export function useWorkspaceRoutines(workspace: ManagerSummary | undefined): WorkspaceRoutines {
  const health = useHealth()
  const automationsOff = health.data !== undefined && health.data.capabilities?.automations !== true
  const projectsQuery = useProjects()
  const query = useRoutineReadModel(workspace?.id)
  const projectIds = workspace?.connectedProjectIds ?? NO_PROJECTS
  const workspaceId = workspace?.id
  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const project of projectsQuery.data?.projects ?? []) map.set(project.id, project.name)
    return map
  }, [projectsQuery.data])
  const queryClient = useQueryClient()
  // A fire, a pause or an edit anywhere repaints the list, like the Automations page.
  useEffect(() => onWorkspaceEvent((name, payload) => {
    if (name !== 'automation-change') return
    const project = (payload as { project?: unknown }).project
    if (workspaceId && typeof project === 'string' && projectIds.includes(project)) {
      void queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(workspaceId) })
      void queryClient.invalidateQueries({ queryKey: [project, 'routine-automation'] })
    }
  }), [projectIds, queryClient, workspaceId])
  const moves = useGoalMoves(workspaceId)
  const routines = useMemo(
    () => (workspace ? (query.data?.routines ?? []).map((routine) => {
      const read = routineFromReadModel(routine, workspace, names)
      // A move still saving wins over any refetch, so the row cannot come back with an open picker.
      return moves.has(routine.id) ? { ...read, goalId: moves.get(routine.id)!, goalMove: { goalId: moves.get(routine.id)! } } : read
    }) : []),
    // dataUpdatedAt: a timed re-read with unchanged data still repaints a slot that came due.
    [query.data, query.dataUpdatedAt, workspace, names, moves],
  )
  const pastRoutines = useMemo(
    () => (workspace ? (query.data?.pastRoutines ?? []).map((past): PastRoutine => ({
      id: past.id, title: past.name, goalId: past.goalId, projectId: past.projectId,
      projectName: names.get(past.projectId) ?? past.projectId, runs: past.runs.map((run) => runOf(run, workspace.id)),
    })) : NO_PAST),
    [query.data, workspace, names],
  )
  return {
    routines,
    pastRoutines,
    loading: !!workspace && query.isPending,
    automationsOff,
    canEditScripts: health.data?.capabilities?.localHandoff === true,
    projects: projectIds.map((id) => ({ id, name: names.get(id) ?? id })),
    error: query.error,
    refetch: () => void query.refetch(),
  }
}

// ---- writes ------------------------------------------------------------------------------------

/** What moving a routine between goals reads: a just-created routine has no other fields yet. */
export type GoalLinkable = Pick<Routine, 'id' | 'goalId'> & Partial<Pick<Routine, 'projectIds'>> & { source: { kind: 'job'; job: { id: string } } | { kind: 'automation'; projectId: string; automationId: string } }

/** Run now's answer: `queued`, a job waits behind the manager's current turn (#2616). */
export interface RunNowResult { queued?: boolean }

export interface RoutineActions {
  setOn: (routine: Routine, on: boolean, scriptReview?: AutomationEnableInput['scriptReview'], options?: Pick<AutomationEnableInput, 'startFromNow'>) => Promise<void>
  runNow: (routine: Routine) => Promise<RunNowResult | void>
  remove: (routine: Routine) => Promise<void>
  createJob: (input: { name: string; prompt: string; everyMinutes: number } & Pick<ManagerJob, 'schedules' | 'timeZone'>) => Promise<string>
  createAutomation: (projectId: string, input: CreateAutomationInput) => Promise<string>
  /** Move a routine to the goal it serves, or back to the workspace itself (`null`). */
  setGoal: (routine: GoalLinkable, goalId: string | null) => Promise<void>
  /** How an automation's runs report: a summary in the chat, failures only, or silent (#uc=goal-routines). */
  setReport: (routine: Routine, report: RoutineReport) => Promise<void>
  /** Change one part of the sentence: the automation PUT with its revision, or the manager's job list. */
  edit: (routine: Routine, change: RoutineChange) => Promise<void>
  /** Add or remove one repo on a script routine's list. */
  changeRepos: (routine: Routine, change: { add: string; foldIn?: string } | { remove: string }) => Promise<RoutineReposResponse>
  /** Move an automation to another project (an automation lives in one); answers its new routine id. */
  moveToProject: (routine: Routine, projectId: string) => Promise<string>
  busy: boolean
}

/** One sentence part the routine sheet changes in place. */
export interface RoutineChange {
  when?: When
  /** `quick-task` = the default, no workflow key. */
  workflow?: string
  prompt?: string
  prepare?: PrepareInput | null
  /** The routine's own steps, replacing its workflow. */
  steps?: RoutineTaskSteps
  stepsRevision?: number
}

export type RoutineTaskSteps = NonNullable<AutomationDetailResponse['automation']['task']['steps']>
/** The Classic editor's draft with `change` applied (exported for tests). */
export function applyChange(draft: EditorDraft, change: RoutineChange): EditorDraft {
  return {
    ...draft,
    // The Builder's list replaces the stored one, with its zone.
    ...(change.when ? whenDraft(change.when) : {}),
    ...(change.workflow !== undefined ? pickSource(change.workflow === 'quick-task' ? null : { source: 'workflow', ref: change.workflow }) : {}),
    ...(change.steps ? { skill: null, workflow: 'quick-task', customSteps: change.steps } : {}),
    ...(change.prompt !== undefined ? { prompt: change.prompt } : {}),
    ...(change.prepare !== undefined ? { prepare: change.prepare } : {}),
  }
}

function whenDraft(when: When): Pick<EditorDraft, 'schedule' | 'schedules' | 'timeZone'> {
  const { schedules, timeZone } = schedulesOf(when)
  return { schedule: schedules[0] ?? scheduleOf(when), schedules: schedules.length > 1 ? schedules : undefined, timeZone }
}

/** The job with `change` applied: an interval, or the Builder's schedules (spec 2026-12-15-cron-schedules); a job has no workflow. */
export function applyJobChange(job: ManagerJob, change: RoutineChange): ManagerJob {
  const when = change.when
  const { schedules: _schedules, timeZone: _timeZone, ...interval } = job
  return {
    ...(when?.k === 'every' ? { ...interval, everyMinutes: when.minutes } : when ? { ...interval, ...jobSchedule(when) } : job),
    ...(change.prompt !== undefined ? { prompt: change.prompt } : {}),
  }
}

/** A job's stored schedule for a "when", with the interval an older cezar falls back to. */
export function jobSchedule(when: When): Pick<ManagerJob, 'everyMinutes' | 'schedules' | 'timeZone'> {
  const { schedules, timeZone } = schedulesOf(when)
  return { everyMinutes: fallbackEveryMinutes(schedules), schedules, ...(timeZone ? { timeZone } : {}) }
}

/** Whether the sheet can pick this routine's schedule: any wall-clock schedule, or a job. */
export function editableWhen(routine: Routine): boolean {
  if (routine.source.kind === 'job') return true
  return routine.source.automationKind === 'schedule' && routine.triggerKind === 'schedule' && routine.whenValue !== null
}

export async function readRoutineAutomation(projectId: string, automationId: string, signal?: AbortSignal): Promise<AutomationDetailResponse> {
  const res = await cez.api.v1.p[':projectId'].automations[':id'].$get({ param: { projectId, id: encodeURIComponent(automationId) } }, { init: { signal } })
  return unwrap(res, '/automations/:id')
}

export function useRoutineActions(workspace: ManagerSummary): RoutineActions {
  const queryClient = useQueryClient()
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(workspace.id) })
    await queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
    // Jobs live on the manager list; its chats and other managers' data are not routines'.
    await queryClient.invalidateQueries({ queryKey: managerKeys.list, exact: true })
  }
  const refreshAutomation = (projectId: string, id: string) => queryClient.invalidateQueries({ queryKey: routineKeys.automation(projectId, id) })
  // Writes replace the whole list: each builds on the last one sent, so a merge pausing several jobs
  // in a row does not undo its own earlier pauses from a render-time `workspace.jobs`.
  const jobsRef = useRef(workspace.jobs)
  useEffect(() => { jobsRef.current = workspace.jobs }, [workspace.jobs])
  const saveJobs = async (update: (jobs: readonly ManagerJob[]) => ManagerJob[]) => {
    const jobs = update(jobsRef.current)
    jobsRef.current = jobs
    await updateManager(workspace.id, { jobs: jobs.map(({ lastRunAt: _last, ...job }) => job) })
  }

  const mutation = useMutation({
    // Offline must fail with a toast, not pause as pending with `busy` stuck on (as the goal move).
    networkMode: 'always',
    mutationFn: async (work: () => Promise<unknown>) => work(),
  })
  const run = <T,>(work: () => Promise<T>) => mutation.mutateAsync(work) as Promise<T>
  const goalMove = useMutation({
    mutationKey: goalMoveKey(workspace.id),
    // Offline must fail and put the row back, not pause as pending with every control greyed out.
    networkMode: 'always',
    mutationFn: async ({ routine, goalId }: GoalMove) => {
      // This row's goal only, so another row's pending move or a fresher refetch stays as it is.
      const settle = (to: string | null) => queryClient.setQueriesData<RoutinesResponse>({ queryKey: goalQueryKeys.routines(workspace.id).slice(0, 4) }, (data) => data && {
        ...data,
        routines: data.routines.map((entry) => (entry.id === routine.id ? { ...entry, goalId: to } : entry)),
      })
      if (routine.goalId) await unlinkRoutineFromGoal(workspace.id, routine.goalId, routine.id)
      if (goalId) {
        try {
          await linkRoutineToGoal(workspace.id, goalId, routine.source.kind === 'job'
            ? { kind: 'manager-job', jobId: routine.source.job.id }
            : { kind: 'automation', projectId: routine.source.projectId, automationId: routine.source.automationId, ...(routine.projectIds?.length ? { projectIds: routine.projectIds } : {}) })
        } catch (error) {
          if (!routine.goalId) throw error
          // It already left its old goal: say so, and show it where the server has it, in no goal.
          settle(null)
          const left = queryClient.getQueryData<{ goals?: Array<{ id: string; title: string }> }>(goalQueryKeys.list(workspace.id))?.goals?.find((goal) => goal.id === routine.goalId)?.title
          const why = error instanceof Error ? error.message : 'the link failed'
          throw new Error(`It left ${left ? `“${left}”` : 'its goal'} but could not join the new one, so it is in no goal now: ${why}`, { cause: error })
        }
      }
      settle(goalId)
    },
  })
  const moves = useGoalMoves(workspace.id)

  return {
    busy: mutation.isPending || moves.size > 0,
    setOn: (routine, on, scriptReview, options) => run(async () => {
      if (routine.source.kind === 'job') {
        const id = routine.source.job.id
        await saveJobs((jobs) => jobs.map((job) => (job.id === id ? { ...job, enabled: on } : job)))
      } else {
        const { projectId, automationId } = routine.source
        const p = { projectId, id: encodeURIComponent(automationId) }
        await unwrap(on
          ? await cez.api.v1.p[':projectId'].automations[':id'].enable.$post({ param: p, json: { scriptReview, ...options } })
          : await cez.api.v1.p[':projectId'].automations[':id'].pause.$post({ param: p }), '/automations/:id')
        await refreshAutomation(projectId, automationId)
      }
      await refresh()
    }),
    runNow: (routine) => run(async (): Promise<RunNowResult> => {
      const from = routine.source
      let result: RunNowResult = {}
      if (from.kind === 'job') result = { queued: (await runManagerJobNow(from.managerId, from.job.id)).queued }
      else {
        const param = { projectId: from.projectId, id: encodeURIComponent(from.automationId) }
        // Classic's Run now: a schedule launches, an event automation checks for matches now.
        if (from.automationKind === 'schedule') await unwrap(await cez.api.v1.p[':projectId'].automations[':id'].run.$post({ param, query: {} }), '/automations/:id/run')
        else await unwrap(await cez.api.v1.p[':projectId'].automations[':id'].check.$post({ param, json: { mode: 'execute' } }), '/automations/:id/check')
      }
      await refresh()
      return result
    }),
    remove: (routine) => run(async () => {
      // A goal must not keep naming a routine that no longer exists.
      if (routine.goalId) await unlinkRoutineFromGoal(workspace.id, routine.goalId, routine.id)
      if (routine.source.kind === 'job') {
        const id = routine.source.job.id
        await saveJobs((jobs) => jobs.filter((job) => job.id !== id))
      } else {
        const { projectId, automationId } = routine.source
        const res = await cez.api.v1.p[':projectId'].automations[':id'].$delete({ param: { projectId, id: encodeURIComponent(automationId) }, query: {} })
        if (!res.ok) await unwrap(res, '/automations/:id')
      }
      await refresh()
    }),
    createJob: (input) => run(async () => {
      const id = `job-${Date.now().toString(36)}`
      await saveJobs((jobs) => [...jobs, { id, name: input.name, prompt: input.prompt, everyMinutes: input.everyMinutes, ...(input.schedules?.length ? { schedules: input.schedules } : {}), ...(input.timeZone ? { timeZone: input.timeZone } : {}), enabled: false }])
      await refresh()
      return `job:${id}`
    }),
    createAutomation: (projectId, input) => run(async () => {
      const created = await unwrap(await cez.api.v1.p[':projectId'].automations.$post({ param: { projectId }, json: input }), '/automations')
      await refresh()
      return `automation:${projectId}:${created.automation.id}`
    }),
    setReport: (routine, report) => run(async () => {
      if (routine.source.kind !== 'automation' || routine.report === report) return
      const { projectId, automationId } = routine.source
      // `none` is a saved silent: a goal routine with no saved report reads as summary.
      await unwrap(await cez.api.v1.p[':projectId'].automations[':id'].report.$put({
        param: { projectId, id: encodeURIComponent(automationId) },
        json: { report: { managerId: workspace.id, mode: REPORT_MODE[report] } },
      }), '/automations/:id/report')
      await refresh()
    }),
    edit: (routine, change) => run(async () => {
      if (routine.source.kind === 'job') {
        const id = routine.source.job.id
        await saveJobs((jobs) => jobs.map((job) => (job.id === id ? applyJobChange(job, change) : job)))
      } else {
        const { projectId, automationId } = routine.source
        const { automation: definition } = await readRoutineAutomation(projectId, automationId)
        if (change.stepsRevision !== undefined && change.stepsRevision !== definition.revision) {
          throw new Error('This routine changed while you were editing. Close the step and reopen it to try again.')
        }
        // The Classic editor's round trip: what the sheet does not touch is saved as it was.
        const body = toBody(applyChange(fromDefinition(definition), change))
        await unwrap(await cez.api.v1.p[':projectId'].automations[':id'].$put({
          param: { projectId, id: encodeURIComponent(automationId) },
          // A changed script waits for an explicit approval, even when the routine was already on.
          json: { ...body, enabled: definition.enabled && !change.prepare, expectedRevision: definition.revision },
        }), '/automations/:id')
        await refreshAutomation(projectId, automationId)
      }
      await refresh()
    }),
    changeRepos: (routine, change) => run(async () => {
      if (routine.source.kind !== 'automation') throw new Error('Only a project routine checks repos.')
      const { projectId, automationId } = routine.source
      const result = await changeRoutineRepos(workspace.id, { projectId, automationId, ...change })
      await refreshAutomation(projectId, automationId)
      if ('foldIn' in change && change.foldIn && 'add' in change) await refreshAutomation(change.add, change.foldIn)
      await refresh()
      return result
    }),
    moveToProject: (routine, projectId) => run(async () => {
      if (routine.source.kind !== 'automation') throw new Error('Only a project routine can move to another project.')
      // Moving re-creates it: a routine across projects would lose its projects and its seen items.
      if (routine.projectIds && routine.projectIds.length > 1) throw new Error('A routine across projects does not move: it already runs in each of them.')
      const from = routine.source
      if (from.projectId === projectId) return routine.id
      const { automation: definition } = await readRoutineAutomation(from.projectId, from.automationId)
      // Create the copy first: a failure after it leaves two routines, never none.
      const created = await unwrap(await cez.api.v1.p[':projectId'].automations.$post({
        param: { projectId },
        json: { ...toBody(fromDefinition(definition)), enable: definition.enabled && !definition.prepare, ...(definition.report ? { report: definition.report } : {}) },
      }), '/automations')
      const id = `automation:${projectId}:${created.automation.id}`
      if (routine.goalId) {
        await unlinkRoutineFromGoal(workspace.id, routine.goalId, routine.id)
        await linkRoutineToGoal(workspace.id, routine.goalId, { kind: 'automation', projectId, automationId: created.automation.id })
      }
      const res = await cez.api.v1.p[':projectId'].automations[':id'].$delete({ param: { projectId: from.projectId, id: encodeURIComponent(from.automationId) }, query: {} })
      if (!res.ok) await unwrap(res, '/automations/:id')
      await refresh()
      return id
    }),
    // One move per routine at a time (item-86662e): the goal page and the sheet read `busy`, the
    // list overlays the pending move, and only this row's own goalId is written back.
    setGoal: async (routine, goalId) => {
      if (routine.goalId === goalId) return
      const moving = queryClient.getMutationCache().findAll({ mutationKey: goalMoveKey(workspace.id), status: 'pending' })
        .some((pending) => (pending.state.variables as GoalMove | undefined)?.routine.id === routine.id)
      if (moving) throw new Error(`“${'title' in routine ? routine.title : 'This routine'}” is still moving to its goal.`)
      try {
        await goalMove.mutateAsync({ routine, goalId })
      } finally {
        void refresh().catch(() => undefined)
      }
    },
  }
}

