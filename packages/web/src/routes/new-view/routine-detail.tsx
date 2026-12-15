import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangleIcon, ChevronRightIcon, ExternalLinkIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { createGoal, goalQueryKeys } from '@/api/goals'
import { useProjects } from '@/api/queries'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { ScheduleEditor } from '@/components/schedule-editor'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { DEFAULT_BUILDER_SCHEDULE, fallbackEveryMinutes, scheduleForInterval } from '@/lib/schedule-builder'
import { cn } from '@/lib/utils'
import type { TaskState } from '@/lib/task-state'
import { ManagerProjectsContext, ManagerReferenceText } from '@/routes/manager/manager-reference'
import { scheduleSentence, scheduleTimingIssue, type CreateAutomationInput, type ManagerSummary, type WorkflowCatalogEntry } from '@open-mercato/cezar-api-client'

import { useWorkspaceGoals } from './goals-source'
import { useNewViewPhone } from './new-view-shell'
import { ASK_EVERY, REPORT_WORDS, askEvery, distinctRuns, isQuiet, runLog, scheduleOf, schedulesOf, taskEvery, weekLine, type Attention, type When } from './routines-model'
import { automationSettingsPath, workflowPath, workspaceChatPath } from './paths'
import { PickSelect, RunStrip, cut } from './routines-page'
import { RunNowButton } from './run-now-button'
import { editableWhen, everyText, jobSchedule, projectWorkflows, routineKeys, type GoalLinkable, type Routine, type RoutineActions, type RoutineReport, type RoutineRun, type RunReference, type WorkspaceRoutines } from './routines-source'

const NEW_RECURRING_GOAL = '__new_goal__'
/** A routine that serves no goal reports to the workspace itself (`goalId: null`). */
const WORKSPACE_ITSELF = '__workspace__'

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
          <RoutineDetail key={routine.id} workspace={workspace} data={data} routine={routine} actions={actions} attention={attention} onClose={onClose} onMoved={onOpen} onShowOverlap={() => onShowOverlap(routine)} />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ---- one routine ---------------------------------------------------------------------------------

function RoutineDetail({ workspace, data, routine, actions, attention, onClose, onMoved, onShowOverlap }: {
  workspace: ManagerSummary
  data: WorkspaceRoutines
  routine: Routine
  actions: RoutineActions
  attention: Attention | null
  onClose: () => void
  onMoved: (id: string) => void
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
  const act = async <T,>(work: () => Promise<T>, done?: string | ((result: T) => string)) => {
    try {
      const result = await work()
      if (done) toast(typeof done === 'string' ? done : done(result))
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
    if (nextValue === WORKSPACE_ITSELF) {
      if (routine.goalId === null) return
      await actions.setGoal(routine, null)
      toast('Moved to the workspace itself.')
      return
    }
    if (nextValue && nextValue !== routine.goalId) {
      await actions.setGoal(routine, nextValue)
      toast('Moved to its goal.')
    }
  }
  const servesOptions = [
    ...goals.filter((goal) => !goal.done || goal.id === routine.goalId).map((goal) => ({ value: goal.id, label: goal.title })),
    // Goals still loading (or one this list cannot see): the picker still names the stored choice.
    ...(routine.goalId && !goals.some((goal) => goal.id === routine.goalId) ? [{ value: routine.goalId, label: 'Its goal' }] : []),
    { value: WORKSPACE_ITSELF, label: 'The workspace itself' },
    { value: NEW_RECURRING_GOAL, label: 'A new recurring goal for it' },
  ]
  const owner = routine.source.kind === 'job' ? `${workspace.name}’s manager · a manager job` : `the ${routine.source.projectName} project · an automation`
  const scriptSettings = routine.source.kind === 'automation' && routine.source.automationKind === 'schedule'
  const classic = routine.source.kind === 'automation'
    ? automationSettingsPath(routine.source.projectId, routine.source.automationId)
    : workspaceChatPath(workspace.id)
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
            <span className="inline-flex items-center gap-1.5">
              <span className="text-soft-foreground">Serves</span>
              <PickSelect
                className="max-w-56 text-meta"
                label="The goal it serves"
                slot="routine-serves-select"
                value={routine.goalId ?? WORKSPACE_ITSELF}
                disabled={actions.busy}
                options={servesOptions}
                onChange={(next) => void act(() => changeServesGoal(next))}
              />
            </span>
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
            {attention.fix?.action === 'run-now' ? <Button size="sm" variant="ghost" disabled={actions.busy} onClick={() => void act(() => actions.runNow(routine), (result) => (result?.queued ? 'Queued: it runs when the manager’s current turn ends.' : 'Started a run.'))}>{attention.fix.label}</Button> : null}
            {attention.fix?.action === 'open-task' && lastTask ? <Button size="sm" variant="ghost" asChild><Link to={lastTask}>{attention.fix.label}</Link></Button> : null}
            {attention.fix?.action === 'overlap' ? <Button size="sm" variant="ghost" onClick={onShowOverlap}>{attention.fix.label}</Button> : null}
          </div>
        ) : null}
        <Sentence routine={routine} workspace={workspace} data={data} actions={actions} onMoved={onMoved} />
        <div className="flex items-center gap-2">
          {routine.pending ? null : (
            <>
              <Switch checked={routine.on} disabled={actions.busy || !!workspace.inactive && routine.source.kind === 'job'} onCheckedChange={(on) => void act(() => actions.setOn(routine, on))} aria-label="On or paused" />
              <span className="text-meta text-muted-foreground">{routine.on ? 'On' : 'Paused'}</span>
            </>
          )}
          <span className="flex-1" />
          {routine.canRunNow ? <RunNowButton routine={routine} actions={actions} variant="sheet" /> : null}
          <Button size="sm" variant={armed === 'delete' ? 'destructive' : 'ghost'} disabled={actions.busy} onClick={() => {
            if (armed !== 'delete') return setArmed('delete')
            setArmed(null)
            void act(async () => { await actions.remove(routine); onClose() }, `Deleted “${routine.title}”. Its past runs stay in All tasks.`)
          }}>{armed === 'delete' ? 'Press again to delete' : 'Delete'}</Button>
        </div>
        {routine.what.kind === 'task' && routine.source.kind === 'automation' ? <WorkflowBlock workspaceId={workspace.id} projectId={routine.source.projectId} name={routine.what.workflow} /> : (
          <p className="text-meta text-muted-foreground">Answered by {workspace.name}’s manager as its own turn: no task and no worktree.</p>
        )}
        {scriptSettings ? <Link to={classic} className="self-start text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Script and agent settings <span aria-hidden="true">→</span></Link> : null}
        <Runs routine={routine} workspace={workspace} />
        <details className="text-meta">
          <summary className="cursor-pointer text-muted-foreground">More settings</summary>
          <div className="mt-2 flex flex-col gap-1.5">
            <p className="text-muted-foreground">
              {routine.source.kind === 'automation'
                ? `In cezar: an automation in ${routine.source.projectName}.`
                : 'In cezar: a saved prompt of the manager (a manager job), run as its own turn.'}
              {' '}Reports land in {routine.goalId ? 'its goal’s chat' : 'the workspace chat'}.
            </p>
            <p className="text-muted-foreground">{routine.source.kind === 'automation' && routine.source.automationKind !== 'schedule' ? 'What cezar listens to' : 'Schedule'}: <span className="font-mono text-xs">{routine.raw}</span></p>
            {!scriptSettings ? <Link to={classic} className="inline-flex items-center gap-1 text-foreground underline-offset-2 hover:underline">
              {routine.source.kind === 'automation' ? 'Edit every setting in the automation editor' : 'Open the manager’s chat'}<ChevronRightIcon className="size-3" aria-hidden="true" />
            </Link> : null}
          </div>
        </details>
      </div>
    </div>
  )
}

function Chip({ children, quiet, empty, on, onClick, slot }: { children: ReactNode; quiet?: boolean; empty?: boolean; on?: boolean; onClick?: () => void; slot?: string }) {
  const className = cn(
    'inline rounded-lg border border-border bg-card px-2 py-0.5 text-body leading-normal [box-decoration-break:clone]',
    quiet && 'italic',
    empty && 'border-dashed text-muted-foreground',
    on && 'border-violet bg-violet/12',
    onClick && 'cursor-pointer hover:bg-muted',
  )
  return onClick ? <button type="button" className={className} onClick={onClick} aria-expanded={!!on} data-slot={slot}>{children}</button> : <span className={className} data-slot={slot}>{children}</span>
}

const REPORT_TEXT: Record<RoutineReport, string> = { every: 'a summary of every run', fail: 'failures only', silent: 'stay silent' }
const Arrow = () => <span className="text-muted-foreground" aria-hidden="true">→</span>
const W = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>

type SheetPart = 'when' | 'workflow' | 'proj' | 'prompt' | 'report' | null

/**
 * The routine as one sentence (prototype `jobSentence`): when → what runs → how it reports. Each
 * chip opens its picker, and a pick saves at once through the routine's own route.
 */
function Sentence({ routine, workspace, data, actions, onMoved }: {
  routine: Routine
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
  onMoved: (id: string) => void
}) {
  const [part, setPart] = useState<SheetPart>(null)
  const [when, setWhen] = useState<When | null>(routine.whenValue)
  const [prompt, setPrompt] = useState(routine.what.prompt)
  // A save (or another tab) refreshes the routine: the pickers follow what is stored.
  const storedWhen = JSON.stringify(routine.whenValue)
  useEffect(() => setWhen(JSON.parse(storedWhen) as When | null), [storedWhen])
  useEffect(() => setPrompt(routine.what.prompt), [routine.what.prompt])
  const what = routine.what
  const automation = routine.source.kind === 'automation' ? routine.source : null
  const ask = routine.source.kind === 'job'
  const toggle = (next: SheetPart) => setPart(part === next ? null : next)
  const save = async (work: () => Promise<unknown>, done: string): Promise<boolean> => {
    try {
      await work()
      toast(done)
      return true
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That did not save', { tone: 'danger' })
      return false
    }
  }
  const saveWhen = (next: When) => {
    if (JSON.stringify(next) === storedWhen) return
    const before = when
    setWhen(next)
    // A refused save puts the chip back on what is stored.
    void save(() => actions.edit(routine, { when: next }), `“${routine.title}” now runs ${whenText(next).replace(/^E/, 'e')}.`)
      .then((saved) => {
        if (saved) setPart((current) => current === 'when' ? null : current)
        else setWhen((current) => current === next ? before : current)
      })
  }
  const saveWorkflow = (workflow: string) => {
    if (what.kind !== 'task' || workflow === what.workflow) return
    void save(() => actions.edit(routine, { workflow }), `“${routine.title}” now runs ${workflow}.`)
  }
  const saveProject = (projectId: string) => {
    if (!automation || projectId === automation.projectId) return
    const name = data.projects.find((project) => project.id === projectId)?.name ?? projectId
    void save(async () => onMoved(await actions.moveToProject(routine, projectId)), `“${routine.title}” now runs in ${name}.`)
  }
  const saveReport = (report: RoutineReport) => {
    if (report === routine.report) return
    void save(() => actions.setReport(routine, report), report === 'silent' ? `“${routine.title}” stays silent; its runs still show here.` : `“${routine.title}” now reports: ${REPORT_WORDS[report]}.`)
  }
  const promptChanged = prompt.trim() !== what.prompt.trim()
  const savePrompt = () => {
    if (!prompt.trim()) return toast('Write what it should do each time.', { tone: 'danger' })
    if (!promptChanged) return setPart(null)
    void save(async () => { await actions.edit(routine, { prompt: prompt.trim() }); setPart(null) }, 'Saved its instructions.')
  }
  const whenEditable = editableWhen(routine)
  const promptChip = <Chip quiet={!!what.prompt} empty={!what.prompt} on={part === 'prompt'} onClick={() => toggle('prompt')} slot="routine-chip-prompt">{what.prompt ? `“${cut(what.prompt, what.kind === 'ask' ? 70 : 50)}”` : 'what should it do?'}</Chip>
  return (
    <>
      <p data-slot="routine-sentence" className="my-1 text-lead leading-[2.05]">
        <Chip on={part === 'when'} onClick={whenEditable ? () => toggle('when') : undefined} slot="routine-chip-when">{when && whenEditable ? whenText(when) : routine.when}</Chip> <Arrow />{' '}
        {what.kind === 'ask' ? (
          <><Chip>ask the manager</Chip> {promptChip}</>
        ) : (
          <>
            <Chip on={part === 'workflow'} onClick={automation ? () => toggle('workflow') : undefined} slot="routine-chip-workflow">run workflow {what.workflow}</Chip>{' '}
            <W>in</W> <Chip on={part === 'proj'} onClick={automation ? () => toggle('proj') : undefined} slot="routine-chip-project">{what.project}</Chip> {promptChip}
          </>
        )}{' '}
        <Arrow />{' '}
        {routine.report === 'silent' ? null : <><W>tell me</W> </>}
        <Chip on={part === 'report'} onClick={automation ? () => toggle('report') : undefined} slot="routine-chip-report">{REPORT_TEXT[routine.report]}</Chip>
      </p>
      {part ? (
        <div data-slot="routine-part-editor" className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3">
          {part === 'when' && when ? (
            <RoutineWhen value={when} ask={ask} disabled={actions.busy} onSave={saveWhen} />
          ) : part === 'workflow' && automation && what.kind === 'task' ? (
            <WorkflowPicker projectId={automation.projectId} value={what.workflow} disabled={actions.busy} onChange={saveWorkflow} />
          ) : part === 'proj' && automation ? (
            <>
              <ProjectPicker projects={data.projects} value={automation.projectId} disabled={actions.busy} onChange={saveProject} />
              <p className="text-meta text-muted-foreground">It moves with its settings, its goal and how it reports. Its past runs stay in the old project.</p>
            </>
          ) : part === 'prompt' ? (
            <>
              <label htmlFor="routine-sheet-prompt" className="text-meta font-medium">{ask ? 'What should the manager do each time?' : 'What should the task do each time?'}</label>
              <Textarea id="routine-sheet-prompt" rows={5} autoFocus value={prompt} onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) savePrompt() }} />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => { setPrompt(what.prompt); setPart(null) }}>Cancel</Button>
                <Button size="sm" disabled={actions.busy || !promptChanged} onClick={savePrompt} data-slot="routine-prompt-save">Save</Button>
              </div>
            </>
          ) : part === 'report' ? (
            <ReportOptions value={routine.report} ask={ask} disabled={actions.busy} onChange={saveReport} />
          ) : null}
          {part !== 'prompt' && part !== 'when' ? <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => setPart(null)}>Done</Button></div> : null}
        </div>
      ) : null}
    </>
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

/** A run is a task: the shared task-state dot (`TaskStateDot`); a quiet check gets `QuietDot`, never a green one. */
const RUN_STATE: Record<RoutineRun['state'], TaskState> = { done: 'done', nothing: 'done', cancelled: 'cancelled', failed: 'failed', running: 'in_progress', queued: 'queued' }

/** The strip's muted mark for a check that started nothing. */
const QuietDot = () => <span className="mx-[3px] inline-block size-1.5 shrink-0 rounded-full bg-soft-foreground/45" aria-hidden="true" />

/** The runs, each saying where its result went and opening it (scenario `run-dest`); quiet checks fold into one line. */
function Runs({ routine, workspace }: { routine: Routine; workspace: ManagerSummary }) {
  const [open, setOpen] = useState<string | null>(null)
  const [showQuiet, setShowQuiet] = useState(false)
  const listed = distinctRuns(routine.runs)
  const hasQuiet = listed.some(isQuiet)
  const log = runLog(listed, showQuiet, showQuiet ? 30 : 8)
  const runs = log.flatMap((entry) => (entry.kind === 'run' ? [entry.run] : []))
  // A run's `#91` and `[[pr:…]]` resolve against the project it ran in, else the workspace's (the chat's rule).
  const registry = useProjects().data?.projects
  const scope = routine.source.kind === 'automation' ? [routine.source.projectId] : workspace.connectedProjectIds
  const projects = useMemo(() => (registry ?? []).filter((project) => scope.includes(project.id)), [registry, scope.join('\n')])
  const origin = { id: workspace.id, name: workspace.name }
  const words = (text: string) => <ManagerReferenceText text={text} origin={origin} />
  const row = (run: RoutineRun) => (
    <div key={run.id} className="border-t border-border last:border-b">
      {/* The toggle covers the row from behind, so the summary's chips stay links of their own. */}
      <div className="relative flex items-center gap-2 pr-0.5 hover:bg-muted">
        <button type="button" onClick={() => setOpen(open === run.id ? null : run.id)} aria-expanded={open === run.id} aria-label={`${when(run.at)} · ${run.manual ? 'Manual · ' : ''}${run.text}`} className="absolute inset-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
        <div className="pointer-events-none flex min-w-0 flex-1 items-center gap-2.5 px-0.5 py-2 text-left text-ui [&_a]:pointer-events-auto">
          {isQuiet(run) ? <QuietDot /> : <TaskStateDot state={RUN_STATE[run.state]} />}
          <span className="min-w-[92px] shrink-0 text-xs text-muted-foreground">{when(run.at)}</span>
          {run.manual ? <span data-slot="routine-run-manual" className="shrink-0 rounded-full border border-border px-1.5 text-xs text-muted-foreground">Manual</span> : null}
          <span className={cn('min-w-0 flex-1 truncate', isQuiet(run) && 'text-muted-foreground')}>
            {run.said ? words(run.said) : run.text}
            {isQuiet(run) ? null : <span className="block truncate text-xs text-muted-foreground">{run.dest.reference ? (run.dest.reference.kind === 'PR' ? 'Pull request' : 'Issue') : run.dest.label}</span>}
          </span>
        </div>
        {run.dest.reference && !mentions(run.said ?? run.text, run.dest.reference.number) ? <span className="relative z-10 inline-flex"><RunReferenceChip reference={run.dest.reference} title={routine.title} /></span> : null}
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
  )
  return (
    <ManagerProjectsContext.Provider value={projects}>
    <div data-slot="routine-runs">
      <h4 className="mb-1 flex items-center gap-1 text-ui font-semibold">
        Runs <TaskStateLegendButton />
        {hasQuiet ? (
          <Button size="sm" variant="ghost" className="ml-auto h-6 px-1.5 text-xs font-normal text-muted-foreground" aria-pressed={showQuiet} onClick={() => setShowQuiet(!showQuiet)}>
            {showQuiet ? 'Hide quiet checks' : 'Show quiet checks'}
          </Button>
        ) : null}
      </h4>
      {routine.runs.length ? (
        <>
          <p className="mb-1 text-meta text-muted-foreground">{weekLine(routine)}</p>
          <div className="mb-2"><RunStrip states={listed.slice(0, 30).reverse().map((run) => run.state)} /></div>
        </>
      ) : null}
      {log.length === 0 ? <p className="text-meta text-muted-foreground">Not run yet.</p> : (
      <ReferenceStatusProvider requests={runReferenceRequests(runs)}>
      {log.map((entry) => entry.kind === 'quiet' ? (
        <p key={`quiet:${entry.lastAt}`} data-slot="routine-quiet-checks" className="flex items-center gap-2.5 border-t border-border px-0.5 py-1.5 text-xs text-muted-foreground last:border-b">
          <QuietDot />
          {entry.count} quiet {entry.count === 1 ? 'check' : 'checks'} · last {when(entry.lastAt)}
        </p>
      ) : row(entry.run))}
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

export function whenText(when: When): string {
  if (when.k === 'every') return everyText(when.minutes)
  const { schedules, timeZone } = schedulesOf(when)
  const sentence = scheduleSentence({ schedules })
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}${timeZone ? ` (${timeZone})` : ''}`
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
  const [when, setWhen] = useState<When>({ k: 'schedule', schedules: [{ ...DEFAULT_BUILDER_SCHEDULE }] })
  const [prompt, setPrompt] = useState('')
  const [projectId, setProjectId] = useState(data.projects[0]?.id ?? '')
  const [workflow, setWorkflow] = useState('quick-task')
  // The editor opens on "ask the manager", whose answers always post.
  const [report, setReport] = useState<RoutineReport>('every')
  const [name, setName] = useState<string | null>(null)
  const [part, setPart] = useState<Part>('prompt')
  const [error, setError] = useState('')
  // What a failed create already made: a retry files it instead of adding a duplicate routine or goal.
  const made = useRef<{ id: string; source: GoalLinkable['source']; goalId?: string } | null>(null)
  const projectName = data.projects.find((project) => project.id === projectId)?.name ?? projectId
  const title = name ?? nameFrom(prompt, kind === 'task' ? workflow : null)
  const toggle = (next: Part) => setPart(part === next ? null : next)
  const pickKind = (next: 'ask' | 'task') => {
    setKind(next)
    // A job repeats: an interval snaps to the job's choices, a one-time run falls back to one.
    if (next === 'ask' && when.k === 'every') setWhen({ k: 'every', minutes: askEvery(when.minutes) })
    if (next === 'ask' && schedulesOf(when).schedules.some((schedule) => schedule.type === 'once')) setWhen({ k: 'every', minutes: 240 })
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
      if (!made.current) {
        const id = kind === 'ask'
          ? await actions.createJob({ name: title, prompt: prompt.trim(), ...(when.k === 'every' ? { everyMinutes: when.minutes } : jobSchedule(when)) })
          : await actions.createAutomation(projectId, {
          name: title,
          kind: 'schedule',
          schedule: scheduleOf(when),
          ...(schedulesOf(when).schedules.length > 1 ? { schedules: schedulesOf(when).schedules } : {}),
          ...(schedulesOf(when).timeZone ? { timeZone: schedulesOf(when).timeZone } : {}),
          task: { prompt: prompt.trim(), ...(workflow !== 'quick-task' ? { workflow } : {}) },
          report: { managerId: workspace.id, mode: report === 'every' ? 'post-result' : report === 'fail' ? 'notify-on-failure' : 'none' },
        } satisfies CreateAutomationInput)
        made.current = {
          id,
          source: kind === 'ask'
            ? { kind: 'job', job: { id: id.slice('job:'.length) } }
            : { kind: 'automation', projectId, automationId: id.split(':').slice(2).join(':') },
        }
      }
      const created = made.current
      let targetGoalId = servesGoalId
      if (!targetGoalId || targetGoalId === NEW_RECURRING_GOAL) {
        targetGoalId = created.goalId ?? await createGoal(workspace.id, {
          title,
          kind: 'ongoing',
          purpose: `Runs “${title}” and keeps its results in one place.`,
          ...(kind === 'task' && projectId ? { projects: [projectId] } : {}),
        }).then(({ goal }) => goal.id)
        created.goalId = targetGoalId
        await queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
      }
      await actions.setGoal({ id: created.id, goalId: null, source: created.source }, targetGoalId)
      made.current = null
      toast(`Added “${title}”. It waits for your yes.`)
      onCreated(created.id)
    } catch (cause) {
      const why = cause instanceof Error ? cause.message : 'Could not add the routine'
      setError(made.current ? `Added the routine, but could not file it under its goal: ${why} Press Add again to retry.` : why)
    }
  }
  return (
    <div data-slot="routine-editor" className="flex flex-col">
      <SheetHeader className="px-5 pt-5 pb-0">
        <p className="eyebrow text-soft-foreground">New routine</p>
        <SheetTitle className="text-lg">{title}</SheetTitle>
        <SheetDescription asChild>
          <div className="flex flex-wrap items-center gap-2 text-meta">
            <span className="inline-flex items-center gap-1.5">
              <span className="text-soft-foreground">Serves</span>
              <PickSelect
                className="max-w-56 text-meta"
                label="The goal it serves"
                slot="new-routine-serves-select"
                value={servesGoalId}
                options={[
                  ...goals.filter((goal) => !goal.done).map((goal) => ({ value: goal.id, label: goal.title })),
                  ...(servesGoalId !== NEW_RECURRING_GOAL && !goals.some((goal) => goal.id === servesGoalId) ? [{ value: servesGoalId, label: 'Its goal' }] : []),
                  { value: NEW_RECURRING_GOAL, label: 'A new recurring goal for it' },
                ]}
                onChange={setServesGoalId}
              />
            </span>
            <span className="text-soft-foreground">· tap a part of the sentence to change it.</span>
          </div>
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-3 px-5 pt-2 pb-6">
        <p data-slot="routine-sentence" className="my-1 text-lead leading-[2.05]">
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
                <RoutineWhen value={when} ask={kind === 'ask'} onChange={setWhen} />
                {canTask ? <p className="text-meta text-muted-foreground">On a GitHub event instead? <Link className="underline" to={`/p/${encodeURIComponent(projectId)}/automations/new`}>Set it up in the automation editor</Link>.</p> : null}
              </>
            ) : part === 'what' ? (
              <>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Option on={kind === 'ask'} label="Ask the manager" hint="A prompt, answered in the workspace chat. No task and no worktree: the cheapest." onClick={() => pickKind('ask')} />
                  <Option on={kind === 'task'} label="Run a task" hint="A workflow in one project, in its own worktree. It shows with your tasks." onClick={() => pickKind('task')} disabled={canTask ? false : data.automationsOff ? 'Automations are off' : 'No project yet'} />
                </div>
                {kind === 'task' ? <WorkflowPicker projectId={projectId} value={workflow} onChange={setWorkflow} /> : null}
              </>
            ) : part === 'prompt' ? (
              <>
                <label htmlFor="routine-prompt" className="text-meta font-medium">{kind === 'ask' ? 'What should the manager do each time?' : 'What should the task do each time?'}</label>
                <Textarea id="routine-prompt" rows={3} autoFocus value={prompt} onChange={(event) => { setPrompt(event.target.value); setError('') }} placeholder="e.g. Check PR 2318 and tell me if its checks or reviews changed" />
              </>
            ) : part === 'proj' ? (
              <>
                <ProjectPicker projects={data.projects} value={projectId} onChange={setProjectId} />
                <p className="text-meta text-muted-foreground">One routine runs in one project. For another project, add another routine.</p>
              </>
            ) : (
              <ReportOptions value={report} ask={kind === 'ask'} onChange={setReport} />
            )}
            {part !== 'when' ? <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => setPart(null)}>Done</Button></div> : null}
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

// ---- the sentence's pickers: the new-routine editor and the routine sheet share them -------------

const PICK = 'h-8 text-meta'

/** `disabled`: `true` while saving; a string says why it cannot be picked. */
function Option({ on, label, hint, onClick, disabled }: { on: boolean; label: string; hint: string; onClick: () => void; disabled?: string | boolean }) {
  return (
    <button type="button" disabled={!!disabled} onClick={onClick} aria-pressed={on} className={cn('flex flex-col items-start rounded-lg border px-3 py-2 text-left disabled:opacity-50', on ? 'border-violet bg-violet/10' : 'border-border hover:bg-muted')}>
      <span className="text-ui font-medium">{label}{typeof disabled === 'string' ? <span className="ml-1.5 text-xs text-muted-foreground">{disabled}</span> : null}</span>
      {hint ? <span className="text-meta text-muted-foreground">{hint}</span> : null}
    </button>
  )
}

const machineZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/**
 * The routine's "when": the schedule Builder (spec 2026-12-15-cron-schedules). A job saved on an
 * interval keeps it until the user sets a schedule. With `onSave` (the routine sheet) edits wait for
 * one Save; with `onChange` (a new routine) they apply at once.
 */
export function RoutineWhen({ value, ask, disabled, onSave, onChange }: { value: When; ask: boolean; disabled?: boolean; onSave?: (next: When) => void; onChange?: (next: When) => void }) {
  const [draft, setDraft] = useState<When>(value)
  const stored = JSON.stringify(value)
  useEffect(() => setDraft(JSON.parse(stored) as When), [stored])
  const edit = (next: When) => (onSave ? setDraft(next) : onChange?.(next))
  const current = onSave ? draft : value
  const changed = JSON.stringify(current) !== stored
  const schedule = schedulesOf(current)
  const scheduleKey = JSON.stringify(schedule.schedules)
  const machineTimeZone = machineZone()
  const timeZone = schedule.timeZone ?? machineTimeZone
  const valid = useMemo(() => {
    if (current.k === 'every') return true
    if (ask && schedule.schedules.some((s) => s.type === 'once')) return false
    return schedule.schedules[0]?.type === 'once' || scheduleTimingIssue(schedule, timeZone) === null
  }, [ask, current.k, scheduleKey, timeZone]) // eslint-disable-line react-hooks/exhaustive-deps -- scheduleKey tracks the schedule contents.
  return (
    <div data-slot="routine-when" className="flex flex-col gap-3">
      {ask && current.k === 'every' ? (
        <p data-slot="routine-when-interval" className="m-0 flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
          Runs every
          <PickSelect className="h-8 text-meta" label="How often" disabled={disabled} value={String(current.minutes)} onChange={(next) => edit({ k: 'every', minutes: Number(next) })}
            options={everyChoices(ASK_EVERY, current.minutes).map((minutes) => ({ value: String(minutes), label: everyText(minutes).replace(/^Every /, '') }))} />
          counted from its last run.
          <Button size="sm" variant="outline" disabled={disabled} onClick={() => edit({ k: 'schedule', schedules: scheduleForInterval(current.minutes) })}>Set a schedule</Button>
        </p>
      ) : (
        <fieldset disabled={disabled} className="min-w-0">
          <ScheduleEditor
            allowOnce={!ask}
            machineTimeZone={machineTimeZone}
            value={schedule}
            onChange={(next) => edit({ k: 'schedule', schedules: next.schedules, ...(next.timeZone ? { timeZone: next.timeZone } : {}) })}
            onUseInterval={ask ? () => edit({ k: 'every', minutes: askEvery(fallbackEveryMinutes(schedule.schedules)) }) : undefined}
          />
        </fieldset>
      )}
      {onSave ? (
        <div className="flex justify-end">
          <Button size="sm" disabled={disabled || !changed || !valid} onClick={() => onSave(current)} data-slot="routine-when-save">Save schedule</Button>
        </div>
      ) : null}
    </div>
  )
}

/** The offered intervals, plus a stored one they lack (a week, set elsewhere), so the picker never lies. */
export function everyChoices(offered: readonly number[], current: number): number[] {
  return offered.includes(current) ? [...offered] : [...offered, current].sort((a, b) => a - b)
}

/** The project's workflows, with what the picked one may do. */
function WorkflowPicker({ projectId, value, disabled, onChange }: { projectId: string; value: string; disabled?: boolean; onChange: (workflow: string) => void }) {
  const workflows = useQuery({
    queryKey: routineKeys.workflows(projectId),
    queryFn: ({ signal }) => projectWorkflows(projectId, signal),
    enabled: !!projectId,
    staleTime: 60_000,
  })
  const list = workflows.data?.workflows ?? [{ name: 'quick-task' } as WorkflowCatalogEntry]
  // A workflow the project no longer has still shows, so the select never lies about the saved one.
  const options = list.some((entry) => entry.name === value) ? list : [...list, { name: value } as WorkflowCatalogEntry]
  const entry = workflows.data?.workflows.find((candidate) => candidate.name === value)
  return (
    <>
      <div className="flex items-center gap-2 text-meta"><W>Workflow</W>
        <PickSelect className={cn(PICK, 'min-w-0 flex-1')} value={value} disabled={disabled} onChange={onChange} label="Workflow"
          options={options.map((option) => ({ value: option.name, label: `${option.name}${option.description ? ` · ${cut(option.description, 50)}` : ''}` }))} />
      </div>
      {entry ? <div className="rounded-lg border border-border bg-background px-3 py-2 text-meta"><WorkflowFacts workflow={entry} /></div> : null}
    </>
  )
}

function ProjectPicker({ projects, value, disabled, onChange }: { projects: WorkspaceRoutines['projects']; value: string; disabled?: boolean; onChange: (projectId: string) => void }) {
  return (
    <div className="flex items-center gap-2 text-meta"><W>In</W>
      <PickSelect className={cn(PICK, 'min-w-0')} value={value} disabled={disabled} onChange={onChange} label="Project"
        options={[
          ...(projects.some((project) => project.id === value) || !value ? [] : [{ value, label: value }]),
          ...projects.map((project) => ({ value: project.id, label: project.name })),
        ]} />
    </div>
  )
}

/** Summary / failures only / silent: the row's report choice (#uc=goal-routines), as buttons with hints. */
function ReportOptions({ value, ask, disabled, onChange }: { value: RoutineReport; ask: boolean; disabled?: boolean; onChange: (report: RoutineReport) => void }) {
  const always = ask ? 'Manager answers always post' : !!disabled
  return (
    <div className="flex flex-col gap-1.5" role="group" aria-label="How it reports">
      <Option on={value === 'every'} label="Summary" hint="A few lines in the chat after every run, with its task." onClick={() => onChange('every')} disabled={!!disabled} />
      <Option on={value === 'fail'} label="Failures only" hint="A failed or cancelled run." onClick={() => onChange('fail')} disabled={always} />
      <Option on={value === 'silent'} label="Silent" hint="Nothing in the chat. Runs still show here." onClick={() => onChange('silent')} disabled={always} />
    </div>
  )
}
