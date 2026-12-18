import { ChevronDownIcon, ChevronUpIcon, CopyIcon, ExternalLinkIcon, FolderIcon, HomeIcon, PanelRightOpenIcon, PauseIcon, PlayIcon, PlusIcon, RepeatIcon, RotateCwIcon, SparklesIcon, TargetIcon, Undo2Icon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useWorkspaceGoals } from './goals-source'
import { useNewViewPhone } from './new-view-shell'
import { goalPath } from './paths'
import { RoutineSheet } from './routine-detail'
import { RoutineConversionHint, dismissRoutineSuggestion } from './routine-cost'
import { revertAutomationConversion, startAutomationConvert } from './routines-source'
import { RunNowButton } from './run-now-button'
import { RowMenu, useRowMenu, type RowMenuItem } from './row-menu'
import {
  achievedLine,
  attentionOf,
  findOverlaps,
  groupRoutines,
  groupStrip,
  groupSummary,
  needItems,
  readKeptApart,
  REPORT_WORDS,
  reportWords,
  resultLabel,
  resultSummary,
  rowActions,
  stateDot,
  weekOf,
  weeklyResults,
  word,
  writeKeptApart,
  type Attention,
  type Overlap,
  type RoutineGroup,
} from './routines-model'
import { useRoutineActions, useWorkspaceRoutines, type Routine, type RoutineActions, type RoutineReport, type RoutineRunState, type WorkspaceRoutines } from './routines-source'

const RUN_LABEL: Record<RoutineRunState, string> = {
  done: 'Did something',
  nothing: 'Nothing to do',
  cancelled: 'Cancelled',
  failed: 'Failed',
  running: 'Running',
  queued: 'Queued',
}

const STRIP_CLASS: Record<RoutineRunState, string> = {
  done: 'h-3 bg-success-strong',
  nothing: 'h-1.5 bg-soft-foreground/45',
  cancelled: 'h-2 bg-transparent shadow-[inset_0_0_0_1.5px_var(--color-pending)]',
  failed: 'h-3 bg-danger-strong',
  running: 'h-3 bg-violet animate-pulse',
  queued: 'h-1.5 bg-transparent shadow-[inset_0_0_0_1px_var(--color-soft-foreground)]',
}

/** The strip of recent runs, oldest first (prototype `rtStrip`). */
export function RunStrip({ states, titles, label }: { states: RoutineRunState[]; titles?: string[]; label?: string }) {
  if (states.length === 0) return <span className="h-0.5 w-5 shrink-0 self-center rounded-sm bg-border" aria-label="No runs yet" />
  return (
    <span className="inline-flex h-3.5 shrink-0 items-end gap-0.5" aria-label={label ?? `The last ${states.length} runs, oldest first`} data-slot="routine-strip">
      {states.map((state, index) => (
        <i key={index} className={cn('block w-1 rounded-[1.5px]', STRIP_CLASS[state])} title={titles?.[index] ?? RUN_LABEL[state]} />
      ))}
    </span>
  )
}

const DOT_CLASS = { done: 'bg-success-strong', wait: 'bg-pending', fail: 'bg-danger-strong', off: 'bg-transparent shadow-[inset_0_0_0_1.5px_var(--color-soft-foreground)]' } as const

export function RoutineDot({ tone }: { tone: keyof typeof DOT_CLASS }) {
  return <span className={cn('mt-1.5 inline-block size-2 shrink-0 rounded-full', DOT_CLASS[tone])} aria-hidden="true" />
}

const TONE_TEXT = { ask: 'text-pending-strong', warn: 'text-pending-strong', bad: 'text-danger-strong' } as const

function leadLine(routine: Routine): string {
  const what = routine.what.kind === 'ask'
    ? `the manager checks in: “${cut(routine.what.prompt, 48)}”`
    : `${routine.what.prepareMode === 'script' ? 'run a script' : routine.what.prepareMode === 'script-agent' ? 'script → agent' : routine.what.workflow} in ${routine.what.project}`
  return `${routine.when} → ${what}`
}

/** The plain sentence of a routine: when → what → how it reports (prototype `plainLine`). */
export function plainLine(routine: Routine): string {
  return `${leadLine(routine)} → ${routine.what.kind === 'task' && routine.what.prepareMode === 'script' ? 'log the result' : reportWords(routine.report)}`
}

/** The row's sentence; an automation's last words are its report choice, changeable in place (#uc=goal-routines). */
export function RoutineLine({ routine, actions }: { routine: Routine; actions: RoutineActions }) {
  // A manager job's answers always post: nothing to choose.
  if (routine.source.kind !== 'automation' || routine.what.kind === 'task' && routine.what.prepareMode === 'script') return <span className="block truncate text-meta text-muted-foreground">{plainLine(routine)}</span>
  return (
    <span data-slot="routine-line" className="flex min-w-0 items-center gap-1 text-meta text-muted-foreground" title={plainLine(routine)}>
      <span className="min-w-0 truncate">{leadLine(routine)} →</span>
      <ReportPicker routine={routine} actions={actions} />
    </span>
  )
}

const REPORT_ORDER: readonly RoutineReport[] = ['every', 'fail', 'silent']

/** A small labelled Select over string choices (the cockpit's, not a native `<select>`). */
export function PickSelect({ value, options, onChange, label, disabled, slot, className }: {
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (value: string) => void
  label: string
  disabled?: boolean
  slot?: string
  className?: string
}) {
  return (
    <Select value={value} onValueChange={onChange} {...(disabled ? { disabled } : {})}>
      <SelectTrigger size="sm" aria-label={label} {...(slot ? { 'data-slot': slot } : {})} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function ReportPicker({ routine, actions }: { routine: Routine; actions: RoutineActions }) {
  const change = async (report: RoutineReport) => {
    try {
      await actions.setReport(routine, report)
      toast(report === 'silent' ? `“${routine.title}” stays silent; its runs still show here.` : `“${routine.title}” now reports: ${REPORT_WORDS[report]}.`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not change how it reports', { tone: 'danger' })
    }
  }
  return (
    <PickSelect
      slot="routine-report"
      label={`How “${routine.title}” reports`}
      value={routine.report}
      disabled={actions.busy}
      // Above a row's link overlay.
      className="pointer-events-auto relative z-10 h-6 shrink-0 border-transparent bg-transparent px-1 text-meta text-foreground underline decoration-dotted underline-offset-2 shadow-none hover:border-border"
      options={REPORT_ORDER.map((report) => ({ value: report, label: REPORT_WORDS[report] }))}
      onChange={(next) => void change(next as RoutineReport)}
    />
  )
}

export function cut(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** `/ws/:id/routines`: one line per goal, its routines one step away (prototype `digestPage`). */
export function RoutinesPage({ workspace }: { workspace: ManagerSummary }) {
  const data = useWorkspaceRoutines(workspace)
  const { goals } = useWorkspaceGoals(workspace.id)
  const actions = useRoutineActions(workspace)
  const [params, setParams] = useSearchParams()
  const currentParams = useRef<URLSearchParams | null>(null)
  useEffect(() => {
    currentParams.current = params
    return () => { currentParams.current = null }
  }, [params])
  const phone = useNewViewPhone()
  const [keptApart, setKeptApart] = useState(readKeptApart)
  // Unfolded on open (prototype 8fb7ba877); a click folds a goal for this visit.
  const [folded, setFolded] = useState<Record<string, boolean>>({})

  const overlaps = useMemo(() => findOverlaps(data.routines, keptApart), [data.routines, keptApart])
  const attention = useMemo(() => new Map(data.routines.map((routine) => [routine.id, attentionOf(routine, overlaps)])), [data.routines, overlaps])
  const groups = useMemo(() => groupRoutines(data.routines, goals), [data.routines, goals])

  const selected = params.get('routine')
  const openRoutine = (id: string | null, goal?: string, action?: 'edit') => {
    const next = new URLSearchParams(params)
    if (id) next.set('routine', id)
    else next.delete('routine')
    if (goal) next.set('goal', goal)
    else next.delete('goal')
    if (action) next.set('action', action)
    else next.delete('action')
    setParams(next, { replace: id === null || id === selected })
  }
  const closeActionEditor = () => {
    // Saving is async. A save from an old sheet must not change the current location.
    const current = currentParams.current
    if (!current || current.get('routine') !== selected || current.get('action') !== 'edit') return
    const next = new URLSearchParams(current)
    next.delete('action')
    setParams(next, { replace: true })
  }
  const showOverlap = (routine: Routine) => {
    const group = groups.find((candidate) => candidate.routines.some((r) => r.id === routine.id))
    openRoutine(null)
    if (group) setFolded((was) => ({ ...was, [group.key]: false }))
  }

  if (data.loading && data.routines.length === 0) return <ScreenLoading label="Loading routines…" />
  if (data.error && data.routines.length === 0) {
    return (
      <CenteredState
        icon={<RepeatIcon />}
        tone="danger"
        heading="h2"
        title="Routines did not load"
        subtitle={data.error.message}
        action={<Button type="button" variant="outline" data-action="retry-routines" onClick={() => data.refetch?.()}>Try again</Button>}
      />
    )
  }

  const needs = needItems(data.routines, attention, overlaps)
  return (
    <div data-slot="new-view-routines" className="mx-auto w-full max-w-[860px]">
      {phone ? null : <h2 className="mb-1.5 text-xl font-semibold tracking-[-0.02em]">Routines</h2>}
      <Verdict data={data} needs={needs.length} groups={groups.length} />
      {data.routines.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-5 py-6 text-meta text-muted-foreground">
          Nothing runs on its own here yet. A routine checks something on a timer, or runs a workflow when GitHub changes, and tells you what it found.
        </p>
      ) : (
        <div className="border-t border-border" data-slot="routine-goal-lines">
          {groups.map((group) => (
            <GoalLine
              key={group.key}
              workspaceId={workspace.id}
              group={group}
              goals={goals}
              open={!folded[group.key]}
              onToggle={() => setFolded((was) => ({ ...was, [group.key]: !was[group.key] }))}
              attention={attention}
              overlaps={overlaps.filter((overlap) => group.routines.some((routine) => routine.id === overlap.into))}
              all={data.routines}
              actions={actions}
              phone={phone}
              onOpen={(id, action) => openRoutine(id, undefined, action)}
              onAdd={() => openRoutine('new', group.goalId ?? undefined)}
              onMerge={async (overlap) => {
                const others = overlap.ids.filter((id) => id !== overlap.into)
                for (const id of others) {
                  const routine = data.routines.find((candidate) => candidate.id === id)
                  if (routine) await actions.setOn(routine, false)
                }
                const into = data.routines.find((candidate) => candidate.id === overlap.into)
                toast(`Merged into “${into?.title ?? 'one routine'}”. The others are paused and keep their history.`)
              }}
              onKeepApart={(overlap) => {
                const next = new Set(keptApart).add(overlap.id)
                setKeptApart(next)
                writeKeptApart(next)
                toast('Kept apart. This pair is not suggested again.')
              }}
            />
          ))}
        </div>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={() => openRoutine('new')} data-slot="routine-new">
          <PlusIcon aria-hidden="true" />New routine
        </Button>
      </div>
      {data.automationsOff ? <p className="mt-6 text-meta text-muted-foreground">Automations are off on this cockpit, so only the manager’s own routines show.</p> : null}
      <RoutineSheet
        workspace={workspace}
        data={data}
        actions={actions}
        selected={selected}
        goalId={params.get('goal')}
        editAction={params.get('action') === 'edit'}
        onCloseAction={closeActionEditor}
        startWithScript={params.get('action') === 'script'}
        attention={selected ? attention.get(selected) ?? null : null}
        onClose={() => openRoutine(null)}
        onOpen={(id) => openRoutine(id)}
        onShowOverlap={showOverlap}
      />
    </div>
  )
}


/** "Two things need a look, flagged below. This week 40 runs kept three goals going." */
function Verdict({ data, needs, groups }: { data: WorkspaceRoutines; needs: number; groups: number }) {
  if (data.routines.length === 0) return null
  let runs = 0
  let failed = 0
  for (const routine of data.routines) {
    const week = weekOf(routine)
    runs += week.runs
    failed += week.failed
  }
  const summary = resultSummary(weeklyResults(data.routines))
  return (
    <p data-slot="routine-verdict" className="mb-4 text-ui leading-relaxed text-muted-foreground">
      {needs ? (
        <b className="text-foreground">{word(needs)} {needs === 1 ? 'thing needs' : 'things need'} a look</b>
      ) : (
        <b className="text-success-strong">All routines are fine.</b>
      )}
      {needs ? ', flagged below. ' : ' '}
      This week, {runs} {runs === 1 ? 'run' : 'runs'} across {word(groups).toLowerCase()} {groups === 1 ? 'line' : 'lines'} of work{failed ? ` · ${failed} failed` : ''}{summary ? ` · ${summary}` : ''}.
    </p>
  )
}

/** A routine in no goal: file it under one, so the goal shows it and the tasks it starts. */
export function AddToGoal({ routine, goals, actions }: { routine: Routine; goals: ReadonlyArray<{ id: string; title: string; done: boolean }>; actions: RoutineActions }) {
  // This row's save only (item-86662e). The list moves the row at once and keeps the move through
  // refetches (`goalMove`); the local pick covers the moment before the list re-renders.
  const [picked, setPicked] = useState<string | null>(null)
  const open = goals.filter((goal) => !goal.done)
  const pendingId = routine.goalMove ? routine.goalMove.goalId : picked
  // Leaving a goal (the sheet's "The workspace itself") also lands the row here meanwhile.
  const label = routine.goalMove || picked
    ? pendingId === null ? 'Moving…' : `Adding to ${goals.find((goal) => goal.id === pendingId)?.title ?? 'its goal'}…`
    : null
  if (!open.length) return null
  return (
    <Select
      value=""
      {...(label ? { disabled: true } : {})}
      onValueChange={(goalId) => {
        const goal = open.find((candidate) => candidate.id === goalId)
        if (!goal) return
        setPicked(goal.id)
        actions.setGoal(routine, goal.id).then(
          () => toast(`“${routine.title}” is in “${goal.title}”. The tasks it starts show there.`),
          (error: unknown) => toast(error instanceof Error ? error.message : 'Could not add it to the goal', { tone: 'danger' }),
        ).finally(() => setPicked(null))
      }}
    >
      <SelectTrigger size="sm" aria-label={`Add “${routine.title}” to a goal`} aria-busy={label ? true : undefined} data-slot="routine-add-to-goal" className="max-w-[11rem] shrink-0 text-xs">
        {label ? <span className="truncate">{label}</span> : <SelectValue placeholder="Add to goal…" />}
      </SelectTrigger>
      <SelectContent>
        {open.map((goal) => <SelectItem key={goal.id} value={goal.id}>{goal.title}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function GoalLine({
  workspaceId,
  group,
  goals,
  open,
  onToggle,
  attention,
  overlaps,
  all,
  actions,
  phone,
  onOpen,
  onAdd,
  onMerge,
  onKeepApart,
}: {
  workspaceId: string
  group: RoutineGroup
  goals: ReadonlyArray<{ id: string; title: string; done: boolean }>
  open: boolean
  onToggle: () => void
  attention: Map<string, Attention | null>
  overlaps: Overlap[]
  all: readonly Routine[]
  actions: RoutineActions
  phone: boolean
  onOpen: (id: string, action?: 'edit') => void
  onAdd: () => void
  onMerge: (overlap: Overlap) => Promise<void>
  onKeepApart: (overlap: Overlap) => void
}) {
  const Icon = group.kind === 'goal' ? TargetIcon : group.kind === 'project' || group.kind === 'unlinked' ? FolderIcon : HomeIcon
  const flags = [
    ...group.routines.flatMap((routine) => {
      const flag = attention.get(routine.id)
      return flag && !flag.overlap ? [flag] : []
    }),
    ...overlaps.map((): Attention => ({ tone: 'warn', short: 'Overlap', text: '' })),
  ]
  const bad = flags.some((flag) => flag.tone === 'bad')
  const results = useMemo(() => weeklyResults(group.routines), [group.routines])
  return (
    <div className="border-b border-border" data-slot="routine-goal-line">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-x-3 gap-y-1 px-1.5 py-3 text-left hover:bg-muted max-sm:flex-wrap"
      >
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 max-w-[35%] truncate text-ui font-semibold max-sm:max-w-none max-sm:flex-1">{group.title}</span>
        <span className="min-w-0 flex-1 text-meta text-muted-foreground max-sm:order-last max-sm:basis-full max-sm:pl-[26px]">{groupSummary(group, results)}</span>
        <span className="max-sm:hidden"><RunStrip states={groupStrip(group)} label="Recent runs of these routines" /></span>
        {flags.length ? (
          <span className={cn('shrink-0 rounded-full border px-2 py-0.5 text-meta', bad ? 'border-danger-strong/45 text-danger-strong' : 'border-pending/45 text-pending-strong')}>
            {flags[0]!.short}{flags.length > 1 ? ` · +${flags.length - 1}` : ''}
          </span>
        ) : null}
        <span className="min-w-4 text-right text-xs text-muted-foreground">{group.routines.length}</span>
        {open ? <ChevronUpIcon className="size-3.5 text-muted-foreground" aria-hidden="true" /> : <ChevronDownIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />}
      </button>
      {open ? (
        <div className="pb-3.5 pl-8">
          {results.length || group.goalId ? <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {results.length ? (
              <ul aria-label="Recent weekly outcomes" className="flex flex-wrap gap-x-3 gap-y-1">
                {results.slice(0, 3).map((result) => (
                  <li key={`${result.kind}:${result.url}`}>
                    <a href={result.url} target="_blank" rel="noreferrer" className="underline decoration-dotted underline-offset-2 hover:text-foreground">{resultLabel(result)}</a>
                  </li>
                ))}
              </ul>
            ) : null}
            {group.goalId ? (
              <Link to={goalPath(workspaceId, group.goalId)} className="ml-auto hover:text-foreground hover:underline">Open the goal</Link>
            ) : null}
          </div> : null}
          {overlaps.map((overlap) => <OverlapCard key={overlap.id} overlap={overlap} routines={all} onMerge={onMerge} onKeepApart={onKeepApart} />)}
          {group.kind === 'unlinked' ? <p data-slot="routine-unlinked-note" className="mb-1.5 text-xs text-muted-foreground">They run, but no goal shows them or their tasks.</p> : null}
          {group.routines.map((routine) => group.kind === 'unlinked' ? (
            <div key={routine.id} data-slot="routine-unlinked-row" className="flex min-w-0 items-center gap-2">
              <div className="min-w-0 flex-1"><RoutineRow routine={routine} attention={attention.get(routine.id) ?? null} actions={actions} phone={phone} onOpen={(action) => onOpen(routine.id, action)} /></div>
              {routine.replacedBy ? <span className="shrink-0 text-meta text-muted-foreground">Replaced</span> : <AddToGoal routine={routine} goals={goals} actions={actions} />}
            </div>
          ) : <RoutineRow key={routine.id} routine={routine} attention={attention.get(routine.id) ?? null} actions={actions} phone={phone} onOpen={(action) => onOpen(routine.id, action)} />)}
          <Button variant="ghost" size="sm" className="mt-1.5" onClick={onAdd}>
            <PlusIcon aria-hidden="true" />Add a routine{group.kind === 'workspace' ? ' to the workspace' : ''}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** A routine row's menu (Routines page, goal rail): the row's own actions, plus pause/resume from its sheet. */
export function routineMenuItems(routine: Routine, actions: RoutineActions, onOpen: (action?: 'edit') => void, navigate: (to: string) => void): RowMenuItem[] {
  const acts = rowActions(routine, false)
  const script = routine.what.kind === 'task' && !!routine.what.prepareMode
  const run = (work: () => Promise<unknown>, done: string, failed: string) => () => {
    work().then(
      (result) => toast(result && typeof result === 'object' && 'queued' in result && result.queued ? 'Queued: it runs when the manager’s current turn ends.' : done),
      (error: unknown) => toast(error instanceof Error ? error.message : failed, { tone: 'danger' }),
    )
  }
  const items: RowMenuItem[] = [{ key: 'open', label: 'Open routine', icon: PanelRightOpenIcon, slot: 'routine-menu-open', onSelect: () => onOpen() }]
  const openRun = acts?.failed ? acts.openRun : null
  if (openRun?.to) items.push({ key: 'run', label: 'Open failed run', icon: ExternalLinkIcon, slot: 'routine-menu-failed-run', onSelect: () => navigate(openRun.to!) })
  else if (openRun?.href) items.push({ key: 'run', label: 'Open failed run', icon: ExternalLinkIcon, slot: 'routine-menu-failed-run', onSelect: () => window.open(openRun.href, '_blank', 'noreferrer') })
  const firstRun = !routine.pending && routine.canRunNow && routine.runs.length === 0
  if (script && acts?.failed) {
    items.push({ key: 'runs', label: 'View runs', icon: PanelRightOpenIcon, slot: 'routine-menu-runs', onSelect: () => onOpen() })
  } else if (firstRun || acts?.rerun) {
    items.push({
      key: 'rerun',
      label: firstRun ? 'Run now' : acts?.failed ? 'Rerun' : 'Run again',
      icon: firstRun ? PlayIcon : RotateCwIcon,
      slot: firstRun ? 'routine-menu-run-now' : 'routine-menu-rerun',
      disabled: actions.busy,
      onSelect: run(() => actions.runNow(routine), `Running “${routine.title}”${firstRun ? '' : ' again'}. It reports as it is set to.`, 'Could not start a run'),
    })
  }
  if ((!routine.pending || script) && !routine.pausedWithGoal) {
    items.push(routine.on
      ? { key: 'pause', label: 'Pause', icon: PauseIcon, slot: 'routine-menu-pause', disabled: actions.busy, separated: true, onSelect: run(() => actions.setOn(routine, false), `“${routine.title}” is paused.`, 'Could not pause it') }
      : { key: 'resume', label: script ? 'Review script' : 'Turn on', icon: PlayIcon, slot: 'routine-menu-resume', disabled: actions.busy, separated: true, onSelect: script ? () => onOpen('edit') : run(() => actions.setOn(routine, true), `“${routine.title}” is on.`, 'Could not turn it on') })
  }
  const conv = routine.conversion
  if (routine.source.kind === 'automation' && conv?.signal && (conv.status === 'idle' || conv.status === 'reverted')) {
    const src = routine.source
    const label = src.automationKind === 'schedule' ? 'Make cheaper' : 'Make the prompt cheaper'
    items.push({
      key: 'make-cheaper',
      label,
      icon: SparklesIcon,
      slot: 'routine-menu-make-cheaper',
      disabled: actions.busy,
      onSelect: run(async () => { await startAutomationConvert(src.projectId, src.automationId); onOpen() }, 'Started converter task. Nothing changes until you apply its proposal.', 'Could not start converter'),
    })
  }
  if (routine.source.kind === 'automation' && conv?.status === 'applied') {
    const src = routine.source
    items.push({
      key: 'revert',
      label: 'Revert to agent version',
      icon: Undo2Icon,
      slot: 'routine-menu-revert',
      disabled: actions.busy,
      onSelect: run(() => revertAutomationConversion(src.projectId, src.automationId), 'Reverted to the agent version.', 'Could not revert'),
    })
  }
  return items
}

function RoutineRow({ routine, attention, actions, phone, onOpen }: { routine: Routine; attention: Attention | null; actions: RoutineActions; phone: boolean; onOpen: (action?: 'edit') => void }) {
  const runs = routine.runs.slice(0, 14).reverse()
  const menu = useRowMenu()
  const navigate = useNavigate()
  // The open button stretches behind the row, so its report picker and buttons stay siblings, not nested.
  return (
    <div {...menu.press} data-slot="routine-row" className={cn('group/row relative flex w-full items-start gap-2.5 border-t border-border px-1 py-2.5 text-left hover:bg-muted', menu.press.className)}>
      <button type="button" onClick={() => onOpen()} aria-label={`Open “${routine.title}”`} data-slot="routine-row-open" className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      <RoutineDot tone={stateDot(routine, attention)} />
      <span className="pointer-events-none relative min-w-0 flex-1 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">
        <span className="block text-ui font-medium">
          {routine.title}
          {!routine.on && !routine.pending ? <span className="text-muted-foreground"> · paused</span> : null}
          {routine.goalMove ? <span data-slot="routine-goal-moving" role="status" className="text-xs font-normal text-muted-foreground"> · {routine.goalMove.goalId ? 'adding to this goal…' : 'moving…'}</span> : null}
        </span>
        <RoutineLine routine={routine} actions={actions} />
        {attention ? <span className={cn('mt-0.5 inline-block text-xs', TONE_TEXT[attention.tone])}>{attention.short}</span> : null}
        {!attention ? (
          <RoutineConversionHint
            routine={routine}
            workspaceId=""
            onStartConvert={routine.source.kind === 'automation' ? () => {
              const src = routine.source as Extract<Routine['source'], { kind: 'automation' }>
              void startAutomationConvert(src.projectId, src.automationId).then(() => {
                toast('Started converter task. Nothing changes until you apply its proposal.')
                onOpen()
              }, (err: unknown) => toast(err instanceof Error ? err.message : 'Could not start converter', { tone: 'danger' }))
            } : undefined}
            onDismissSuggest={routine.source.kind === 'automation' ? () => {
              const src = routine.source as Extract<Routine['source'], { kind: 'automation' }>
              void dismissRoutineSuggestion(src.projectId, src.automationId).then(() => {
                toast('Suggestion hidden for 30 days.')
              }, (err: unknown) => toast(err instanceof Error ? err.message : 'Could not dismiss suggestion', { tone: 'danger' }))
            } : undefined}
          />
        ) : null}
        <RowButtons routine={routine} actions={actions} phone={phone} onOpen={onOpen} />
      </span>
      <span className="pointer-events-none relative flex max-w-[42%] shrink-0 flex-col items-end gap-1">
        <RunStrip states={runs.map((run) => run.state)} titles={runs.map((run) => `${new Date(run.at).toLocaleString()} · ${run.text}`)} />
        <span className="text-right text-xs text-muted-foreground">{achievedLine(routine)}</span>
      </span>
      <RowMenu label={`More for “${routine.title}”`} title={routine.title} items={routineMenuItems(routine, actions, onOpen, (to) => void navigate(to))} open={menu.open} onOpenChange={menu.setOpen} className="-my-1 text-soft-foreground" />
    </div>
  )
}

const ROW_BUTTON = 'inline-flex items-center gap-1 rounded-full border border-border bg-transparent px-2.5 py-0.5 text-xs text-foreground hover:bg-card disabled:opacity-50'

/**
 * Open failed run after a failure, and Run now for every routine (phone: always shown; desktop: on
 * hover unless it failed or a run is in flight). Also the goal rail's.
 */
export function RowButtons({ routine, actions, phone, onOpen, hoverGroup = 'group-hover/row:opacity-100' }: { routine: Routine; actions: RoutineActions; phone: boolean; onOpen: () => void; hoverGroup?: string }) {
  const navigate = useNavigate()
  if (routine.pending) return null
  const acts = rowActions(routine, phone)
  const failed = !!acts?.failed
  const scriptFailed = failed && routine.what.kind === 'task' && !!routine.what.prepareMode
  const label = (text: string) => <span className={phone ? 'sr-only' : undefined}>{text}</span>
  const open = acts?.openRun
  return (
    <span
      data-slot="routine-row-actions"
      className={cn('mt-1.5 flex flex-wrap items-center gap-1.5', !failed && !phone && cn('opacity-0 transition-opacity focus-within:opacity-100 has-[[data-slot=run-now]:not([data-phase=idle])]:opacity-100', hoverGroup))}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {scriptFailed ? <button type="button" className={ROW_BUTTON} onClick={onOpen}>View runs</button> : failed ? (
        open?.href ? (
          <a className={cn(ROW_BUTTON, phone && 'px-2 py-1')} href={open.href} target="_blank" rel="noreferrer" aria-label="Open the failed run" title="Open the failed run">
            <ExternalLinkIcon className="size-3" aria-hidden="true" />{label('Open failed run')}
          </a>
        ) : (
          <button type="button" className={cn(ROW_BUTTON, phone && 'px-2 py-1')} aria-label="Open the failed run" title="Open the failed run" onClick={() => (open?.to ? navigate(open.to) : onOpen())}>
            <ExternalLinkIcon className="size-3" aria-hidden="true" />{label('Open failed run')}
          </button>
        )
      ) : null}
      {routine.canRunNow && !scriptFailed ? <RunNowButton routine={routine} actions={actions} /> : null}
    </span>
  )
}

function OverlapCard({ overlap, routines, onMerge, onKeepApart }: { overlap: Overlap; routines: readonly Routine[]; onMerge: (overlap: Overlap) => Promise<void>; onKeepApart: (overlap: Overlap) => void }) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(() => setArmed(false), 4000)
    return () => window.clearTimeout(timer)
  }, [armed])
  const members = overlap.ids.map((id) => routines.find((routine) => routine.id === id)).filter((routine): routine is Routine => !!routine)
  const into = members.find((routine) => routine.id === overlap.into)
  return (
    <div data-slot="routine-overlap" className="mb-2.5 mt-1 rounded-xl border border-pending/40 px-3 py-2.5 text-meta">
      <p className="mb-1 flex items-center gap-2"><CopyIcon className="size-3.5" aria-hidden="true" /><b>{word(members.length)} routines do the same thing</b></p>
      <p className="mb-1.5 text-muted-foreground">{overlap.why}</p>
      <p className="mb-1.5 flex flex-wrap gap-1.5">
        {members.map((routine) => <span key={routine.id} className="rounded-full border border-border px-2 text-xs">{routine.title}</span>)}
      </p>
      {into ? <p className="mb-2">Merge into one: <b>{into.title}</b> <span className="text-muted-foreground">· {into.when} · the others pause and keep their history</span></p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={armed ? 'contrast' : 'primary'}
          disabled={busy}
          onClick={async () => {
            if (!armed) return setArmed(true)
            setBusy(true)
            try {
              await onMerge(overlap)
            } catch (error) {
              toast(error instanceof Error ? error.message : 'Could not merge them', { tone: 'danger' })
            } finally {
              setBusy(false)
              setArmed(false)
            }
          }}
        >
          {armed ? 'Press again to merge' : 'Merge into one'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onKeepApart(overlap)}>Keep them apart</Button>
      </div>
    </div>
  )
}
