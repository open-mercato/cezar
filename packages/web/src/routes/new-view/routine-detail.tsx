import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangleIcon, ChevronRightIcon, ExternalLinkIcon, PlayIcon } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { createGoal, goalQueryKeys } from '@/api/goals'
import { useProjects } from '@/api/queries'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import type { TaskState } from '@/lib/task-state'
import { ManagerProjectsContext, ManagerReferenceText } from '@/routes/manager/manager-reference'
import type { CreateAutomationInput, ManagerSummary, WorkflowCatalogEntry } from '@open-mercato/cezar-api-client'

import { useWorkspaceGoals } from './goals-source'
import { useNewViewPhone } from './new-view-shell'
import { ASK_EVERY, TASK_EVERY, askEvery, scheduleOf, taskEvery, weekLine, type Attention, type When } from './routines-model'
import { workflowPath } from './paths'
import { RunStrip, cut } from './routines-page'
import { everyText, projectWorkflows, routineKeys, type GoalLinkable, type Routine, type RoutineActions, type RoutineReport, type RoutineRun, type RunReference, type WorkspaceRoutines } from './routines-source'

const NEW_RECURRING_GOAL = '__new_goal__'

/** The routine drawer (prototype `jobPage`), or the new-routine editor when `selected` is `new`. */
export function RoutineSheet({
  workspace,
  data,
  actions,
  selected,
  goalId,
  attention,
  onClose,
  onOpen,
  onShowOverlap,
}: {
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
  selected: string | null
  goalId: string | null
  attention: Attention | null
  onClose: () => void
  onOpen: (id: string) => void
  onShowOverlap: (routine: Routine) => void
}) {
  const phone = useNewViewPhone()
  const routine = selected && selected !== 'new' ? data.routines.find((candidate) => candidate.id === selected) : undefined
  const open = selected === 'new' || !!routine
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <SheetContent
        side={phone ? 'bottom' : 'right'}
        data-slot="routine-sheet"
        className={cn('gap-0 overflow-y-auto', phone ? 'max-h-[92dvh] rounded-t-2xl' : 'w-full sm:max-w-[520px]')}
      >
        {selected === 'new' ? (
          <RoutineEditor workspace={workspace} data={data} actions={actions} goalId={goalId} onCreated={onOpen} onCancel={onClose} />
        ) : routine ? (
          <RoutineDetail workspace={workspace} routine={routine} actions={actions} attention={attention} onClose={onClose} onShowOverlap={() => onShowOverlap(routine)} />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ---- one routine ---------------------------------------------------------------------------------

function RoutineDetail({ workspace, routine, actions, attention, onClose, onShowOverlap }: {
  workspace: ManagerSummary
  routine: Routine
  actions: RoutineActions
  attention: Attention | null
  onClose: () => void
  onShowOverlap: () => void
}) {
  const [armed, setArmed] = useState<'enable' | 'delete' | null>(null)
  const { goals } = useWorkspaceGoals(workspace.id)
  const queryClient = useQueryClient()
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(null), 4000)
    return () => window.clearTimeout(timer)
  }, [armed])
  const act = async (work: () => Promise<void>, done?: string) => {
    try {
      await work()
      if (done) toast(done)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That did not work', { tone: 'danger' })
    }
  }
  const changeServesGoal = async (nextValue: string) => {
    if (nextValue === NEW_RECURRING_GOAL) {
      const { goal } = await createGoal(workspace.id, {
        title: routine.title,
        kind: 'ongoing',
        purpose: `Runs “${routine.title}” and keeps its results in one place.`,
      })
      await actions.setGoal(routine, goal.id)
      await queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
      toast(`Created recurring goal “${goal.title}” for it.`)
      return
    }
    if (nextValue) {
      await actions.setGoal(routine, nextValue)
      toast('Moved to its goal.')
    }
  }
  const owner = routine.source.kind === 'job' ? `${workspace.name}’s manager · a manager job` : `the ${routine.source.projectName} project · an automation`
  const classic = routine.source.kind === 'automation'
    ? `/p/${encodeURIComponent(routine.source.projectId)}/automations/${encodeURIComponent(routine.source.automationId)}`
    : `/manager/${encodeURIComponent(workspace.id)}`
  const status = routine.pending ? null : routine.on
    ? routine.nextRunAt ? `Next run: ${new Date(routine.nextRunAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : routine.source.kind === 'job' ? `On · ${routine.when.toLowerCase()}` : 'On'
    : 'Paused'
  const lastTask = routine.runs.find((run) => run.dest.to)?.dest.to
  return (
    <div data-slot="routine-detail" className="flex flex-col">
      <SheetHeader className="px-5 pt-5 pb-0">
        <p className="eyebrow text-soft-foreground">Routine</p>
        <SheetTitle className="text-lg">{routine.title}</SheetTitle>
        <SheetDescription asChild>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta">
            <label className="inline-flex items-center gap-1.5">
              <span className="text-soft-foreground">Serves</span>
              <select
                className="h-7 max-w-56 rounded-md border border-border bg-card px-1.5 text-meta text-foreground"
                aria-label="The goal it serves"
                data-slot="routine-serves-select"
                value={routine.goalId ?? NEW_RECURRING_GOAL}
                disabled={actions.busy}
                onChange={(event) => void act(() => changeServesGoal(event.target.value))}
              >
                {goals.filter((goal) => !goal.done || goal.id === routine.goalId).map((goal) => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
                <option value={NEW_RECURRING_GOAL}>A new recurring goal for it</option>
              </select>
            </label>
            <span><span className="text-soft-foreground">Owned by </span>{owner}</span>
          </div>
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-3 px-5 pt-3 pb-6">
        {routine.pausedWithGoal ? <p className="text-meta text-muted-foreground">Paused with its goal. Reopening the goal offers to resume it.</p> : routine.pending ? (
          <p className="flex flex-wrap items-center gap-2 text-ui">
            Off until you say yes.
            <Button size="sm" variant={armed === 'enable' ? 'contrast' : 'primary'} disabled={actions.busy} onClick={() => {
              if (armed !== 'enable') return setArmed('enable')
              setArmed(null)
              void act(() => actions.setOn(routine, true), `“${routine.title}” is on.`)
            }} data-slot="routine-enable">
              {armed === 'enable' ? 'Press again to turn it on' : 'Turn on'}
            </Button>
          </p>
        ) : <p className="text-meta text-muted-foreground">{status}</p>}
        {attention && attention.tone !== 'ask' ? (
          <div data-slot="routine-attention" className={cn('flex items-center gap-2.5 rounded-lg px-3 py-2 text-meta', attention.tone === 'bad' ? 'bg-danger-strong/12' : 'bg-pending/12')}>
            <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1">{attention.text}</span>
            {attention.fix?.action === 'run-now' ? <Button size="sm" variant="ghost" disabled={actions.busy} onClick={() => void act(() => actions.runNow(routine), 'Started a run.')}>{attention.fix.label}</Button> : null}
            {attention.fix?.action === 'open-task' && lastTask ? <Button size="sm" variant="ghost" asChild><Link to={lastTask}>{attention.fix.label}</Link></Button> : null}
            {attention.fix?.action === 'overlap' ? <Button size="sm" variant="ghost" onClick={onShowOverlap}>{attention.fix.label}</Button> : null}
          </div>
        ) : null}
        <Sentence routine={routine} workspaceId={workspace.id} />
        <div className="flex items-center gap-2">
          {routine.pending ? null : (
            <>
              <Switch checked={routine.on} disabled={actions.busy || !!workspace.inactive && routine.source.kind === 'job'} onCheckedChange={(on) => void act(() => actions.setOn(routine, on))} aria-label="On or paused" />
              <span className="text-meta text-muted-foreground">{routine.on ? 'On' : 'Paused'}</span>
            </>
          )}
          <span className="flex-1" />
          {routine.canRunNow && !routine.pending ? <Button size="sm" variant="ghost" disabled={actions.busy} onClick={() => void act(() => actions.runNow(routine), 'Started a run.')}><PlayIcon aria-hidden="true" />Run now</Button> : null}
          <Button size="sm" variant={armed === 'delete' ? 'destructive' : 'ghost'} disabled={actions.busy} onClick={() => {
            if (armed !== 'delete') return setArmed('delete')
            setArmed(null)
            void act(async () => { await actions.remove(routine); onClose() }, `Deleted “${routine.title}”. Its past runs stay in All tasks.`)
          }}>{armed === 'delete' ? 'Press again to delete' : 'Delete'}</Button>
        </div>
        {routine.what.kind === 'task' && routine.source.kind === 'automation' ? <WorkflowBlock workspaceId={workspace.id} projectId={routine.source.projectId} name={routine.what.workflow} /> : (
          <p className="text-meta text-muted-foreground">Answered by {workspace.name}’s manager as its own turn: no task and no worktree.</p>
        )}
        <Runs routine={routine} workspace={workspace} />
        <details className="text-meta">
          <summary className="cursor-pointer text-muted-foreground">More settings</summary>
          <div className="mt-2 flex flex-col gap-1.5">
            <p className="text-muted-foreground">
              {routine.source.kind === 'automation'
                ? `In cezar: an automation in ${routine.source.projectName}. Its runs are tasks.`
                : 'In cezar: a saved prompt of the manager (a manager job), run as its own turn.'}
              {' '}Reports land in {routine.goalId ? 'its goal’s chat' : 'the workspace chat'}.
            </p>
            <p className="text-muted-foreground">{routine.source.kind === 'automation' && routine.source.automationKind !== 'schedule' ? 'What cezar listens to' : 'Schedule'}: <span className="font-mono text-xs">{routine.raw}</span></p>
            <Link to={classic} className="inline-flex items-center gap-1 text-foreground underline-offset-2 hover:underline">
              {routine.source.kind === 'automation' ? 'Edit every setting in the automation editor' : 'Open the manager’s chat'}<ChevronRightIcon className="size-3" aria-hidden="true" />
            </Link>
          </div>
        </details>
      </div>
    </div>
  )
}

function Chip({ children, quiet, empty, on, onClick }: { children: ReactNode; quiet?: boolean; empty?: boolean; on?: boolean; onClick?: () => void }) {
  const className = cn(
    'inline rounded-lg border border-border bg-card px-2 py-0.5 text-[14.5px] leading-normal [box-decoration-break:clone]',
    quiet && 'italic',
    empty && 'border-dashed text-muted-foreground',
    on && 'border-violet bg-violet/12',
    onClick && 'cursor-pointer hover:bg-muted',
  )
  return onClick ? <button type="button" className={className} onClick={onClick} aria-expanded={on}>{children}</button> : <span className={className}>{children}</span>
}

const REPORT_TEXT: Record<RoutineReport, string> = { every: 'after every run', fail: 'only on failure', silent: 'stay silent' }
const Arrow = () => <span className="text-muted-foreground" aria-hidden="true">→</span>
const W = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>

/** The routine as one sentence (prototype `jobSentence`): when → what runs → how it reports. */
function Sentence({ routine, workspaceId }: { routine: Routine; workspaceId: string }) {
  const what = routine.what
  const wfHref =
    what.kind === 'task'
      ? workflowPath(
          workspaceId,
          what.workflow,
          routine.source.kind === 'automation' ? routine.source.projectId : undefined,
        )
      : null
  return (
    <p data-slot="routine-sentence" className="my-1 text-[15.5px] leading-[2.05]">
      <Chip>{routine.when}</Chip> <Arrow />{' '}
      {what.kind === 'ask' ? (
        <><Chip>ask the manager</Chip> <Chip quiet>“{cut(what.prompt, 70)}”</Chip></>
      ) : (
        <>
          <Link
            to={wfHref!}
            state={{ from: 'routines' }}
            data-slot="routine-sentence-workflow"
            className="inline rounded-lg border border-border bg-card px-2 py-0.5 text-[14.5px] leading-normal transition-colors [box-decoration-break:clone] hover:bg-muted"
          >
            run workflow {what.workflow}
          </Link>{' '}
          <W>in</W> <Chip>{what.project}</Chip>
        </>
      )}{' '}
      <Arrow /> {routine.report === 'silent' ? <Chip>stay silent</Chip> : <><W>tell me</W> <Chip>{REPORT_TEXT[routine.report]}</Chip></>}
    </p>
  )
}

/** The workflow a routine runs and what it may do (IMPLEMENTATION-MAP § 7). */
function WorkflowBlock({ workspaceId, projectId, name }: { workspaceId: string; projectId: string; name: string }) {
  const query = useQuery({
    queryKey: routineKeys.workflows(projectId),
    queryFn: ({ signal }) => projectWorkflows(projectId, signal),
    staleTime: 60_000,
  })
  const workflow = query.data?.workflows.find((candidate) => candidate.name === name)
  return (
    <div data-slot="routine-workflow" className="rounded-xl border border-border px-3 py-2.5 text-meta">
      <p className="flex items-center gap-2">
        <span className="text-soft-foreground">Its workflow</span>
        <b className="font-semibold">{name}</b>
        <span className="flex-1" />
        <Link to={workflowPath(workspaceId, name, projectId)} state={{ from: 'routines' }} className="text-xs text-muted-foreground hover:text-foreground hover:underline">Open workflow</Link>
      </p>
      {workflow ? <WorkflowFacts workflow={workflow} /> : <p className="mt-1 text-muted-foreground">{query.isPending ? 'Reading the workflow…' : 'This project has no workflow by that name any more.'}</p>}
    </div>
  )
}

function WorkflowFacts({ workflow }: { workflow: WorkflowCatalogEntry }) {
  const may = [
    workflow.capabilities.push ? 'push a branch' : '',
    workflow.capabilities.openPr ? 'open pull requests' : '',
    workflow.capabilities.postToGithub ? 'post on GitHub' : '',
  ].filter(Boolean)
  return (
    <>
      {workflow.description ? <p className="mt-1 text-muted-foreground">{workflow.description}</p> : null}
      <ol className="mt-1.5 flex flex-wrap gap-1.5">
        {workflow.steps.map((step, index) => (
          <li key={step.id} className="rounded-full border border-border px-2 text-xs">
            {index + 1}. {step.name ?? step.id}{step.command ? ' · check' : step.skill ? ` · ${step.skill}` : ''}
          </li>
        ))}
      </ol>
      <p className="mt-1.5"><span className="text-soft-foreground">It may </span>{may.length ? may.join(', ') : 'change files in its own worktree only; it pushes nothing'}.</p>
    </>
  )
}

/** A run is a task: the shared task-state dot (`TaskStateDot`); "nothing to do" is a finished run. */
const RUN_STATE: Record<RoutineRun['state'], TaskState> = { done: 'done', nothing: 'done', cancelled: 'cancelled', failed: 'failed', running: 'in_progress', queued: 'queued' }

/** The runs, each saying where its result went and opening it (scenario `run-dest`). */
function Runs({ routine, workspace }: { routine: Routine; workspace: ManagerSummary }) {
  const [open, setOpen] = useState<string | null>(null)
  const runs = routine.runs.slice(0, 8)
  // A run's `#91` and `[[pr:…]]` resolve against the project it ran in, else the workspace's (the chat's rule).
  const registry = useProjects().data?.projects
  const scope = routine.source.kind === 'automation' ? [routine.source.projectId] : workspace.connectedProjectIds
  const projects = useMemo(() => (registry ?? []).filter((project) => scope.includes(project.id)), [registry, scope.join('\n')])
  const origin = { id: workspace.id, name: workspace.name }
  const words = (text: string) => <ManagerReferenceText text={text} origin={origin} />
  return (
    <ManagerProjectsContext.Provider value={projects}>
    <div data-slot="routine-runs">
      <h4 className="mb-1 flex items-center gap-1 text-ui font-semibold">Runs <TaskStateLegendButton /></h4>
      {routine.runs.length ? (
        <>
          <p className="mb-1 text-meta text-muted-foreground">{weekLine(routine)}</p>
          <div className="mb-2"><RunStrip states={routine.runs.slice(0, 30).reverse().map((run) => run.state)} /></div>
        </>
      ) : null}
      {runs.length === 0 ? <p className="text-meta text-muted-foreground">Not run yet.</p> : (
      <ReferenceStatusProvider requests={runReferenceRequests(runs)}>
      {runs.map((run) => (
        <div key={run.id} className="border-t border-border last:border-b">
          {/* The toggle covers the row from behind, so the summary's chips stay links of their own. */}
          <div className="relative flex items-center gap-2 pr-0.5 hover:bg-muted">
            <button type="button" onClick={() => setOpen(open === run.id ? null : run.id)} aria-expanded={open === run.id} aria-label={`${when(run.at)} · ${run.text}`} className="absolute inset-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
            <div className="pointer-events-none flex min-w-0 flex-1 items-center gap-2.5 px-0.5 py-2 text-left text-[13.5px] [&_a]:pointer-events-auto">
              <TaskStateDot state={RUN_STATE[run.state]} {...(run.state === 'nothing' ? { label: 'Done · nothing to do' } : {})} />
              <span className="min-w-[92px] shrink-0 text-xs text-muted-foreground">{when(run.at)}</span>
              <span className="min-w-0 flex-1 truncate">
                {run.said ? words(run.said) : run.text}
                <span className="block truncate text-xs text-muted-foreground">{run.dest.reference ? (run.dest.reference.kind === 'PR' ? 'Pull request' : 'Issue') : run.dest.label}</span>
              </span>
            </div>
            {run.dest.reference && !mentions(run.said, run.dest.reference.number) ? <span className="relative z-10 inline-flex"><RunReferenceChip reference={run.dest.reference} title={routine.title} /></span> : null}
          </div>
          {open === run.id ? (
            <div className="pb-2.5 pl-7 text-meta text-muted-foreground">
              {run.why ? <p className="mb-1.5">{run.said ? words(run.said) : run.why}</p> : null}
              {run.dest.extra?.length ? (
                <p className="mb-1.5 flex flex-wrap gap-1.5">
                  {run.dest.extra.map((ref, index) => ref.reference ? <RunReferenceChip key={index} reference={ref.reference} title={routine.title} /> : ref.to ? <Link key={index} to={ref.to} className="rounded-full border border-border px-2 text-xs hover:bg-muted">{ref.label}</Link> : ref.href ? <a key={index} href={ref.href} target="_blank" rel="noreferrer" className="rounded-full border border-border px-2 text-xs hover:bg-muted">{ref.label}</a> : <span key={index} className="rounded-full border border-border px-2 text-xs">{ref.label}</span>)}
                </p>
              ) : null}
              {run.dest.to ? (
                <Button size="sm" variant="ghost" asChild><Link to={run.dest.to}>{run.dest.openLabel ?? 'Open it'}<ChevronRightIcon aria-hidden="true" /></Link></Button>
              ) : run.dest.href ? (
                <Button size="sm" variant="ghost" asChild><a href={run.dest.href} target="_blank" rel="noreferrer">{run.dest.openLabel ?? 'Open it'}<ExternalLinkIcon aria-hidden="true" /></a></Button>
              ) : <p>{routine.report === 'silent' ? 'This routine stays silent; the result is only here.' : 'Nothing to open for this run.'}</p>}
            </div>
          ) : null}
        </div>
      ))}
      </ReferenceStatusProvider>
      )}
    </div>
    </ManagerProjectsContext.Provider>
  )
}

/** The summary already chips this number (`#91`, `[[pr:shop/91]]`): one chip is enough. */
const mentions = (said: string | undefined, number: number) => !!said && new RegExp(`(?:#|/)${number}(?!\\d)`).test(said)

const when = (at: string) => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })

const runReferenceRequests = (runs: readonly RoutineRun[]) =>
  runs.flatMap((run) => [run.dest.reference, ...(run.dest.extra ?? []).map((ref) => ref.reference)])
    .flatMap((ref) => (ref?.projectId ? [{ projectId: ref.projectId, kind: ref.kind, number: ref.number }] : []))

/** A run's pull request or issue: cezar's chip (a PR opens its task's changes), never "#212" text. */
function RunReferenceChip({ reference, title }: { reference: RunReference; title: string }) {
  return (
    <ReferenceChip
      reference={{ kind: reference.kind, number: reference.number, ...(reference.url ? { url: reference.url } : {}) }}
      taskTitle={title}
      {...(reference.projectId ? { projectId: reference.projectId } : {})}
      className="shrink-0"
    />
  )
}

// ---- a new routine, from its sentence -----------------------------------------------------------

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function whenText(when: When): string {
  if (when.k === 'every') return everyText(when.minutes)
  if (when.k === 'weekly') return `Every ${DAYS[when.day - 1]} at ${when.at}`
  return when.k === 'daily' ? `Every day at ${when.at}` : `Every weekday at ${when.at}`
}

/** A short name from the prompt, like the prototype's `jobName`. */
function nameFrom(prompt: string, workflow: string | null): string {
  const first = prompt.replace(/[.:\n].*$/s, '').trim()
  if (first) return cut(first.charAt(0).toUpperCase() + first.slice(1), 44)
  return workflow ? `Run ${workflow}` : 'New routine'
}

type Part = 'when' | 'what' | 'prompt' | 'proj' | 'report' | null

function RoutineEditor({ workspace, data, actions, goalId, onCreated, onCancel }: {
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
  goalId: string | null
  onCreated: (id: string) => void
  onCancel: () => void
}) {
  const canTask = !data.automationsOff && data.projects.length > 0
  const { goals } = useWorkspaceGoals(workspace.id)
  const queryClient = useQueryClient()
  // Routines always live inside a goal: default to a new recurring goal when no goal is pre-selected.
  const [servesGoalId, setServesGoalId] = useState<string>(goalId ?? NEW_RECURRING_GOAL)
  const [kind, setKind] = useState<'ask' | 'task'>('ask')
  const [when, setWhen] = useState<When>({ k: 'every', minutes: 240 })
  const [prompt, setPrompt] = useState('')
  const [projectId, setProjectId] = useState(data.projects[0]?.id ?? '')
  const [workflow, setWorkflow] = useState('quick-task')
  // The editor opens on "ask the manager", whose answers always post.
  const [report, setReport] = useState<RoutineReport>('every')
  const [name, setName] = useState<string | null>(null)
  const [part, setPart] = useState<Part>('prompt')
  const [error, setError] = useState('')
  const workflows = useQuery({
    queryKey: routineKeys.workflows(projectId),
    queryFn: ({ signal }) => projectWorkflows(projectId, signal),
    enabled: kind === 'task' && !!projectId,
    staleTime: 60_000,
  })
  const projectName = data.projects.find((project) => project.id === projectId)?.name ?? projectId
  const title = name ?? nameFrom(prompt, kind === 'task' ? workflow : null)
  const toggle = (next: Part) => setPart(part === next ? null : next)
  const pickKind = (next: 'ask' | 'task') => {
    setKind(next)
    // Manager jobs only repeat every N minutes.
    if (next === 'ask') setWhen(when.k === 'every' ? { k: 'every', minutes: askEvery(when.minutes) } : { k: 'every', minutes: 240 })
    if (next === 'task' && when.k === 'every') setWhen({ k: 'every', minutes: taskEvery(when.minutes) })
    if (next === 'ask') setReport('every')
  }
  const create = async () => {
    if (!prompt.trim()) {
      setPart('prompt')
      setError(kind === 'ask' ? 'Write what the manager should do each time.' : 'Write what the task should do each time.')
      return
    }
    try {
      const id = kind === 'ask'
        ? await actions.createJob({ name: title, prompt: prompt.trim(), everyMinutes: when.k === 'every' ? when.minutes : 1440 })
        : await actions.createAutomation(projectId, {
          name: title,
          kind: 'schedule',
          schedule: scheduleOf(when),
          task: { prompt: prompt.trim(), ...(workflow !== 'quick-task' ? { workflow } : {}) },
          report: { managerId: workspace.id, mode: report === 'every' ? 'post-result' : report === 'fail' ? 'notify-on-failure' : 'none' },
        } satisfies CreateAutomationInput)
      let targetGoalId = servesGoalId
      if (!targetGoalId || targetGoalId === NEW_RECURRING_GOAL) {
        const { goal } = await createGoal(workspace.id, {
          title,
          kind: 'ongoing',
          purpose: `Runs “${title}” and keeps its results in one place.`,
          ...(kind === 'task' && projectId ? { projects: [projectId] } : {}),
        })
        targetGoalId = goal.id
        await queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
      }
      const source: GoalLinkable['source'] = kind === 'ask'
        ? { kind: 'job', job: { id: id.slice('job:'.length) } }
        : { kind: 'automation', projectId, automationId: id.split(':').slice(2).join(':') }
      await actions.setGoal({ id, goalId: null, source }, targetGoalId)
      toast(`Added “${title}”. It waits for your yes.`)
      onCreated(id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add the routine')
    }
  }
  const option = (on: boolean, label: string, hint: string, onClick: () => void, disabled?: string) => (
    <button type="button" key={label} disabled={!!disabled} onClick={onClick} aria-pressed={on} className={cn('flex flex-col items-start rounded-lg border px-3 py-2 text-left disabled:opacity-50', on ? 'border-violet bg-violet/10' : 'border-border hover:bg-muted')}>
      <span className="text-ui font-medium">{label}{disabled ? <span className="ml-1.5 text-xs text-muted-foreground">{disabled}</span> : null}</span>
      {hint ? <span className="text-meta text-muted-foreground">{hint}</span> : null}
    </button>
  )
  const select = 'h-8 rounded-md border border-border bg-card px-2 text-meta'
  const workflowEntry = workflows.data?.workflows.find((candidate) => candidate.name === workflow)
  return (
    <div data-slot="routine-editor" className="flex flex-col">
      <SheetHeader className="px-5 pt-5 pb-0">
        <p className="eyebrow text-soft-foreground">New routine</p>
        <SheetTitle className="text-lg">{title}</SheetTitle>
        <SheetDescription asChild>
          <div className="flex flex-wrap items-center gap-2 text-meta">
            <label className="inline-flex items-center gap-1.5">
              <span className="text-soft-foreground">Serves</span>
              <select
                className="h-7 max-w-56 rounded-md border border-border bg-card px-1.5 text-meta text-foreground"
                aria-label="The goal it serves"
                data-slot="new-routine-serves-select"
                value={servesGoalId}
                onChange={(event) => setServesGoalId(event.target.value)}
              >
                {goals.filter((goal) => !goal.done).map((goal) => (
                  <option key={goal.id} value={goal.id}>{goal.title}</option>
                ))}
                <option value={NEW_RECURRING_GOAL}>A new recurring goal for it</option>
              </select>
            </label>
            <span className="text-soft-foreground">· tap a part of the sentence to change it.</span>
          </div>
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-3 px-5 pt-2 pb-6">
        <p data-slot="routine-sentence" className="my-1 text-[15.5px] leading-[2.05]">
          <Chip on={part === 'when'} onClick={() => toggle('when')}>{whenText(when)}</Chip> <Arrow />{' '}
          {kind === 'ask' ? (
            <><Chip on={part === 'what'} onClick={() => toggle('what')}>ask the manager</Chip> <Chip quiet={!!prompt} empty={!prompt} on={part === 'prompt'} onClick={() => toggle('prompt')}>{prompt ? `“${cut(prompt, 70)}”` : 'what should it do?'}</Chip></>
          ) : (
            <><Chip on={part === 'what'} onClick={() => toggle('what')}>run workflow {workflow}</Chip> <W>in</W> <Chip on={part === 'proj'} onClick={() => toggle('proj')}>{projectName}</Chip> <Chip quiet={!!prompt} empty={!prompt} on={part === 'prompt'} onClick={() => toggle('prompt')}>{prompt ? `“${cut(prompt, 50)}”` : 'what should it do?'}</Chip></>
          )}{' '}
          <Arrow /> {report === 'silent' ? <Chip on={part === 'report'} onClick={() => toggle('report')}>stay silent</Chip> : <><W>tell me</W> <Chip on={part === 'report'} onClick={() => toggle('report')}>{REPORT_TEXT[report]}</Chip></>}
        </p>
        {part ? (
          <div data-slot="routine-part-editor" className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3">
            {part === 'when' ? (
              <>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="When">
                  {(['every', 'daily', 'weekdays', 'weekly'] as const).map((k) => (
                    <Button key={k} size="sm" variant={when.k === k ? 'contrast' : 'outline'} disabled={kind === 'ask' && k !== 'every'} aria-pressed={when.k === k} onClick={() => {
                      const at = when.k === 'every' ? '09:00' : when.at
                      setWhen(k === 'every' ? { k, minutes: kind === 'ask' ? 240 : 360 } : k === 'weekly' ? { k, day: 1, at } : { k, at })
                    }}>{{ every: 'Every few', daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly' }[k]}</Button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-meta">
                  {when.k === 'every' ? (
                    <><W>Every</W><select className={select} aria-label="How often" value={when.minutes} onChange={(event) => setWhen({ k: 'every', minutes: Number(event.target.value) })}>
                      {(kind === 'ask' ? ASK_EVERY : TASK_EVERY).map((minutes) => <option key={minutes} value={minutes}>{everyText(minutes).replace(/^Every /, '')}</option>)}
                    </select></>
                  ) : (
                    <>
                      {when.k === 'weekly' ? <><W>Every</W><select className={select} aria-label="Day" value={when.day} onChange={(event) => setWhen({ k: 'weekly', day: Number(event.target.value), at: when.at })}>{DAYS.map((day, index) => <option key={day} value={index + 1}>{day}</option>)}</select></> : <W>{when.k === 'daily' ? 'Every day' : 'Monday to Friday'}</W>}
                      <W>at</W><input type="time" className={select} aria-label="Time" value={when.at} onChange={(event) => setWhen({ ...when, at: event.target.value || when.at })} />
                    </>
                  )}
                </div>
                {kind === 'ask' ? <p className="text-meta text-muted-foreground">The manager repeats on an interval; for a time of day, run a workflow instead.</p> : null}
                {canTask ? <p className="text-meta text-muted-foreground">On a GitHub event instead? <Link className="underline" to={`/p/${encodeURIComponent(projectId)}/automations/new`}>Set it up in the automation editor</Link>.</p> : null}
              </>
            ) : part === 'what' ? (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  {option(kind === 'ask', 'Ask the manager', 'A prompt, answered in the workspace chat. No task and no worktree: the cheapest.', () => pickKind('ask'))}
                  {option(kind === 'task', 'Run a task', 'A workflow in one project, in its own worktree. It shows with your tasks.', () => pickKind('task'), canTask ? undefined : data.automationsOff ? 'Automations are off' : 'No project yet')}
                </div>
                {kind === 'task' ? (
                  <>
                    <label className="flex items-center gap-2 text-meta"><W>Workflow</W>
                      <select className={cn(select, 'min-w-0 flex-1')} value={workflow} onChange={(event) => setWorkflow(event.target.value)} aria-label="Workflow">
                        {(workflows.data?.workflows ?? [{ name: 'quick-task' } as WorkflowCatalogEntry]).map((entry) => <option key={entry.name} value={entry.name}>{entry.name}{entry.description ? ` · ${cut(entry.description, 50)}` : ''}</option>)}
                      </select>
                    </label>
                    {workflowEntry ? <div className="rounded-lg border border-border bg-background px-3 py-2 text-meta"><WorkflowFacts workflow={workflowEntry} /></div> : null}
                  </>
                ) : null}
              </>
            ) : part === 'prompt' ? (
              <>
                <label htmlFor="routine-prompt" className="text-meta font-medium">{kind === 'ask' ? 'What should the manager do each time?' : 'What should the task do each time?'}</label>
                <Textarea id="routine-prompt" rows={3} autoFocus value={prompt} onChange={(event) => { setPrompt(event.target.value); setError('') }} placeholder="e.g. Check #2318 and tell me if its checks or reviews changed" />
              </>
            ) : part === 'proj' ? (
              <>
                <label className="flex items-center gap-2 text-meta"><W>In</W>
                  <select className={select} value={projectId} onChange={(event) => setProjectId(event.target.value)} aria-label="Project">
                    {data.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </label>
                <p className="text-meta text-muted-foreground">One routine runs in one project. For another project, add another routine.</p>
              </>
            ) : (
              <div className="flex flex-col gap-1.5">
                {option(report === 'every', 'After every run', 'One short result in the workspace chat.', () => setReport('every'))}
                {option(report === 'fail', 'Only on failure', 'A failed run, or one that found a problem.', () => setReport('fail'), kind === 'ask' ? 'Manager answers always post' : undefined)}
                {option(report === 'silent', 'Stay silent', 'Nothing in the chat. Runs still show here.', () => setReport('silent'), kind === 'ask' ? 'Manager answers always post' : undefined)}
              </div>
            )}
            <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => setPart(null)}>Done</Button></div>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-meta text-danger">{error}</p> : null}
        <label className="flex flex-col gap-1 text-meta">
          <span className="text-soft-foreground">Name</span>
          <input className="h-8 rounded-md border border-border bg-card px-2" value={title} onChange={(event) => setName(event.target.value || null)} />
        </label>
        <p className="text-meta text-muted-foreground">It is added switched off and waits for your yes on its page.</p>
        <div className="flex gap-2">
          <Button size="sm" disabled={actions.busy} onClick={() => void create()} data-slot="routine-create">Add the routine</Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    </div>
  )
}
