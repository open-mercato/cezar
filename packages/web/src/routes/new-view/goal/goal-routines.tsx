import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarClockIcon, PanelRightOpenIcon, PauseIcon, PlayIcon, PlusIcon, RepeatIcon, TerminalIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { goalQueryKeys } from '@/api/goals'
import { decideManagerAction, getManagerActionResult, getPendingManagerActions, managerKeys } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { cn, isHttpUrl } from '@/lib/utils'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { newRoutinePath, routinePath, workspaceChatPath } from '../paths'
import { ASK_EVERY, TASK_EVERY } from '../routines-model'
import { PickSelect } from '../routines-page'
import { RowMenu, type RowMenuItem } from '../row-menu'
import { RunNowButton } from '../run-now-button'
import { everyChoices } from '../routine-detail'
import { editableWhen, everyText, useRoutineActions, useWorkspaceRoutines, type Routine, type RoutineActions, type RoutineRun } from '../routines-source'
import { goalJobProposals, goalRoutinePrimary, goalRoutineState, lastFinishedRun, liveRun, scheduleLine, shortTime, STATE_WORDS, type GoalRoutineState, type JobProposal } from './goal-routine-model'

/** The section's anchor: the header's loop icon scrolls here. */
export const GOAL_ROUTINES_ID = 'goal-routines'

const DOT: Record<GoalRoutineState, string> = {
  pending: 'bg-pending',
  running: 'bg-violet animate-pulse',
  queued: 'bg-violet',
  paused: 'bg-soft-foreground/60',
  inactive: 'bg-soft-foreground/60',
  failed: 'bg-danger',
  active: 'bg-success',
}

const BUTTON = 'inline-flex items-center gap-1 rounded-full border border-border bg-transparent px-2.5 py-0.5 text-xs text-foreground hover:bg-card disabled:opacity-50'

/** This goal's routines and the jobs proposed for it that still wait for the user. */
export function useGoalRoutines(manager: ManagerSummary, goalId: string) {
  const { routines, loading, projects, automationsOff } = useWorkspaceRoutines(manager)
  const pending = useQuery({
    queryKey: managerKeys.approvals(manager.id),
    queryFn: ({ signal }) => getPendingManagerActions(manager.id, signal),
    enabled: manager.pendingActions > 0,
  })
  return {
    routines: routines.filter((routine) => routine.goalId === goalId),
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
export function GoalRoutines({ manager, goalId }: { manager: ManagerSummary; goalId: string }) {
  const { routines, proposals, loading, canAddProjectRoutine } = useGoalRoutines(manager, goalId)
  const actions = useRoutineActions(manager)
  if (loading && proposals.length === 0) return null
  const count = routines.length + proposals.length
  if (count === 0 && !canAddProjectRoutine) return null
  return (
    <section id={GOAL_ROUTINES_ID} tabIndex={-1} aria-labelledby="goal-routines-heading" data-slot="goal-panel-routines" className="flex scroll-mt-3 flex-col gap-1.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <h3 id="goal-routines-heading" className="flex items-center gap-1.5 px-2 pt-1 text-meta font-semibold text-muted-foreground">
        {count === 1 ? 'Routine' : <>Routines {count ? <span className="font-normal tabular-nums">{count}</span> : null}</>}
        {canAddProjectRoutine ? <Link to={newRoutinePath(manager.id, goalId)} className="ml-auto inline-flex items-center gap-1 font-normal text-foreground hover:underline"><PlusIcon className="size-3" aria-hidden="true" />Add routine</Link> : null}
      </h3>
      {proposals.map((proposal) => <ProposalCard key={proposal.id} manager={manager} proposal={proposal} />)}
      {routines.map((routine) => <RoutineCard key={routine.id} manager={manager} routine={routine} actions={actions} />)}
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
        <span>{live.state === 'queued' ? 'Queued' : `Started ${shortTime(live.at)}`}</span>
        <RunLink run={live} label="Open its task" />
      </p>
    )
  }
  const last = lastFinishedRun(routine)
  if (!last) return <p data-slot="goal-routine-last" className="text-meta text-muted-foreground">{routine.pending ? 'Nothing runs until you approve.' : 'No runs yet.'}</p>
  const failed = last.state === 'failed'
  return (
    <p data-slot="goal-routine-last" className="flex min-w-0 flex-wrap gap-x-1.5 text-meta text-muted-foreground">
      <span className="shrink-0">Last run {shortTime(last.at)}:</span>
      <span className={cn('min-w-0 truncate', failed ? 'text-danger-strong' : 'text-foreground')} title={last.why ?? last.text}>{failed ? (last.why ?? last.text) : last.text}</span>
      <RunLink run={last} label={failed ? 'Open failed run' : 'Open task'} />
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
              <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', run.state === 'failed' ? 'bg-danger' : run.state === 'done' ? 'bg-success' : run.state === 'running' ? 'bg-violet' : 'bg-soft-foreground/60')} />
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
  const [menuOpen, setMenuOpen] = useState(false)
  const [mode, setMode] = useState<'idle' | 'edit' | 'remove'>('idle')
  const inactive = Boolean(manager.inactive)
  const state = goalRoutineState(routine, inactive)
  const primary = goalRoutinePrimary(routine, inactive)
  const open = routinePath(manager.id, routine.id)
  const script = routine.what.kind === 'task' ? routine.what.prepareMode : undefined
  const run = (work: () => Promise<unknown>, done: string, failed: string) => {
    work().then(() => toast(done), (error: unknown) => toast(error instanceof Error ? error.message : failed, { tone: 'danger' }))
  }
  const every = routine.whenValue?.k === 'every' ? routine.whenValue.minutes : null
  // A user-paused job in an inactive workspace stays off after Resume until the workspace is on again.
  const onText = inactive && routine.source.kind === 'job'
    ? `“${routine.title}” is on. It runs once the workspace is active again.`
    : `“${routine.title}” is on.`
  const items: RowMenuItem[] = []
  if (!routine.pending && !routine.pausedWithGoal && state !== 'inactive') {
    items.push(routine.on
      ? { key: 'pause', label: 'Pause', icon: PauseIcon, slot: 'goal-routine-menu-pause', disabled: actions.busy, onSelect: () => run(() => actions.setOn(routine, false), `“${routine.title}” is paused.`, 'Could not pause it') }
      : { key: 'resume', label: script ? 'Review script' : 'Resume', icon: PlayIcon, slot: 'goal-routine-menu-resume', disabled: actions.busy, onSelect: () => script ? void navigate(open) : run(() => actions.setOn(routine, true), onText, 'Could not turn it on') })
  }
  // Any other schedule kind (daily, weekly) has its picker in the routine sheet.
  if (editableWhen(routine)) items.push({ key: 'edit', label: 'Edit schedule', icon: CalendarClockIcon, slot: 'goal-routine-menu-edit', onSelect: () => (every === null ? void navigate(open) : setMode('edit')) })
  if (routine.source.kind === 'automation' && routine.source.automationKind === 'schedule') {
    items.push({ key: 'action', label: 'Edit what runs', icon: TerminalIcon, onSelect: () => void navigate(`${open}&action=edit`) })
  }
  items.push({ key: 'open', label: 'Open in Routines', icon: PanelRightOpenIcon, slot: 'goal-routine-menu-open', onSelect: () => void navigate(open) })
  items.push({ key: 'remove', label: 'Remove…', icon: Trash2Icon, slot: 'goal-routine-menu-remove', destructive: true, separated: true, onSelect: () => setMode('remove') })
  return (
    <div data-slot="goal-panel-routine" data-state={state} className={cn('rounded-xl border px-3 py-2.5', state === 'pending' ? 'border-pending/40 bg-pending/10' : state === 'failed' ? 'border-danger/40' : 'border-border')}>
      <div className="flex min-w-0 items-center gap-2">
        <RepeatIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <Link to={open} className="min-w-0 flex-1 truncate text-ui font-medium hover:underline" title={routine.title}>{routine.title}</Link>
        <RowMenu label={`More for “${routine.title}”`} title={routine.title} items={items} open={menuOpen} onOpenChange={setMenuOpen} reveal="opacity-100" triggerSlot="goal-routine-menu" className="-my-1 size-6 text-soft-foreground" />
      </div>
      <div className="mt-1"><StateLabel state={state} /></div>
      <p data-slot="goal-routine-schedule" className="mt-1 text-meta text-muted-foreground">{scheduleLine(routine, new Date(), inactive)}{script ? script === 'script' ? ' · Script only' : ' · Script → agent' : ''}</p>
      {state === 'inactive' ? <p data-slot="goal-routine-inactive" className="mt-1 text-xs text-muted-foreground">This workspace is inactive. Its routines run again once it is turned on.</p> : null}
      <LastRunLine routine={routine} />
      {mode === 'edit' && every !== null ? (
        <ScheduleEditor routine={routine} actions={actions} minutes={every} onDone={() => setMode('idle')} />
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
            <Link to={primary === 'run-again' ? open : `${open}&action=edit`} className={BUTTON}>{primary === 'run-again' ? 'View runs' : 'Review script'}</Link>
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

function ScheduleEditor({ routine, actions, minutes, onDone }: { routine: Routine; actions: RoutineActions; minutes: number; onDone: () => void }) {
  const [value, setValue] = useState(String(minutes))
  const offered = routine.source.kind === 'job' ? ASK_EVERY : TASK_EVERY
  return (
    <div data-slot="goal-routine-edit" className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted-foreground">Runs</span>
      <PickSelect label="How often it runs" value={value} onChange={setValue} slot="goal-routine-every"
        options={everyChoices(offered, minutes).map((option) => ({ value: String(option), label: everyText(option) }))} />
      <Button size="sm" disabled={actions.busy} onClick={() => {
        const next = Number(value)
        onDone()
        if (next === minutes) return
        actions.edit(routine, { when: { k: 'every', minutes: next } }).then(
          () => toast(`Runs ${everyText(next).toLowerCase()} now.`),
          (error: unknown) => toast(error instanceof Error ? error.message : 'Could not change the schedule', { tone: 'danger' }),
        )
      }}>Save</Button>
      <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
    </div>
  )
}

