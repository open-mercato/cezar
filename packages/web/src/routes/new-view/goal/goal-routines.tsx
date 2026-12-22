import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClockIcon, CombineIcon, PanelRightOpenIcon, PauseIcon, PlayIcon, PlusIcon, RepeatIcon, SparklesIcon, TerminalIcon, Trash2Icon, Undo2Icon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { goalQueryKeys } from '@/api/goals'
import { getProjectAutomations } from '@/api/client'
import { useProjects } from '@/api/queries'
import { decideManagerAction, getManagerActionResult, getPendingManagerActions, managerKeys, useUpdateManager } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { toast } from '@/components/ui/toaster'
import { cn, isHttpUrl } from '@/lib/utils'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from '../new-view-shell'
import { newRoutinePath, routinePath, routinesPath, workspaceChatPath } from '../paths'
import { answeredPause, answeredPauseText, attentionOf, findOverlaps, needsYou, readKeptApart, waitingWords, type When } from '../routines-model'
import { RowMenu, type RowMenuItem } from '../row-menu'
import { RunNowButton } from '../run-now-button'
import { RoutineSheet, RoutineWhen, whenText } from '../routine-detail'
import { RoutineConversionHint, dismissRoutineSuggestion } from '../routine-cost'
import { editableWhen, everyText, revertAutomationConversion, useRoutineActions, useWorkspaceRoutines, type Routine, type RoutineActions, type RoutineRun } from '../routines-source'
import { attachSuggestions, combineCandidates, readDismissed, unlinkedRoutines, writeDismissed } from './goal-routine-attach'
import { AttachRoutinesDialog, CombineRoutinesDialog, type OutsideProject, type OutsideRoutine } from './goal-routine-dialogs'
import { goalJobProposals, goalRoutinePrimary, goalRoutineState, lastFinishedRun, liveRun, scheduleLine, shortTime, STATE_WORDS, type GoalRoutineState, type JobProposal } from './goal-routine-model'
import { queueWaitShort } from '@/lib/queue-wait-label'
import { RoutineMarker, useHoverLink, useRoutineHover, useRoutineMarks } from './goal-routine-marks'

/** The section's anchor: the header's loop icon scrolls here. */
export const GOAL_ROUTINES_ID = 'goal-routines'

const DOT: Record<GoalRoutineState, string> = {
  pending: 'bg-pending',
  running: 'bg-violet animate-pulse',
  queued: 'bg-violet',
  'with-manager': 'bg-violet',
  'needs-you': 'bg-pending',
  paused: 'bg-soft-foreground/60',
  inactive: 'bg-soft-foreground/60',
  failed: 'bg-danger',
  active: 'bg-success',
}

const BUTTON = 'inline-flex items-center gap-1 rounded-full border border-border bg-transparent px-2.5 py-0.5 text-xs text-foreground hover:bg-card disabled:opacity-50'

/** This goal's routines and the jobs proposed for it that still wait for the user. */
export function useGoalRoutines(manager: ManagerSummary, goalId: string) {
  const { routines, pastRoutines, loading, projects, automationsOff } = useWorkspaceRoutines(manager)
  const pending = useQuery({
    queryKey: managerKeys.approvals(manager.id),
    queryFn: ({ signal }) => getPendingManagerActions(manager.id, signal),
    enabled: manager.pendingActions > 0,
  })
  // Stable between renders: the log's markers and focus are keyed off this list.
  const mine = useMemo(() => routines.filter((routine) => routine.goalId === goalId), [routines, goalId])
  const past = useMemo(() => (pastRoutines ?? []).filter((routine) => routine.goalId === goalId), [pastRoutines, goalId])
  return {
    routines: mine,
    /** Automations that left this goal: their runs stay in its thread. */
    past,
    /** Routines in no goal: what "Add an existing routine…" offers. */
    unlinked: unlinkedRoutines(routines),
    all: routines,
    proposals: manager.pendingActions > 0 ? goalJobProposals(pending.data ?? [], goalId) : [],
    loading,
    canAddProjectRoutine: !automationsOff && projects.length > 0,
  }
}

/**
 * The goal panel's Routines section (design goal-routine-design.html, variant C): each routine's
 * schedule, next run, last result and state, the one action that state needs, the rest under ⋯.
 * A job proposed for this goal waits here with Approve and Not now.
 */
/** The search param the goal ⋯ menu sets to open "Add an existing routine…" here. */
export const ATTACH_ROUTINE_PARAM = 'addRoutine'

/**
 * "Add an existing routine…", opened by ATTACH_ROUTINE_PARAM. The goal page hosts it, so the
 * goal ⋯ menu opens it with the side panel hidden or on a phone too.
 */
export function GoalAttachExisting({ manager, goalId, goalTitle }: { manager: ManagerSummary; goalId: string; goalTitle: string }) {
  const { unlinked } = useGoalRoutines(manager, goalId)
  const actions = useRoutineActions(manager)
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const open = params.get(ATTACH_ROUTINE_PARAM) === 'existing'
  const { routines: outside, empty, more } = useOutsideRoutines(manager, open)
  const update = useUpdateManager(manager.id)
  const connect = (projectId: string) => {
    if (update.isPending || manager.projects === 'all' || manager.projects.includes(projectId)) return
    void update.mutateAsync({ projects: [...manager.projects, projectId] }).then(
      () => toast('Connected. Its routines can join this goal now.'),
      (error: unknown) => toast(error instanceof Error ? error.message : 'Could not connect the project', { tone: 'danger' }),
    )
  }
  const close = () => setParams((current) => { const next = new URLSearchParams(current); next.delete(ATTACH_ROUTINE_PARAM); return next }, { replace: true, state: location.state })
  if (!open) return null
  return <AttachRoutinesDialog open onOpenChange={(next) => { if (!next) close() }} goalId={goalId} goalTitle={goalTitle} routines={unlinked} suggested={false} actions={actions} outside={outside} outsideEmpty={empty} outsideMore={more} connecting={update.isPending} onConnect={connect} />
}

/** The search param that opens one routine in the goal's side card instead of the Routines page. */
export const GOAL_ROUTINE_PARAM = 'routine'
const GOAL_ROUTINE_ACTION = 'action'
type GoalRoutineAction = 'edit' | 'optimize'

/** A link to one routine that stays on the current manager page and opens it in the side card. */
export function goalRoutineHref(pathname: string, search: string, id: string, action?: GoalRoutineAction): string {
  const next = new URLSearchParams(search)
  next.set(GOAL_ROUTINE_PARAM, id)
  if (action) next.set(GOAL_ROUTINE_ACTION, action)
  else next.delete(GOAL_ROUTINE_ACTION)
  return `${pathname}?${next.toString()}`
}

function useGoalRoutineHref() {
  const { pathname, search } = useLocation()
  return useCallback((id: string, action?: GoalRoutineAction) => goalRoutineHref(pathname, search, id, action), [pathname, search])
}

/**
 * One routine in a side card beside the goal's chat, opened by GOAL_ROUTINE_PARAM: the same detail as
 * the Routines page (Cost and Optimize included), closed back to the chat. A new deep link switches it.
 */
export function GoalRoutineSidecard({ manager }: { manager: ManagerSummary }) {
  const data = useWorkspaceRoutines(manager)
  const actions = useRoutineActions(manager)
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const liveParams = useRef<URLSearchParams | null>(null)
  useEffect(() => {
    liveParams.current = params
    return () => { liveParams.current = null }
  }, [params])
  const href = useGoalRoutineHref()
  const navigate = useNavigate()
  const raw = params.get(GOAL_ROUTINE_PARAM)
  // A new routine is drafted on the Routines page; only an existing one opens here.
  const selected = raw && raw !== 'new' ? raw : null
  const action = params.get(GOAL_ROUTINE_ACTION)
  const attention = useMemo(() => {
    const routine = selected ? data.routines.find((candidate) => candidate.id === selected) : undefined
    return routine ? attentionOf(routine, findOverlaps(data.routines, readKeptApart())) : null
  }, [data.routines, selected])
  const update = (change: (next: URLSearchParams) => void) => setParams((current) => {
    const next = new URLSearchParams(current)
    change(next)
    return next
  }, { replace: true, state: location.state })
  // Saving is async: a save from routine A's editor must not clear the action of the routine opened
  // since. Read the live params (the functional setter sees the render's), like the Routines page.
  const closeEdit = (routineId: string) => {
    const current = liveParams.current
    if (!current || current.get(GOAL_ROUTINE_PARAM) !== routineId || current.get(GOAL_ROUTINE_ACTION) !== 'edit') return
    const next = new URLSearchParams(current)
    next.delete(GOAL_ROUTINE_ACTION)
    liveParams.current = next
    setParams(next, { replace: true, state: location.state })
  }
  // Optimize clears from the sheet's own mount effect, before `liveParams` catches up: functional.
  const closeOptimize = (routineId: string) => update((next) => {
    if (next.get(GOAL_ROUTINE_PARAM) === routineId && next.get(GOAL_ROUTINE_ACTION) === 'optimize') next.delete(GOAL_ROUTINE_ACTION)
  })
  if (!selected) return null
  return (
    <RoutineSheet
      workspace={manager}
      data={data}
      actions={actions}
      selected={selected}
      goalId={null}
      attention={attention}
      editAction={action === 'edit'}
      onCloseAction={() => closeEdit(selected)}
      optimizeAction={action === 'optimize'}
      onCloseOptimize={() => closeOptimize(selected)}
      onClose={() => update((next) => { next.delete(GOAL_ROUTINE_PARAM); next.delete(GOAL_ROUTINE_ACTION) })}
      onOpen={(id) => update((next) => { next.set(GOAL_ROUTINE_PARAM, id); next.delete(GOAL_ROUTINE_ACTION) })}
      // The overlap view lives on the Routines page, whose goal groups open unfolded.
      onShowOverlap={() => void navigate(routinesPath(manager.id))}
      fullPageHref={(id) => routinePath(manager.id, id)}
      routineHref={(id) => href(id)}
    />
  )
}

const OUTSIDE_PROJECTS_READ = 8

/** Registered projects this workspace is not connected to: what "Connect it" can add (spec § 3.5). */
export function useOutsideProjects(manager: ManagerSummary) {
  const registered = useProjects().data?.projects
  return useMemo(() => !Array.isArray(manager.projects) ? [] : (registered ?? [])
    .filter((project) => project.status !== 'missing' && !manager.projects.includes(project.id)), [manager.projects, registered])
}

/** Routines of registered projects this workspace is not connected to (spec § 3.5), read only while the dialog is open. */
function useOutsideRoutines(manager: ManagerSummary, enabled: boolean): { routines: OutsideRoutine[]; empty: OutsideProject[]; more: number } {
  const candidates = useOutsideProjects(manager)
  const elsewhere = candidates.slice(0, OUTSIDE_PROJECTS_READ)
  const reads = useQueries({
    queries: elsewhere.map((project) => ({
      queryKey: [project.id, 'automations', 'outside-workspace'],
      queryFn: ({ signal }: { signal: AbortSignal }) => getProjectAutomations(project.id, { signal }),
      enabled,
      staleTime: 30_000,
    })),
  })
  const listed = elsewhere.map((project, index) => ({
    project,
    read: reads[index]?.data,
    routines: (reads[index]?.data?.automations ?? []).filter((automation) => !automation.deferredStart && !automation.replacedBy),
  }))
  return {
    routines: listed.flatMap(({ project, routines }) => routines
      .map((automation) => ({ key: `${project.id}/${automation.id}`, title: automation.name, projectId: project.id, project: project.name }))),
    // Read and found nothing to add: still connectable, so the dialog keeps them (review of #2888).
    empty: listed.filter(({ read, routines }) => read && routines.length === 0).map(({ project }) => ({ projectId: project.id, project: project.name })),
    more: candidates.length - elsewhere.length,
  }
}

export function GoalRoutines({ manager, goalId, goal }: { manager: ManagerSummary; goalId: string; goal?: { title: string; purpose?: string | undefined; status?: string } }) {
  const { routines, proposals, loading, unlinked, all, canAddProjectRoutine } = useGoalRoutines(manager, goalId)
  const actions = useRoutineActions(manager)
  const navigate = useNavigate()
  const location = useLocation()
  const [, setParams] = useSearchParams()
  const [dismissed, setDismissed] = useState(() => readDismissed(goalId))
  const [dialog, setDialog] = useState<'suggested' | 'combine' | null>(null)
  const done = goal?.status === 'done'
  const suggestions = useMemo(() => (goal && !done ? attachSuggestions(all, { id: goalId, title: goal.title, purpose: goal.purpose }, dismissed) : []), [all, goal, goalId, done, dismissed])
  const combine = useMemo(() => (done ? [] : combineCandidates(routines)), [routines, done])
  const outsideProjects = useOutsideProjects(manager)
  if (loading && proposals.length === 0) return null
  const count = routines.length + proposals.length
  const title = goal?.title ?? 'this goal'
  const dialogs = (
    <>
      <AttachRoutinesDialog key={`sug-${String(dialog === 'suggested')}`} open={dialog === 'suggested'} onOpenChange={(open) => { if (!open) setDialog(null) }} goalId={goalId} goalTitle={title} routines={suggestions} suggested actions={actions}
        onDismiss={(ids) => { const next = new Set([...dismissed, ...ids]); setDismissed(next); writeDismissed(goalId, next) }} />
      {combine.length >= 2 ? <CombineRoutinesDialog open={dialog === 'combine'} onOpenChange={(open) => { if (!open) setDialog(null) }} manager={manager} goalId={goalId} goalTitle={title} routines={combine} /> : null}
    </>
  )
  if (count === 0 && suggestions.length === 0) return null
  // A workspace not on every project may have routines elsewhere to connect (spec § 3.5), even with none unlinked here.
  const canAttach = unlinked.length > 0 || outsideProjects.length > 0
  const canAdd = !done && (canAddProjectRoutine || canAttach)
  return (
    <section id={GOAL_ROUTINES_ID} tabIndex={-1} aria-labelledby="goal-routines-heading" data-slot="goal-panel-routines" className="flex scroll-mt-3 flex-col gap-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <div className="flex items-center gap-1.5 px-2 pt-1">
        <h3 id="goal-routines-heading" className="flex flex-1 items-center gap-1.5 text-meta font-semibold text-muted-foreground">
          {count === 0 ? 'Routines' : count === 1 ? 'Routine' : <>Routines <span className="font-normal tabular-nums">{count}</span></>}
        </h3>
        {canAdd ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" data-slot="goal-routine-add" className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-card hover:text-foreground">
                <PlusIcon aria-hidden="true" className="size-3" />Routine
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canAddProjectRoutine ? (
                <DropdownMenuItem data-slot="goal-routine-add-new" onSelect={() => void navigate(newRoutinePath(manager.id, goalId))}>New routine</DropdownMenuItem>
              ) : null}
              <DropdownMenuItem data-slot="goal-routine-add-existing" disabled={!canAttach} onSelect={() => setParams((current) => { const next = new URLSearchParams(current); next.set(ATTACH_ROUTINE_PARAM, 'existing'); return next }, { state: location.state })}>
                Add an existing routine…{unlinked.length ? <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">{unlinked.length}</span> : null}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {combine.length >= 2 ? (
        <button type="button" data-slot="goal-routine-combine-hint" onClick={() => setDialog('combine')} className="flex items-start gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-left text-xs hover:bg-primary/10">
          <CombineIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">{combine.length === 2 ? 'These two do the same thing' : `These ${combine.length} do the same thing`} in {combine.map((routine) => routine.what.kind === 'task' ? routine.what.project : '').join(' and ')}. <b className="font-medium text-primary">Make them one routine · Combine…</b></span>
        </button>
      ) : null}
      {proposals.map((proposal) => <ProposalCard key={proposal.id} manager={manager} proposal={proposal} />)}
      {routines.map((routine) => <RoutineCard key={routine.id} manager={manager} routine={routine} actions={actions} />)}
      {suggestions.length ? (
        <button type="button" data-slot="goal-routine-suggestion" onClick={() => setDialog('suggested')} className="flex items-start gap-2 rounded-xl border border-dashed border-border px-3 py-2 text-left text-xs text-muted-foreground hover:bg-card">
          <RepeatIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1"><b className="font-medium text-foreground">{suggestions.length} routine{suggestions.length === 1 ? '' : 's'} in this workspace look{suggestions.length === 1 ? 's' : ''} like this goal’s work.</b> <span className="text-primary">Review</span></span>
        </button>
      ) : null}
      {dialogs}
    </section>
  )
}

function StateLabel({ state }: { state: GoalRoutineState }) {
  return (
    <span data-slot="goal-routine-state" data-state={state} className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden="true" className={cn('inline-block size-2 rounded-full', DOT[state])} />
      {STATE_WORDS[state]}
    </span>
  )
}

function ProposalCard({ manager, proposal }: { manager: ManagerSummary; proposal: JobProposal }) {
  const client = useQueryClient()
  const decide = useMutation({
    mutationFn: async (decision: 'approve' | 'reject') => {
      await decideManagerAction(manager.id, proposal.id, decision)
      // The route answers ok once the card settled; what happened is on the card (a job cap, a refusal, no link).
      return decision === 'approve' ? approvalOutcome(await getManagerActionResult(manager.id, proposal)) : { ok: true as const }
    },
    onSuccess: (outcome, decision) => {
      if (!outcome.ok) toast(outcome.reason, { tone: 'danger' })
      else toast(decision === 'approve' ? `“${proposal.action.name}” is on.` : 'Not now: nothing was created.')
    },
    onError: (error) => toast(error instanceof Error ? error.message : 'Could not answer the card', { tone: 'danger' }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: managerKeys.approvals(manager.id) })
      void client.invalidateQueries({ queryKey: managerKeys.list })
      void client.invalidateQueries({ queryKey: managerKeys.messages(manager.id) })
      // The approved job is a routine of this goal now: the routine list and the goal both re-read.
      void client.invalidateQueries({ queryKey: goalQueryKeys.routines(manager.id).slice(0, 4) })
      void client.invalidateQueries({ queryKey: goalQueryKeys.list(manager.id) })
    },
  })
  return (
    <div data-slot="goal-routine-proposal" className="rounded-xl border border-pending/40 bg-pending/10 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <RepeatIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-ui font-medium">{proposal.action.name}</span>
      </div>
      <div className="mt-1"><StateLabel state="pending" /></div>
      <p className="mt-1 text-meta text-muted-foreground">{everyText(proposal.action.everyMinutes)} · after approval</p>
      <p className="mt-1.5 line-clamp-3 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground" title={proposal.action.prompt}>{proposal.action.prompt}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" data-slot="goal-routine-approve" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>Approve</Button>
        <Button size="sm" variant="ghost" data-slot="goal-routine-not-now" disabled={decide.isPending} onClick={() => decide.mutate('reject')}>Not now</Button>
        <Link to={workspaceChatPath(manager.id)} className="text-xs text-muted-foreground underline-offset-2 hover:underline">Also in the workspace chat</Link>
      </div>
    </div>
  )
}

/** An approved card's own outcome: done and linked, or why not. */
export function approvalOutcome(settled: { status: string; result?: string | undefined }): { ok: true } | { ok: false; reason: string } {
  if (settled.status !== 'done') return { ok: false, reason: settled.result ?? 'The routine was not added.' }
  // engine.perform's wording when the job was added but its goal could not take it (#2761).
  if (settled.result?.includes('not linked to its goal')) return { ok: false, reason: settled.result }
  return { ok: true }
}

function RunLink({ run, label }: { run: RoutineRun; label: string }) {
  if (run.dest.to) return <Link data-slot="goal-routine-run-link" to={run.dest.to} className="shrink-0 text-primary hover:underline">{label} →</Link>
  // Only a web page: a `javascript:` or `data:` destination must never become a clickable link.
  if (run.dest.href && isHttpUrl(run.dest.href)) return <a data-slot="goal-routine-run-link" href={run.dest.href} target="_blank" rel="noreferrer" className="shrink-0 text-primary hover:underline">{label} →</a>
  return null
}

function LastRunLine({ routine }: { routine: Routine }) {
  const live = liveRun(routine)
  if (live) {
    return (
      <p data-slot="goal-routine-last" className="flex min-w-0 flex-wrap gap-x-1.5 text-meta text-muted-foreground">
        <span data-slot="goal-routine-live">{live.state === 'queued' ? `Queued · ${queueWaitShort(live.queueWaitReason)}` : `Started ${shortTime(live.at)}`}</span>
        <RunLink run={live} label="Open its task" />
      </p>
    )
  }
  const last = lastFinishedRun(routine)
  if (!last) return <p data-slot="goal-routine-last" className="text-meta text-muted-foreground">{routine.pending ? 'Nothing runs until you approve.' : 'No runs yet.'}</p>
  const resolved = answeredPause(routine, last)
  const failed = last.state === 'failed' && !resolved
  const waiting = last.state === 'waiting'
  return (
    <p data-slot="goal-routine-last" className="flex min-w-0 flex-wrap gap-x-1.5 text-meta text-muted-foreground">
      <span className="shrink-0">Last run {shortTime(last.at)}:</span>
      <span className={cn('min-w-0 truncate', failed ? 'text-danger-strong' : 'text-foreground')} title={last.why ?? last.text}>{resolved ? answeredPauseText(last) : failed ? (last.why ?? last.text) : waiting ? waitingWords(last) : last.text}</span>
      <RunLink run={last} label={failed ? 'Open failed run' : waiting ? 'Open its task' : 'Open task'} />
    </p>
  )
}

function History({ routine }: { routine: Routine }) {
  const [open, setOpen] = useState(false)
  const runs = routine.runs.filter((run) => run.state !== 'queued').slice(0, 5)
  if (runs.length < 2) return null
  return (
    <div className="mt-1.5">
      <button type="button" aria-expanded={open} data-slot="goal-routine-history-toggle" onClick={() => setOpen(!open)} className="text-xs text-primary hover:underline">
        Last runs ({runs.length}) {open ? '▾' : '▸'}
      </button>
      {open ? (
        <ul data-slot="goal-routine-history" className="mt-1 flex flex-col gap-0.5 border-t border-border pt-1">
          {runs.map((run) => (
            <li key={run.id} className="flex min-w-0 items-center gap-2 text-xs">
              <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', run.state === 'failed' ? 'bg-danger' : run.state === 'done' ? 'bg-success' : run.state === 'running' ? 'bg-violet' : needsYou(run) ? 'bg-pending' : run.state === 'waiting' ? 'bg-violet/60' : 'bg-soft-foreground/60')} />
              <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{shortTime(run.at)}</span>
              <span className="min-w-0 flex-1 truncate" title={run.text}>{run.text}</span>
              <RunLink run={run} label="task" />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function RoutineCard({ manager, routine, actions }: { manager: ManagerSummary; routine: Routine; actions: RoutineActions }) {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const phone = useNewViewPhone()
  const card = useRef<HTMLDivElement>(null)
  const href = useGoalRoutineHref()
  const [menuOpen, setMenuOpen] = useState(false)
  const [mode, setMode] = useState<'idle' | 'edit' | 'remove'>('idle')
  const inactive = Boolean(manager.inactive)
  const state = goalRoutineState(routine, inactive)
  const primary = goalRoutinePrimary(routine, inactive)
  // Opened in the goal's side card; "Open in Routines" (⋯ and the card) leaves for the full page.
  const open = href(routine.id)
  const editAction = href(routine.id, 'edit')
  const optimizeAction = href(routine.id, 'optimize')
  const fullPage = routinePath(manager.id, routine.id)
  const go = (to: string) => void navigate(to, { state: location.state })
  const script = routine.what.kind === 'task' ? routine.what.prepareMode : undefined
  const run = (work: () => Promise<unknown>, done: string, failed: string) => {
    work().then(() => toast(done), (error: unknown) => toast(error instanceof Error ? error.message : failed, { tone: 'danger' }))
  }
  const when = editableWhen(routine) ? routine.whenValue : null
  const source = routine.source
  const saveSchedule = async (next: When) => {
    try {
      await actions.edit(routine, { when: next })
      setMode((current) => current === 'edit' ? 'idle' : current)
      toast(`Saved schedule for “${routine.title}”. ${whenText(next)}.`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not change the schedule', { tone: 'danger' })
    }
  }
  // A user-paused job in an inactive workspace stays off after Resume until the workspace is on again.
  const onText = inactive && routine.source.kind === 'job'
    ? `“${routine.title}” is on. It runs once the workspace is active again.`
    : `“${routine.title}” is on.`
  const items: RowMenuItem[] = []
  if (!routine.pending && !routine.pausedWithGoal && state !== 'inactive') {
    items.push(routine.on
      ? { key: 'pause', label: 'Pause', icon: PauseIcon, slot: 'goal-routine-menu-pause', disabled: actions.busy, onSelect: () => run(() => actions.setOn(routine, false), `“${routine.title}” is paused.`, 'Could not pause it') }
      : { key: 'resume', label: script ? 'Review script' : 'Resume', icon: PlayIcon, slot: 'goal-routine-menu-resume', disabled: actions.busy, onSelect: () => script ? go(editAction) : run(() => actions.setOn(routine, true), onText, 'Could not turn it on') })
  }
  if (when) items.push({ key: 'edit', label: 'Edit schedule', icon: CalendarClockIcon, slot: 'goal-routine-menu-edit', disabled: actions.busy, onSelect: () => setMode('edit') })
  if (source.kind === 'automation' && source.automationKind === 'schedule') {
    items.push({ key: 'action', label: 'Edit what runs', icon: TerminalIcon, slot: 'goal-routine-menu-action', onSelect: () => go(editAction) })
  }
  const conv = routine.conversion
  // Always offered (signal or not): opens the sheet on the Cost section's confirm.
  items.push({ key: 'optimize', label: 'Optimize usage', icon: SparklesIcon, slot: 'goal-routine-menu-optimize', onSelect: () => go(optimizeAction) })
  if (source.kind === 'automation' && conv?.status === 'applied') {
    items.push({
      key: 'revert',
      label: 'Revert to agent version',
      icon: Undo2Icon,
      slot: 'goal-routine-menu-revert',
      disabled: actions.busy,
      onSelect: () => {
        run(
          async () => {
            await revertAutomationConversion(source.projectId, source.automationId)
            void queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(manager.id).slice(0, 4) })
          },
          'Reverted to the agent version.',
          'Could not revert',
        )
      },
    })
  }
  items.push({ key: 'open', label: 'Open in Routines', icon: PanelRightOpenIcon, slot: 'goal-routine-menu-open', onSelect: () => void navigate(fullPage) })
  items.push({ key: 'remove', label: 'Remove…', icon: Trash2Icon, slot: 'goal-routine-menu-remove', destructive: true, separated: true, onSelect: () => setMode('remove') })
  const { marks, focus, setFocus } = useRoutineMarks()
  const marked = marks.has(routine.id)
  const lit = useRoutineHover(routine.id) === 'lit'
  const hoverLink = useHoverLink(routine.id, 'card')
  return (
    <div
      ref={card}
      data-slot="goal-panel-routine"
      data-state={state}
      data-focused={focus === routine.id || undefined}
      {...hoverLink}
      // A click on the card's body shows only its runs; its links, buttons and menu keep their own.
      onClick={marked ? (event) => {
        // React bubbles clicks from portaled menus and sheets, whose targets sit outside the card (row-menu.tsx).
        if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
        if (event.target.closest('a, button, input, select, textarea, label, [role="button"], [role="menu"], [role="dialog"]') || mode !== 'idle') return
        setFocus(focus === routine.id ? null : routine.id)
      } : undefined}
      className={cn(
        'rounded-xl border px-3 py-2.5 transition-[opacity,border-color,background-color] motion-reduce:transition-none',
        state === 'pending' ? 'border-pending/40 bg-pending/10' : state === 'failed' ? 'border-danger/40' : 'border-border',
        marked && 'cursor-pointer hover:bg-card',
        lit && 'border-foreground/25',
        focus === routine.id && 'bg-card',
        focus && focus !== routine.id && 'opacity-50',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {marked ? <RoutineMarker routineId={routine.id} interactive /> : <RepeatIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
        <Link to={open} state={location.state} data-slot="goal-routine-open" className="min-w-0 flex-1 truncate text-ui font-medium hover:underline" title={routine.title}>{routine.title}</Link>
        <RowMenu label={`More for “${routine.title}”`} title={routine.title} items={items} open={menuOpen} onOpenChange={setMenuOpen} reveal="opacity-100" triggerSlot="goal-routine-menu" className="-my-1 size-6 text-soft-foreground" />
      </div>
      <div className="mt-1"><StateLabel state={state} /></div>
      <p data-slot="goal-routine-schedule" className="mt-1 text-meta text-muted-foreground">{scheduleLine(routine, new Date(), inactive)}{script ? script === 'script' ? ' · Script only' : ' · Script → agent' : ''}</p>
      {state === 'inactive' ? <p data-slot="goal-routine-inactive" className="mt-1 text-xs text-muted-foreground">This workspace is inactive. Its routines run again once it is turned on.</p> : null}
      <LastRunLine routine={routine} />
      <RoutineConversionHint
        routine={routine}
        workspaceId={manager.id}
        onStartConvert={() => go(optimizeAction)}
        onDismissSuggest={source.kind === 'automation' ? () => {
          run(
            async () => {
              await dismissRoutineSuggestion(source.projectId, source.automationId)
              void queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(manager.id).slice(0, 4) })
            },
            'Suggestion hidden for 30 days.',
            'Could not dismiss suggestion',
          )
        } : undefined}
      />
      {when ? (
        <Sheet open={mode === 'edit'} onOpenChange={(open) => { if (!open) setMode('idle') }}>
          <SheetContent side={phone ? 'bottom' : 'right'} data-slot="goal-routine-edit" aria-describedby={undefined}
            className={cn('gap-0 overflow-y-auto', phone ? 'max-h-[92dvh] rounded-t-2xl' : 'w-full sm:max-w-[520px]')}
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              card.current?.querySelector<HTMLButtonElement>('[data-slot="goal-routine-menu"]')?.focus()
            }}>
            <SheetHeader className="px-5 pt-5 pb-3">
              <SheetTitle className="text-lg">Schedule for {routine.title}</SheetTitle>
            </SheetHeader>
            <div className="px-5 pb-6">
              <RoutineWhen value={when} ask={source.kind === 'job'} disabled={actions.busy} onSave={(next) => void saveSchedule(next)} />
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
      {mode === 'remove' ? (
        <div data-slot="goal-routine-remove" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger-strong">
          <span className="flex-1">Remove this routine? Its past runs stay in the goal.</span>
          <Button size="sm" variant="ghost" onClick={() => setMode('idle')}>Keep</Button>
          <Button size="sm" variant="destructive" data-slot="goal-routine-remove-confirm" disabled={actions.busy} onClick={() => { setMode('idle'); run(() => actions.remove(routine), `“${routine.title}” is removed.`, 'Could not remove it') }}>Remove</Button>
        </div>
      ) : null}
      {mode === 'idle' && primary ? (
        <div data-slot="goal-routine-primary" className="mt-2 flex flex-wrap items-center gap-2">
          {script && (primary === 'approve' || primary === 'resume' || primary === 'run-again') ? (
            <Link to={primary === 'run-again' ? open : editAction} state={location.state} className={BUTTON}>{primary === 'run-again' ? 'View runs' : 'Review script'}</Link>
          ) : primary === 'approve' ? (
            <Button size="sm" disabled={actions.busy} onClick={() => run(() => actions.setOn(routine, true), `“${routine.title}” is on.`, 'Could not turn it on')}>Approve</Button>
          ) : primary === 'resume' ? (
            <button type="button" className={BUTTON} disabled={actions.busy} onClick={() => run(() => actions.setOn(routine, true), onText, 'Could not turn it on')}>
              <PlayIcon className="size-3" aria-hidden="true" />Resume
            </button>
          ) : primary === 'run-again' ? (
            <RunNowButton routine={routine} actions={actions} idleLabel="Run again" />
          ) : (
            <RunNowButton routine={routine} actions={actions} />
          )}
        </div>
      ) : null}
      <History routine={routine} />
    </div>
  )
}

