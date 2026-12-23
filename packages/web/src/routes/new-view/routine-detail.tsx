import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangleIcon, ChevronRightIcon, ExternalLinkIcon, SparklesIcon } from 'lucide-react'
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
import { PREPARE_AGENT_WHEN_LABELS, scheduleSentence, scheduleTimingIssue, scriptNeedsApproval, type CreateAutomationInput, type ManagerSummary, type PrepareInput, type WorkflowCatalogEntry } from '@open-mercato/cezar-api-client'

import { fromDefinition } from '@/routes/automations/editor-draft'
import { EditorPrepare, prepareModeOf } from '@/routes/automations/editor-prepare'
import { ScriptOutput } from '@/routes/automations/automation-run-details'
import { ScriptReview, scriptReviewBlocked, scriptReviewOf } from '@/routes/automations/script-review'

import { useWorkspaceGoals } from './goals-source'
import { useNewViewPhone } from './new-view-shell'
import { answeredPauseText, ASK_EVERY, REPORT_WORDS, answeredPause, askEvery, distinctRuns, isQuiet, needsYou, openFailure, runLog, waitingWords, scheduleOf, schedulesOf, taskEvery, weekLine, type Attention, type When } from './routines-model'
import { automationSettingsPath, newRoutinePath, routinePath, workspaceChatPath } from './paths'
import { PickSelect, RunStrip, cut } from './routines-page'
import { RunNowButton } from './run-now-button'
import { RowMenu, type RowMenuItem } from './row-menu'
import { RoutinePrepareEditor, useRoutineRunLog, useRoutineScript, useRoutineScriptFiles } from './routine-script'
import { RoutineScriptCard } from './routine-scripts-ui'
import { formatTokensK, RoutineCostSection } from './routine-cost'
import { nextRunStatus } from './goal/goal-routine-model'
import { RoutineSteps, stepSkills } from './routine-steps'
import { reposChipText, RoutineRepos } from './routine-repos'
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
  editAction = false,
  onCloseAction,
  optimizeAction = false,
  onCloseOptimize,
  startWithScript = false,
  onClose,
  onOpen,
  onShowOverlap,
  fullPageHref,
  routineHref,
}: {
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
  selected: string | null
  goalId: string | null
  attention: Attention | null
  editAction?: boolean
  onCloseAction?: () => void
  /** Opened from a row's "Optimize usage": the Cost section starts on its confirm. */
  optimizeAction?: boolean
  onCloseOptimize?: () => void
  startWithScript?: boolean
  onClose: () => void
  onOpen: (id: string) => void
  onShowOverlap: (routine: Routine) => void
  /** Opened in place (the goal's side card): a small link to the same routine on the Routines page. */
  fullPageHref?: (id: string) => string
  /** Where a link to another routine goes; defaults to the Routines page. */
  routineHref?: (id: string) => string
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
          <RoutineEditor key={`${goalId}:${startWithScript}`} startWithScript={startWithScript} workspace={workspace} data={data} actions={actions} goalId={goalId} onCreated={onOpen} onCancel={onClose} />
        ) : routine ? (
          <RoutineDetail key={routine.id} {...(fullPageHref ? { fullPageHref: fullPageHref(routine.id) } : {})} {...(routineHref ? { routineHref } : {})} editAction={editAction} onCloseAction={onCloseAction} optimizeAction={optimizeAction} onCloseOptimize={onCloseOptimize} workspace={workspace} data={data} routine={routine} actions={actions} attention={attention} onClose={onClose} onMoved={onOpen} onShowOverlap={() => onShowOverlap(routine)} />
        ) : null}
      </SheetContent>
    </Sheet>
  )
}

// ---- one routine ---------------------------------------------------------------------------------

function RoutineDetail({ workspace, data, routine, actions, attention, editAction, onCloseAction, optimizeAction = false, onCloseOptimize, onClose, onMoved, onShowOverlap, fullPageHref, routineHref }: {
  fullPageHref?: string
  routineHref?: (id: string) => string
  optimizeAction?: boolean
  onCloseOptimize?: () => void
  workspace: ManagerSummary
  data: WorkspaceRoutines
  routine: Routine
  actions: RoutineActions
  attention: Attention | null
  editAction: boolean
  onCloseAction?: () => void
  onClose: () => void
  onMoved: (id: string) => void
  onShowOverlap: () => void
}) {
  const [armed, setArmed] = useState<'enable' | 'delete' | 'delete-originals' | null>(null)
  // Bumped by "Optimize usage" (here or a row's menu): the Cost section opens its confirm.
  const [optimizeAsk, setOptimizeAsk] = useState(0)
  // `?action=optimize` may arrive with the sheet already open: act on every arrival, then clear it.
  const closeOptimize = useRef(onCloseOptimize)
  closeOptimize.current = onCloseOptimize
  useEffect(() => {
    if (!optimizeAction) return
    setOptimizeAsk((n) => n + 1)
    closeOptimize.current?.()
  }, [optimizeAction])
  const [menuOpen, setMenuOpen] = useState(false)
  const menuItems: RowMenuItem[] = [
    { key: 'optimize', label: 'Optimize usage', icon: SparklesIcon, slot: 'routine-sheet-menu-optimize', onSelect: () => setOptimizeAsk((n) => n + 1) },
  ]
  // "Start from now" (spec 2026-12-16 § 5): a routine across projects marks today's items as seen when turned on.
  const [startFromNow, setStartFromNow] = useState(true)
  const across = !!routine.projectIds && routine.projectIds.length > 1
  // § 6.5: the routines Combine replaced can be deleted from here for 30 days.
  // Only originals still paused: one the user turned back on is theirs again, never deleted from here.
  const originals = data.routines.filter((other) => other.replacedBy === routine.id && !other.on)
  const canDeleteOriginals = originals.length > 0 && !!routine.createdAt && Date.now() - Date.parse(routine.createdAt) < 30 * 24 * 60 * 60 * 1_000
  const { goals } = useWorkspaceGoals(workspace.id)
  const queryClient = useQueryClient()
  const script = useRoutineScript(routine)
  const scriptMode = routine.what.kind === 'task' ? routine.what.prepareMode : undefined
  const projectAutomation = routine.source.kind === 'automation' ? routine.source : undefined
  const savedScript = script.data?.automation.prepare
  const scriptRevision = script.data?.automation.revision
  const scriptChange = script.data?.state?.scriptChange
  // A script-change pause holds until approved, even if the routine still reads as on: never a plain On.
  const held = !!scriptMode && (!routine.on || !!scriptChange)
  const review = held && !routine.pausedWithGoal && data.canEditScripts === true
  const files = useRoutineScriptFiles(projectAutomation?.projectId, projectAutomation?.automationId, scriptRevision, scriptChange?.at, review && !!savedScript)
  const canApprove = !scriptMode || review && !!savedScript && !script.isError && !script.isFetching && files.isSuccess && !files.isFetching && !scriptReviewBlocked(files.data?.projects)
  const canRun = routine.canRunNow && (!scriptMode || !!savedScript && !scriptNeedsApproval(savedScript, scriptChange))
  // A converted routine waits for its script approval inside Cost (prototype `approvalView`).
  const approveInCost = review && !across && routine.conversion?.status === 'applied' && !!routine.conversion.appliedChoice && routine.conversion.appliedChoice !== 'trim'
  useEffect(() => {
    setArmed(current => current === 'enable' ? null : current)
  }, [script.data?.automation.revision, files.dataUpdatedAt])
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
  const approve = async () => {
    if (!scriptMode) return actions.setOn(routine, true)
    if (!canApprove || !files.data || scriptRevision === undefined) throw new Error('Review the current script before approving it again.')
    try {
      const review = scriptReviewOf(scriptRevision, files.data.files, files.data.projects)
      await (across ? actions.setOn(routine, true, review, { startFromNow }) : actions.setOn(routine, true, review))
    } catch (error) {
      void script.refetch()
      void files.refetch()
      throw error
    }
  }
  // One Serves change at a time: a second pick would unlink from a stale goal or create a second goal.
  const serving = useRef(false)
  const [servingNow, setServingNow] = useState(false)
  const changeServesGoal = async (nextValue: string) => {
    if (serving.current) return
    serving.current = true
    setServingNow(true)
    try { await changeServesGoalOnce(nextValue) } finally { serving.current = false; setServingNow(false) }
  }
  const changeServesGoalOnce = async (nextValue: string) => {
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
  const projectSchedule = routine.source.kind === 'automation' && routine.source.automationKind === 'schedule'
  const classic = routine.source.kind === 'automation'
    ? automationSettingsPath(routine.source.projectId, routine.source.automationId)
    : workspaceChatPath(workspace.id)
  const status = routine.pending ? null : routine.on
    ? routine.nextRunAt ? nextRunStatus(routine.nextRunAt) : routine.source.kind === 'job' ? `On · ${routine.when.toLowerCase()}` : 'On'
    : 'Paused'
  const lastTask = routine.runs.find((run) => run.dest.to)?.dest.to
  // A run started from here answers the failure at once, before the new run is listed.
  const [rerunOf, setRerunOf] = useState<string | null>(null)
  const failure = openFailure(routine)
  const rerun = () => setRerunOf(failure?.id ?? null)
  const shownAttention = failure && rerunOf === failure.id ? null : attention
  return (
    <div data-slot="routine-detail" className="flex flex-col">
      <SheetHeader className="px-5 pt-5 pb-0">
        <div className="flex items-center gap-2">
          <p className="eyebrow flex-1 text-soft-foreground">Routine</p>
          {fullPageHref ? <Link data-slot="routine-open-full" to={fullPageHref} className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Open in Routines</Link> : null}
        </div>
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
                disabled={actions.busy || servingNow || !!routine.goalMove}
                options={servesOptions}
                onChange={(next) => void act(() => changeServesGoal(next))}
              />
            </span>
            <span><span className="text-soft-foreground">Owned by </span>{owner}</span>
          </div>
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-3 px-5 pt-3 pb-6">
        {review && scriptChange ? <p role="alert" className="text-meta text-warning">{scriptChange.currentSha256 ? `${scriptChange.path} changed since approval.` : `${scriptChange.path} is missing.`}</p> : null}
        {review && savedScript && files.data && !approveInCost ? <ScriptReview command={savedScript.run} files={files.data.files} {...(files.data.projects ? { projects: files.data.projects } : {})} {...(projectAutomation ? { home: projectAutomation.projectId } : {})} /> : null}
        {review && !script.isError && !files.isError && (script.isPending || !!savedScript && !files.data) ? <p className="text-meta text-muted-foreground">Reading the command and repository files…</p> : null}
        {review && script.isSuccess && !savedScript ? <p role="alert" className="text-meta text-danger">This automation has no script to approve. <button type="button" className="underline" onClick={() => void script.refetch()}>Reload script</button></p> : null}
        {review && files.isError ? <p role="alert" className="text-meta text-danger">{files.error.message} <button type="button" className="underline" onClick={() => void files.refetch()}>Reload files</button></p> : null}
        {held && !data.canEditScripts ? <p className="text-meta text-muted-foreground">Approve this script in the local cockpit.</p> : null}
        {scriptMode && script.isError ? <p role="alert" className="text-meta text-danger">{script.error.message} <button type="button" className="underline" onClick={() => void script.refetch()}>Reload script</button></p> : null}
        {routine.replacedBy ? <p data-slot="routine-replaced" className="text-meta text-muted-foreground">Replaced: Combine folded it into <Link className="text-foreground underline underline-offset-2" to={routineHref ? routineHref(routine.replacedBy) : routinePath(workspace.id, routine.replacedBy)}>one routine across projects</Link>. {routine.on ? 'It was turned back on, so both run.' : 'It stays paused and keeps its history.'}</p> : null}
        {routine.projectIds && routine.projectIds.length > 1 ? <p data-slot="routine-projects" className="text-meta text-muted-foreground">{routine.reposRunIn === 'once'
          ? <>Checks {listNames(routine.what.kind === 'task' ? routine.what.project.split(', ') : routine.projectIds)} in one script run. Each PR’s task starts in its own repo and shows in this goal.</>
          : <>Runs in {routine.what.kind === 'task' ? routine.what.project : routine.projectIds.join(', ')}. The script runs in each; every task starts in its own project and shows in this goal.</>}</p> : null}
        {canDeleteOriginals ? (
          <p data-slot="routine-delete-originals" className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
            <span className="flex-1">It replaced {originals.length === 1 ? '1 routine' : `${originals.length} routines`}, paused and kept.</span>
            <Button size="sm" variant={armed === 'delete-originals' ? 'destructive' : 'ghost'} disabled={actions.busy} onClick={() => {
              if (armed !== 'delete-originals') return setArmed('delete-originals')
              setArmed(null)
              void act(async () => { for (const original of originals) await actions.remove(original) }, originals.length === 1 ? 'Deleted the original routine.' : `Deleted the ${originals.length} original routines.`)
            }}>{armed === 'delete-originals' ? 'Press again to delete them' : 'Delete the originals'}</Button>
          </p>
        ) : null}
        {routine.pausedWithGoal ? <p className="text-meta text-muted-foreground">Paused with its goal. Reopening the goal offers to resume it.</p> : (routine.pending || held) && !approveInCost ? (
          <p className="flex flex-wrap items-center gap-2 text-ui">
            {routine.pending ? 'Off until you say yes.' : 'Paused.'}
            <Button size="sm" variant={armed === 'enable' ? 'contrast' : 'primary'} disabled={actions.busy || !canApprove} onClick={() => {
              if (armed !== 'enable') return setArmed('enable')
              setArmed(null)
              void act(approve, `“${routine.title}” is on.`)
            }} data-slot="routine-enable">
              {armed === 'enable' ? 'Press again to turn it on' : scriptMode ? 'Approve script' : 'Turn on'}
            </Button>
            {across ? (
              <label data-slot="routine-start-from-now" className="flex basis-full items-center gap-1.5 text-meta text-muted-foreground">
                <input type="checkbox" checked={startFromNow} onChange={(event) => setStartFromNow(event.target.checked)} />
                Start from now: the first round marks what the script finds as seen, so only new items start a task.
              </label>
            ) : null}
          </p>
        ) : <p data-slot="routine-status" className="text-meta text-muted-foreground">{status}</p>}
        {shownAttention && shownAttention.tone !== 'ask' ? (
          <div data-slot="routine-attention" className={cn('flex items-center gap-2.5 rounded-lg px-3 py-2 text-meta', shownAttention.tone === 'bad' ? 'bg-danger-strong/12' : 'bg-pending/12')}>
            <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="flex-1">{shownAttention.text}</span>
            {shownAttention.fix?.action === 'run-now' && canRun ? <Button size="sm" variant="ghost" disabled={actions.busy} onClick={() => void act(async () => { const result = await actions.runNow(routine); rerun(); return result }, (result) => (result?.queued ? 'Queued: it runs when the manager’s current turn ends.' : 'Started a run.'))}>{shownAttention.fix.label}</Button> : null}
            {shownAttention.fix?.action === 'open-task' && lastTask ? <Button size="sm" variant="ghost" asChild><Link to={lastTask}>{shownAttention.fix.label}</Link></Button> : null}
            {shownAttention.fix?.action === 'overlap' ? <Button size="sm" variant="ghost" onClick={onShowOverlap}>{shownAttention.fix.label}</Button> : null}
          </div>
        ) : null}
        <Sentence editAction={editAction} onCloseAction={onCloseAction} script={script} routine={routine} workspace={workspace} data={data} actions={actions} onMoved={onMoved} />
        <div className="flex items-center gap-2">
          {routine.pending || held ? null : (
            <>
              <Switch checked={routine.on} disabled={actions.busy || !!workspace.inactive && routine.source.kind === 'job'} onCheckedChange={(on) => void act(() => actions.setOn(routine, on))} aria-label="On or paused" />
              <span className="text-meta text-muted-foreground">{routine.on ? 'On' : 'Paused'}</span>
            </>
          )}
          <span className="flex-1" />
          {canRun ? <RunNowButton routine={routine} actions={actions} variant="sheet" onStarted={rerun} /> : null}
          <RowMenu label={`More actions for “${routine.title}”`} title={routine.title} items={menuItems} open={menuOpen} onOpenChange={setMenuOpen} reveal={null} triggerSlot="routine-sheet-menu-trigger" />
          <Button size="sm" variant={armed === 'delete' ? 'destructive' : 'ghost'} disabled={actions.busy} onClick={() => {
            if (armed !== 'delete') return setArmed('delete')
            setArmed(null)
            void act(async () => { await actions.remove(routine); onClose() }, `Deleted “${routine.title}”. Its past runs stay in All tasks.`)
          }}>{armed === 'delete' ? 'Press again to delete' : 'Delete'}</Button>
        </div>
        <RoutineCostSection
          routine={routine}
          workspaceId={workspace.id}
          canEditScripts={data.canEditScripts === true}
          currentPrompt={routine.what.kind === 'task' ? routine.what.prompt : routine.source.kind === 'job' ? routine.source.job.prompt : ''}
          currentModel={script.data?.automation.task.model}
          currentPrepareRun={savedScript?.run}
          approval={approveInCost ? (
            <div className="flex flex-col gap-2">
              {savedScript && files.data ? <ScriptReview command={savedScript.run} files={files.data.files} {...(files.data.projects ? { projects: files.data.projects } : {})} {...(projectAutomation ? { home: projectAutomation.projectId } : {})} /> : <p className="text-meta text-muted-foreground">Reading the command and repository files…</p>}
              {savedScript ? (
                <p className="text-meta" data-slot="routine-cost-agent-starts">
                  <span className="text-muted-foreground">Agent starts </span>{PREPARE_AGENT_WHEN_LABELS[savedScript.agentWhen ?? 'output']}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant={armed === 'enable' ? 'contrast' : 'primary'} disabled={actions.busy || !canApprove} data-slot="routine-cost-approve-script" onClick={() => {
                  if (armed !== 'enable') return setArmed('enable')
                  setArmed(null)
                  void act(approve, `“${routine.title}” is on.`)
                }}>
                  {armed === 'enable' ? 'Press again to turn it on' : 'Approve and turn on'}
                </Button>
                <Button size="sm" variant="ghost" data-slot="routine-cost-keep-paused" onClick={() => {
                  setArmed(null)
                  onClose()
                  toast('Kept paused. Approve the script here whenever you are ready.')
                }}>Keep paused</Button>
              </div>
            </div>
          ) : undefined}
          requestConfirm={optimizeAsk}
        />
        {routine.source.kind === 'job' ? (
          <p className="text-meta text-muted-foreground">
            A manager job runs a saved prompt in the manager’s chat. Scripts run in a project routine.{' '}
            {!data.automationsOff && data.canEditScripts && data.projects.length ? <Link className="text-foreground underline underline-offset-2" to={newRoutinePath(workspace.id, routine.goalId, true)}>Add a project routine</Link> : null}
          </p>
        ) : null}
        <Runs routine={routine} workspace={workspace} canRun={canRun} />
        <details className="text-meta">
          <summary className="cursor-pointer text-muted-foreground">More settings</summary>
          <div className="mt-2 flex flex-col gap-1.5">
            <p className="text-muted-foreground">
              {routine.source.kind === 'automation'
                ? `A project automation in ${routine.source.projectName}.`
                : 'In cezar: a saved prompt of the manager (a manager job), run as its own turn.'}
              {' '}{scriptMode === 'script' ? 'Script results stay in Runs.' : `Task reports land in ${routine.goalId ? 'its goal’s chat' : 'the workspace chat'}.`}
            </p>
            <p className="text-muted-foreground">{routine.source.kind === 'automation' && routine.source.automationKind !== 'schedule' ? 'What cezar listens to' : 'Schedule'}: <span className="font-mono text-xs">{routine.raw}</span></p>
            {!projectSchedule ? <Link to={classic} data-slot="routine-open-settings" className="inline-flex items-center gap-1 text-foreground underline-offset-2 hover:underline">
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

const listNames = (names: readonly string[]) => names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
const REPORT_TEXT: Record<RoutineReport, string> = { every: 'a summary of every run', fail: 'failures only', silent: 'stay silent' }
const Arrow = () => <span className="text-muted-foreground" aria-hidden="true">→</span>
const W = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>

type SheetPart = 'when' | 'workflow' | 'proj' | 'prompt' | 'report' | null

/**
 * The routine as one sentence (prototype `jobSentence`): when → what runs → how it reports. Each
 * chip opens its picker, and a pick saves at once through the routine's own route.
 */
function Sentence({ routine, workspace, data, actions, onMoved, editAction, onCloseAction, script }: {
  routine: Routine
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
  onMoved: (id: string) => void
  editAction: boolean
  onCloseAction?: () => void
  script: ReturnType<typeof useRoutineScript>
}) {
  const [localPart, setLocalPart] = useState<SheetPart>(null)
  const part = editAction && routine.source.kind === 'automation' && routine.source.automationKind === 'schedule' ? 'workflow' : localPart
  const [when, setWhen] = useState<When | null>(routine.whenValue)
  const [prompt, setPrompt] = useState(routine.what.prompt)
  // A save (or another tab) refreshes the routine: the pickers follow what is stored.
  const storedWhen = JSON.stringify(routine.whenValue)
  useEffect(() => setWhen(JSON.parse(storedWhen) as When | null), [storedWhen])
  useEffect(() => setPrompt(routine.what.prompt), [routine.what.prompt])
  const what = routine.what
  const automation = routine.source.kind === 'automation' ? routine.source : null
  const scheduled = automation?.automationKind === 'schedule'
  const scriptMode = what.kind === 'task' ? what.prepareMode : undefined
  const ask = routine.source.kind === 'job'
  const selectPart = (next: SheetPart) => {
    setLocalPart(next)
    if (editAction && next !== 'workflow') onCloseAction?.()
  }
  const toggle = (next: SheetPart) => selectPart(part === next ? null : next)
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
        if (saved) setLocalPart((current) => current === 'when' ? null : current)
        else setWhen((current) => current === next ? before : current)
      })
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
    if (!promptChanged) return selectPart(null)
    void save(async () => { await actions.edit(routine, { prompt: prompt.trim() }); selectPart(null) }, 'Saved its instructions.')
  }
  const whenEditable = editableWhen(routine)
  // A script routine that prints items: the chip opens "Its repos" instead of the project picker.
  // Across repos, the chip opens "Its repos"; a single-repo routine keeps its move picker, with a way to add a repo.
  const [addingRepo, setAddingRepo] = useState(false)
  useEffect(() => { if (part !== 'proj') setAddingRepo(false) }, [part])
  const repoList = !!automation && !!routine.repos?.length && (routine.repos.length > 1 || addingRepo)
  const projectNames = new Map(data.projects.map((project) => [project.id, project.name]))
  const promptChip = <Chip quiet={!!what.prompt} empty={!what.prompt} on={part === 'prompt'} onClick={() => toggle('prompt')} slot="routine-chip-prompt">{what.prompt ? `“${cut(what.prompt, what.kind === 'ask' ? 70 : 50)}”` : 'what should it do?'}</Chip>
  return (
    <>
      <p data-slot="routine-sentence" className="my-1 text-lead leading-[2.05]">
        <Chip on={part === 'when'} onClick={whenEditable ? () => toggle('when') : undefined} slot="routine-chip-when">{when && whenEditable ? whenText(when) : routine.when}</Chip> <Arrow />{' '}
        {what.kind === 'ask' ? (
          <><Chip>ask the manager</Chip> {promptChip}</>
        ) : (
          <>
            <Chip on={part === 'workflow'} onClick={scheduled ? () => toggle('workflow') : undefined} slot="routine-chip-workflow">{scriptMode === 'script' ? 'run a script' : scriptMode === 'script-agent' ? 'run a script → agent' : what.steps ? `run ${what.steps.length === 1 ? 'its step' : `its ${what.steps.length} steps`}` : `run workflow ${what.workflow}`}</Chip>{' '}
            <W>in</W> <Chip on={part === 'proj'} onClick={automation ? () => toggle('proj') : undefined} slot="routine-chip-project">{repoList ? reposChipText(routine, projectNames) : what.project}</Chip> {scriptMode === 'script' ? null : promptChip}
          </>
        )}{' '}
        <Arrow />{' '}
        {scriptMode === 'script' ? <W>log the result</W> : <>
          {routine.report === 'silent' ? null : <><W>tell me</W> </>}
          <Chip on={part === 'report'} onClick={automation ? () => toggle('report') : undefined} slot="routine-chip-report">{REPORT_TEXT[routine.report]}</Chip>
        </>}
      </p>
      {part && !(part === 'proj' && repoList) ? (
        <div data-slot="routine-part-editor" className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3">
          {part === 'when' && when ? (
            <RoutineWhen value={when} ask={ask} disabled={actions.busy} onSave={saveWhen} />
          ) : part === 'workflow' && automation && what.kind === 'task' ? (
            scriptMode && !script.data ? <p className="text-meta text-muted-foreground">{script.isError ? 'Script settings are unavailable.' : 'Loading script settings…'}</p> : (
              <RoutinePrepareEditor key={scriptMode ?? 'agent'} routine={{ ...routine, source: automation }}
                initial={script.data ? fromDefinition(script.data.automation).prepare : null}
                canEditScript={data.canEditScripts === true} actions={actions} onDone={() => selectPart(null)} />
            )
          ) : part === 'proj' && automation && routine.projectIds && routine.projectIds.length > 1 ? (
            <p data-slot="routine-projects-fixed" className="text-meta text-muted-foreground">It runs in {what.kind === 'task' ? what.project : routine.projectIds.join(', ')} and keeps its seen items there. Combine set these projects; it does not move.</p>
          ) : part === 'proj' && automation ? (
            <>
              <ProjectPicker projects={data.projects} value={automation.projectId} disabled={actions.busy} onChange={saveProject} />
              <p className="text-meta text-muted-foreground">It moves with its settings and goal. Past runs stay in the old project.{scriptMode ? ' Approve the script in the new project before it runs.' : ''}</p>
              {routine.repos?.length === 1 ? (
                <p className="text-meta text-muted-foreground">Or keep it here and let its script check more repos: <button type="button" data-slot="routine-repo-start" className="text-primary hover:underline" onClick={() => setAddingRepo(true)}>Add a repo</button></p>
              ) : null}
            </>
          ) : part === 'prompt' ? (
            <>
              <label htmlFor="routine-sheet-prompt" className="text-meta font-medium">{ask ? 'What should the manager do each time?' : 'What should the task do each time?'}</label>
              <Textarea id="routine-sheet-prompt" rows={5} autoFocus value={prompt} onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) savePrompt() }} />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => { setPrompt(what.prompt); selectPart(null) }}>Cancel</Button>
                <Button size="sm" disabled={actions.busy || !promptChanged} onClick={savePrompt} data-slot="routine-prompt-save">Save</Button>
              </div>
            </>
          ) : part === 'report' ? (
            <ReportOptions value={routine.report} ask={ask} disabled={actions.busy} onChange={saveReport} />
          ) : null}
          {part !== 'prompt' && part !== 'when' && !(part === 'workflow' && scheduled && (!scriptMode || script.data)) ? <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => selectPart(null)}>Done</Button></div> : null}
        </div>
      ) : null}
      {part === 'proj' && repoList ? <RoutineRepos routine={routine} workspace={workspace} data={data} actions={actions} startAdding={addingRepo} /> : null}
      {scriptMode && automation ? (
        <RoutineScriptCard workspaceId={workspace.id} projectId={automation.projectId} automationId={automation.automationId} canEdit={data.canEditScripts === true} />
      ) : null}
      {scriptMode === 'script-agent' && part !== 'workflow' ? (
        <p data-slot="routine-prepare-order" className="text-meta text-muted-foreground">
          {prepareOrder(script.data?.automation.prepare)}
        </p>
      ) : null}
      {automation && what.kind === 'task' && scriptMode !== 'script' && part !== 'workflow' ? (
        <RoutineSteps key={routine.id} routine={routine} workspaceId={workspace.id} projectId={automation.projectId} automationId={automation.automationId} actions={actions} canEditScripts={data.canEditScripts === true} renderGraphDetails={(workflow) => <WorkflowFacts workflow={workflow} />} />
      ) : null}
    </>
  )
}

function prepareOrder(prepare: PrepareInput | undefined): string {
  if (!prepare) return 'The script runs before the steps.'
  if (prepare.fanOut) return 'The script runs first. Each eligible item starts a run of the steps.'
  const when = prepare.agentWhen ?? 'output'
  if (when === 'failure') return 'The script runs first. The steps run only if it fails.'
  const output = prepare.output === 'json' ? 'returns work' : 'produces output'
  return `The script runs first. The steps run if it succeeds and ${output}${when === 'always' ? ', or if it fails' : ''}.`
}

/** A workflow's steps, one pill each. */
function StepList({ steps }: { steps: Array<{ id: string; name?: string | undefined; skill?: string | undefined; check?: boolean | undefined }> }) {
  return (
    <ol className="mt-1.5 flex flex-wrap gap-1.5">
      {steps.map((step, index) => (
        <li key={step.id} className="rounded-full border border-border px-2 text-xs">
          {index + 1}. {step.name ?? step.id}{step.check ? ' · check' : step.skill ? ` · ${step.skill}` : ''}
        </li>
      ))}
    </ol>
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
      <StepList steps={workflow.steps.map((step) => ({ id: step.id, name: step.name, skill: stepSkills(step).join(', '), check: !!step.command }))} />
      <p className="mt-1.5"><span className="text-soft-foreground">It may </span>{may.length ? may.join(', ') : 'change files in its own worktree only; it pushes nothing'}.</p>
    </>
  )
}

/** A run is a task: the shared task-state dot (`TaskStateDot`); a quiet check gets `QuietDot`, never a green one. */
const RUN_STATE: Record<RoutineRun['state'], TaskState> = { done: 'done', nothing: 'done', cancelled: 'cancelled', failed: 'failed', running: 'in_progress', queued: 'queued', waiting: 'waiting_on_you' }

/** A run with its manager: a still violet dot, never the user's amber or the running pulse. */
const ManagerDot = () => <span role="img" aria-label="With manager" title="With manager" className="inline-block size-[7px] shrink-0 rounded-full bg-violet" />

/** The strip's muted mark for a check that started nothing. */
const QuietDot = () => <span className="mx-[3px] inline-block size-1.5 shrink-0 rounded-full bg-soft-foreground/45" aria-hidden="true" />

/** The runs, each saying where its result went and opening it (scenario `run-dest`); quiet checks fold into one line. */
function Runs({ routine, workspace, canRun }: { routine: Routine; workspace: ManagerSummary; canRun: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  const [showQuiet, setShowQuiet] = useState(false)
  const { log: rawLog, retry, rows, receipts } = useRoutineRunLog(routine, workspace.id)
  const listed = distinctRuns(routine.runs.map(run => {
    const raw = rows.get(run.id)
    const retryReceiptId = canRun && raw && receipts.get(raw.seq)
    return retryReceiptId ? { ...run, retryReceiptId } : run
  }))
  const hasQuiet = listed.some(isQuiet)
  const log = runLog(listed, showQuiet, showQuiet ? 30 : 8)
  const runs = log.flatMap((entry) => (entry.kind === 'run' ? [entry.run] : []))
  // A run's `#91` and `[[pr:…]]` resolve against the project it ran in, else the workspace's (the chat's rule).
  const registry = useProjects().data?.projects
  const scope = routine.source.kind === 'automation' ? [routine.source.projectId] : workspace.connectedProjectIds
  const projects = useMemo(() => (registry ?? []).filter((project) => scope.includes(project.id)), [registry, scope.join('\n')])
  const origin = { id: workspace.id, name: workspace.name }
  const words = (text: string) => <ManagerReferenceText text={text} origin={origin} />
  const row = (run: RoutineRun) => {
    const script = rows.get(run.id)?.script
    const receipt = run.retryReceiptId
    // An answered script-change pause stays in the log, drawn as resolved rather than failed.
    const resolved = answeredPause(routine, run)
    return (
      <div key={run.id} className="border-t border-border last:border-b">
        {/* The toggle covers the row from behind, so the summary's chips stay links of their own. */}
        <div className="relative flex items-center gap-2 pr-0.5 hover:bg-muted">
          <button type="button" onClick={() => setOpen(open === run.id ? null : run.id)} aria-expanded={open === run.id} aria-label={`${when(run.at)} · ${run.manual ? 'Manual · ' : ''}${run.text}`} className="absolute inset-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          <div className="pointer-events-none flex min-w-0 flex-1 items-center gap-2.5 px-0.5 py-2 text-left text-ui [&_a]:pointer-events-auto">
            {isQuiet(run) ? <QuietDot /> : run.state === 'waiting' && !needsYou(run) ? <ManagerDot /> : <TaskStateDot state={resolved ? 'cancelled' : RUN_STATE[run.state]} />}
            <span className="min-w-[92px] shrink-0 text-xs text-muted-foreground">{when(run.at)}</span>
            {run.state === 'waiting' ? <span data-slot="routine-run-waiting" data-waiting-on={run.waitingOn} className={cn('shrink-0 rounded-full border px-1.5 text-xs', needsYou(run) ? 'border-pending/45 text-pending-strong' : 'border-border text-muted-foreground')}>{waitingWords(run)}</span> : null}
            {run.manual ? <span data-slot="routine-run-manual" className="shrink-0 rounded-full border border-border px-1.5 text-xs text-muted-foreground">Manual</span> : null}
            <span className={cn('min-w-0 flex-1 truncate', isQuiet(run) && 'text-muted-foreground')}>
              {resolved ? answeredPauseText(run) : run.said ? words(run.said) : run.text}
              {isQuiet(run) ? null : (
                <span className="flex min-w-0 text-xs text-muted-foreground">
                  <span className="truncate">{run.dest.reference ? (run.dest.reference.kind === 'PR' ? 'Pull request' : 'Issue') : run.dest.label}</span>
                  {/* Its own slot, so a long destination never hides the cost. */}
                  {run.tokens ? <span data-slot="routine-run-tokens" className="shrink-0 whitespace-pre"> · {formatTokensK(run.tokens)} tokens</span> : null}
                </span>
              )}
            </span>
          </div>
          {run.dest.reference && !mentions(run.said ?? run.text, run.dest.reference.number) ? <span className="relative z-10 inline-flex"><RunReferenceChip reference={run.dest.reference} title={routine.title} /></span> : null}
          {receipt ? (
            <Button size="sm" variant="outline" className="relative z-10 h-7 shrink-0" disabled={retry.isPending} onClick={() => retry.mutate(receipt)}>
              {retry.isPending && retry.variables === receipt ? 'Retrying…' : 'Retry'}
            </Button>
          ) : null}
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
            ) : !script ? <p>{routine.report === 'silent' ? 'This routine stays silent; the result is only here.' : 'Nothing to open for this run.'}</p> : null}
            {script ? <ScriptOutput script={script} className="mt-1" /> : null}
          </div>
        ) : null}
      </div>
    )
  }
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
      {rawLog.isError ? <p role="alert" className="text-meta text-danger">Could not load run details. <button type="button" className="underline" onClick={() => void rawLog.refetch()}>Try again</button></p> : null}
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

function scriptName(command: string): string {
  const words = command.trim().match(/"[^"]*"|'[^']*'|[^\s]+/g)?.map(word => word.replace(/^["']|["']$/g, '')) ?? []
  const file = words.find(word => /\.(?:sh|bash|zsh|js|mjs|ts|py|rb|ps1)$/.test(word))
  const label = (file ?? words[0])?.split('/').at(-1)
  return label ? `Run ${cut(label, 40)}` : 'Script routine'
}

type Part = 'when' | 'what' | 'prompt' | 'proj' | 'report' | null

function RoutineEditor({ workspace, data, actions, goalId, startWithScript, onCreated, onCancel }: {
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
  goalId: string | null
  startWithScript: boolean
  onCreated: (id: string) => void
  onCancel: () => void
}) {
  const canTask = !data.automationsOff && data.projects.length > 0
  const { goals } = useWorkspaceGoals(workspace.id)
  const queryClient = useQueryClient()
  // Routines always live inside a goal: default to a new recurring goal when no goal is pre-selected.
  const [servesGoalId, setServesGoalId] = useState<string>(goalId ?? NEW_RECURRING_GOAL)
  const [pickedKind, setKind] = useState<'ask' | 'task' | 'script' | null>(null)
  const kind = pickedKind ?? (startWithScript && canTask && data.canEditScripts ? 'script' : 'ask')
  const [prepare, setPrepare] = useState<PrepareInput>({ run: '', agentWhen: 'never' })
  const [when, setWhen] = useState<When>({ k: 'schedule', schedules: [{ ...DEFAULT_BUILDER_SCHEDULE }] })
  const [prompt, setPrompt] = useState('')
  const [pickedProject, setProjectId] = useState<string | null>(null)
  const projectId = pickedProject ?? data.projects[0]?.id ?? ''
  const [workflow, setWorkflow] = useState('quick-task')
  // The editor opens on "ask the manager", whose answers always post.
  const [report, setReport] = useState<RoutineReport>('every')
  const [name, setName] = useState<string | null>(null)
  const [part, setPart] = useState<Part>(startWithScript ? 'what' : 'prompt')
  const [error, setError] = useState('')
  // What a failed create already made: a retry files it instead of adding a duplicate routine or goal.
  const made = useRef<{ id: string; source: GoalLinkable['source']; goalId?: string } | null>(null)
  const projectName = data.projects.find((project) => project.id === projectId)?.name ?? projectId
  const scriptOnly = kind === 'script' && prepareModeOf(prepare) === 'script'
  const title = name ?? (kind === 'script' ? scriptName(prepare.run) : nameFrom(prompt, kind === 'task' ? workflow : null))
  const toggle = (next: Part) => setPart(part === next ? null : next)
  const pickKind = (next: 'ask' | 'task' | 'script') => {
    setKind(next)
    setError('')
    // A job repeats: an interval snaps to the job's choices, a one-time run falls back to one.
    if (next === 'ask' && when.k === 'every') setWhen({ k: 'every', minutes: askEvery(when.minutes) })
    if (next === 'ask' && schedulesOf(when).schedules.some((schedule) => schedule.type === 'once')) setWhen({ k: 'every', minutes: 240 })
    if (next !== 'ask' && when.k === 'every') setWhen({ k: 'every', minutes: taskEvery(when.minutes) })
    if (next === 'ask') setReport('every')
  }
  // Covers create → goal → link as one step: between them `actions.busy` drops (item-86662e).
  const creating = useRef(false)
  const [creatingNow, setCreatingNow] = useState(false)
  const create = async () => {
    if (creating.current) return
    creating.current = true
    setCreatingNow(true)
    try { await createOnce() } finally { creating.current = false; setCreatingNow(false) }
  }
  const createOnce = async () => {
    if (kind === 'script' && (!data.canEditScripts || !prepare.run.trim())) {
      setPart('what')
      setError(data.canEditScripts ? 'Write the command this routine should run.' : 'Set up the script in the local cockpit.')
      return
    }
    if (!scriptOnly && !prompt.trim()) {
      setPart(kind === 'script' ? 'what' : 'prompt')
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
          ...(kind === 'script' ? { prepare } : {}),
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
          ...(kind !== 'ask' && projectId ? { projects: [projectId] } : {}),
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
            <><Chip on={part === 'what'} onClick={() => toggle('what')}>{kind === 'script' ? scriptOnly ? 'run a script' : 'run a script → agent' : `run workflow ${workflow}`}</Chip> <W>in</W> <Chip on={part === 'proj'} onClick={() => toggle('proj')}>{projectName}</Chip>{kind === 'task' ? <> <Chip quiet={!!prompt} empty={!prompt} on={part === 'prompt'} onClick={() => toggle('prompt')}>{prompt ? `“${cut(prompt, 50)}”` : 'what should it do?'}</Chip></> : null}</>
          )}{' '}
          <Arrow /> {scriptOnly ? <W>log the result</W> : report === 'silent' ? <Chip on={part === 'report'} onClick={() => toggle('report')}>stay silent</Chip> : <><W>tell me</W> <Chip on={part === 'report'} onClick={() => toggle('report')}>{REPORT_TEXT[report]}</Chip></>}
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
                <div className="flex flex-col gap-1.5" aria-label="What runs">
                  <Option on={kind === 'ask'} label="Ask the manager" hint="A prompt answered in the manager’s chat." onClick={() => pickKind('ask')} />
                  <Option on={kind === 'task'} label="Run an agent task" hint="Start a workflow in a project." onClick={() => pickKind('task')} disabled={canTask ? false : data.automationsOff ? 'Automations are off' : 'No project yet'} />
                  <Option on={kind === 'script'} label="Run a script" hint="Run a command in a project. You can hand its output to an agent." onClick={() => pickKind('script')}
                    disabled={!canTask ? data.automationsOff ? 'Automations are off' : 'Connect a project first' : !data.canEditScripts ? 'Set up scripts in the local cockpit' : false} />
                </div>
                {kind === 'script' ? (
                  <EditorPrepare key={projectId} compact scriptModesOnly canEdit={data.canEditScripts === true} projectId={projectId} prepare={prepare} prompt={prompt} onChange={(next) => {
                    if (next) setPrepare(next)
                    setError('')
                  }} />
                ) : null}
                {kind !== 'ask' && !scriptOnly ? <WorkflowPicker projectId={projectId} value={workflow} onChange={setWorkflow} /> : null}
                {kind === 'script' && !scriptOnly ? (
                  <label className="flex flex-col gap-1.5 text-meta font-medium">
                    Agent instructions
                    <Textarea rows={3} value={prompt} onChange={(event) => { setPrompt(event.target.value); setError('') }} />
                    <span className="font-normal text-muted-foreground">Use {'{{script.output}}'} to place the script’s output in the prompt.</span>
                  </label>
                ) : null}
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
          <Button size="sm" disabled={actions.busy || creatingNow} onClick={() => void create()} data-slot="routine-create">Add the routine</Button>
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
    networkMode: 'always',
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
