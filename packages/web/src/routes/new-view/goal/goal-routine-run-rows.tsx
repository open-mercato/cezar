import { BotIcon, ChevronRightIcon, CheckCircle2Icon, CircleMinusIcon, CircleXIcon, ExternalLinkIcon, GitMergeIcon, LoaderCircleIcon, MessageCircleQuestionIcon, PauseCircleIcon, XIcon } from 'lucide-react'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { ReferenceChip } from '@/components/reference-chip'
import { cn } from '@/lib/utils'

import { routinePath } from '../paths'
import { answeredPauseText, answeredPause, needsYou } from '../routines-model'
import type { PastRoutine, Routine, RoutineActions, RoutineRun } from '../routines-source'
import { RunNowButton } from '../run-now-button'
import { useActivityFeeds, type TaskActivityStore } from './goal-working-line'
import { RoutineMarker, useHoverLink, useRoutineHover, useRoutineMarks } from './goal-routine-marks'
import { clockTime, fireCount, isLive, msUntilTomorrow, runDuration, runLine, runReference, runReport, runTask, runTaskTo, type FoldedReport, type RunEntry, type ThreadRun } from './goal-routine-runs'

/** Shared by the thread's run rows. Open details live here, by run id, so a row that joins a fire keeps them open. */
export interface RunRowsContext {
  workspaceId: string
  routines: ReadonlyMap<string, Routine>
  /** Automations that left the goal: their rows say where they ran and link no settings. */
  past?: ReadonlyMap<string, PastRoutine>
  actions: Pick<RoutineActions, 'runNow'>
  open: ReadonlySet<string>
  toggle: (runId: string) => void
  /** Live steps of the goal's running tasks: a live run's details say what its task is doing. */
  activity?: TaskActivityStore | undefined
  /** Routine reports folded into their rows (`foldedReports`), by message id: a row's details show its report. */
  reports?: ReadonlyMap<string, FoldedReport>
}

/** The open details of a thread's run rows, by run id. */
export function useOpenRuns(): Pick<RunRowsContext, 'open' | 'toggle'> {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [toggle] = useState(() => (runId: string) => setOpen((was) => {
    const next = new Set(was)
    if (!next.delete(runId)) next.add(runId)
    return next
  }))
  return { open, toggle }
}

/** Today's date, which changes at midnight so "Today" and "Yesterday" move on with it. */
export function useToday(): string {
  const [today, setToday] = useState(() => new Date().toDateString())
  useEffect(() => {
    const timer = setTimeout(() => setToday(new Date().toDateString()), msUntilTomorrow() + 1_000)
    return () => clearTimeout(timer)
  }, [today])
  return today
}

function RunIcon({ run, resolved }: { run: RoutineRun; resolved: boolean }) {
  const className = 'size-3.5 shrink-0'
  if (resolved) return <PauseCircleIcon aria-hidden="true" className={className} />
  if (isLive(run)) return <LoaderCircleIcon aria-hidden="true" className={cn(className, 'animate-spin text-violet motion-reduce:animate-none')} />
  if (needsYou(run)) return <MessageCircleQuestionIcon aria-hidden="true" className={cn(className, 'text-pending-strong')} />
  if (run.state === 'waiting') return <BotIcon aria-hidden="true" className={cn(className, 'text-violet')} />
  if (run.state === 'failed') return <CircleXIcon aria-hidden="true" className={cn(className, 'text-danger')} />
  if (run.state === 'cancelled') return <XIcon aria-hidden="true" className={className} />
  if (run.state === 'nothing') return <CircleMinusIcon aria-hidden="true" className={className} />
  if (/^(?:PR )?merged\b/i.test(runLine(run))) return <GitMergeIcon aria-hidden="true" className={cn(className, 'text-violet')} />
  return <CheckCircle2Icon aria-hidden="true" className={cn(className, 'text-success')} />
}

/** A click on the chip or a link inside opens that, not the details. */
const fromControl = (event: MouseEvent) => (event.target as HTMLElement).closest('a, button') !== null

/** One quiet line in the merge-result style (`MergeLine`), with its time; a click opens the details. */
function RowLine({ routineId, label, hint, time, icon, chip, text, live = false, open, onToggle, slot }: {
  /** Its routine: the marker and the hover link to its card, when the goal has several. */
  routineId: string
  label: string
  /** The routine's name, on hover (the design's row tooltip). */
  hint: string
  time: string | null
  icon: ReactNode
  chip?: ReactNode
  text: string
  live?: boolean
  open: boolean
  onToggle: () => void
  slot: string
}) {
  const hover = useRoutineHover(routineId)
  return (
    <div
      data-slot={slot}
      data-routine={routineId}
      data-live={live || undefined}
      data-hover={hover ?? undefined}
      title={hint}
      onClick={(event) => { if (!fromControl(event)) onToggle() }}
      {...useHoverLink(routineId, 'row')}
      className={cn('-mx-1.5 flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-meta text-muted-foreground transition-opacity hover:bg-muted/50 pointer-coarse:min-h-9 motion-reduce:transition-none', hover === 'lit' && 'bg-muted/50', hover === 'faded' && 'opacity-40')}
    >
      {time !== null ? <span className="min-w-10 shrink-0 whitespace-nowrap tabular-nums text-soft-foreground">{time}</span> : null}
      <RoutineMarker routineId={routineId} interactive />
      {icon}
      {chip ? <span className={cn('flex shrink-0', live && 'animate-pulse motion-reduce:animate-none')}>{chip}</span> : null}
      <span className={cn('min-w-0 flex-1 truncate', live && 'animate-pulse motion-reduce:animate-none')}>{text}</span>
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${open ? 'Hide' : 'Show'} details: ${label}`}
        onClick={onToggle}
        className="flex size-6 shrink-0 items-center justify-center rounded-sm text-soft-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:size-9"
      >
        <ChevronRightIcon aria-hidden="true" className={cn('size-3.5 transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
      </button>
    </div>
  )
}

function RunChip({ run }: { run: RoutineRun }) {
  const reference = runReference(run)
  if (!reference?.number) return null
  return <ReferenceChip reference={{ kind: reference.kind, number: reference.number, ...(reference.url ? { url: reference.url } : {}) }} taskTitle={`#${reference.number}`} {...(reference.projectId ? { projectId: reference.projectId } : {})} />
}

const LINK = 'rounded-sm text-violet underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50'
const DETAILS = 'mb-1 ml-12 flex min-w-0 flex-col gap-0.5 border-l border-border py-1 pl-3 text-meta text-muted-foreground max-md:ml-6'

/** What a live run's task is doing now: its newest step, else its title. */
function ActivityLine({ run, store }: { run: RoutineRun; store: TaskActivityStore | undefined }) {
  const feeds = useActivityFeeds(store)
  const task = runTask(run)
  const step = task ? feeds[`${task.projectId}/${task.runId}`]?.recent.at(-1)?.text : undefined
  const line = step ?? (task ? run.text : undefined)
  return line ? <p data-slot="goal-run-activity" className="break-words">{line}</p> : null
}

function RunDetails({ item, context }: { item: ThreadRun; context: RunRowsContext }) {
  const { run } = item
  const routine = context.routines.get(item.routine.id)
  const past = routine ? undefined : context.past?.get(item.routine.id)
  const taskTo = runTaskTo(run)
  const reference = runReference(run)
  const duration = runDuration(run)
  const live = isLive(run)
  const waiting = run.state === 'waiting'
  const when = live ? `started ${clockTime(run.at)}, still working` : waiting ? `started ${clockTime(run.at)}, ${needsYou(run) ? 'needs your answer' : 'with the manager'}` : `ran ${clockTime(run.at)}${duration ? ` for ${duration}` : ''}`
  // A task run's text is its title; any other run's text is already its row's line.
  const title = runTask(run) ? run.text : undefined
  const line = runLine(run)
  const report = live ? undefined : runReport(run, context.reports)
  return (
    <div data-slot="goal-run-details" className={DETAILS}>
      <p><span className="text-foreground/90">{item.routine.title}</span> · {when}</p>
      {past ? <p data-slot="goal-run-past">Ran in {past.projectName}. This routine no longer runs for this goal.</p> : null}
      {live ? <ActivityLine run={run} store={context.activity} /> : report ? (
        <div data-slot="goal-run-report" className="min-w-0 break-words text-foreground/90"><ChatMessageBody text={report} /></div>
      ) : (
        <>
          {title ? <p className="break-words">{title}</p> : null}
          {run.text && run.text !== line && !title ? <p className="break-words">{run.text}</p> : null}
          {line && !waiting ? <p className="break-words">{line}</p> : null}
        </>
      )}
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        {taskTo ? <Link to={taskTo} className={LINK}>Open its task →</Link> : null}
        {reference?.url ? (
          <a href={reference.url} target="_blank" rel="noreferrer" className={cn(LINK, 'inline-flex items-center gap-0.5')}>
            Open {reference.kind === 'PR' ? 'PR' : 'issue'}<ExternalLinkIcon aria-hidden="true" className="size-3" />
          </a>
        ) : null}
        {/* Retrying one item needs its receipt, which only the routine page reads: this runs the routine. */}
        {run.state === 'failed' && routine?.canRunNow && !answeredPause(routine, run) ? <RunNowButton routine={routine} actions={context.actions} idleLabel="Run routine again" /> : null}
        {past ? null : <Link to={routinePath(context.workspaceId, item.routine.id)} className={LINK}>Routine settings</Link>}
      </p>
    </div>
  )
}

function RunRow({ item, context, showTime = true }: { item: ThreadRun; context: RunRowsContext; showTime?: boolean }) {
  const { run } = item
  const resolved = answeredPause(context.routines.get(item.routine.id), run)
  const text = resolved ? answeredPauseText(run) : runLine(run)
  const open = context.open.has(run.id)
  return (
    <>
      <RowLine
        routineId={item.routine.id}
        slot="goal-run-row"
        label={`${clockTime(run.at)}, ${item.routine.title}: ${text}`}
        hint={item.routine.title}
        time={showTime ? clockTime(run.at) : null}
        icon={<RunIcon run={run} resolved={resolved} />}
        chip={<RunChip run={run} />}
        text={text}
        live={isLive(run)}
        open={open}
        onToggle={() => context.toggle(run.id)}
      />
      {open ? <RunDetails item={item} context={context} /> : null}
    </>
  )
}

function IdleRow({ items, context }: { items: readonly ThreadRun[]; context: RunRowsContext }) {
  const head = items[0]!.run.id
  const open = context.open.has(head)
  const first = clockTime(items[0]!.run.at)
  const last = clockTime(items.at(-1)!.run.at)
  const text = `${items.length} runs · nothing to do · ${first}–${last}`
  const names = [...new Set(items.map((item) => item.routine.title))].join(', ')
  return (
    <>
      <RowLine routineId={items[0]!.routine.id} slot="goal-run-idle" label={text} hint={names} time={last} icon={<CircleMinusIcon aria-hidden="true" className="size-3.5 shrink-0" />} text={text} open={open} onToggle={() => context.toggle(head)} />
      {open ? (
        <ul data-slot="goal-run-details" className={DETAILS}>
          {items.map((item) => (
            <li key={item.run.id} className="break-words">
              <span className="tabular-nums text-foreground/90">{clockTime(item.run.at)}</span> {item.routine.title} · {item.run.text}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  )
}

/** One fire that touched several items: "10:05 · Self-review PRs · 2 PRs", or "10:05 [A] 2 PRs" once a marker names it. */
function FireRows({ items, context }: { items: readonly ThreadRun[]; context: RunRowsContext }) {
  const head = items[0]!
  const marked = useRoutineMarks().marks.has(head.routine.id)
  const hover = useRoutineHover(head.routine.id)
  return (
    <div data-slot="goal-run-fire" className="flex min-w-0 flex-col">
      <p {...useHoverLink(head.routine.id, 'row')} className={cn('flex min-h-7 items-center gap-1.5 text-meta text-soft-foreground transition-opacity pointer-coarse:min-h-9 motion-reduce:transition-none', hover === 'faded' && 'opacity-40')}>
        <span className="min-w-10 shrink-0 whitespace-nowrap tabular-nums">{clockTime(head.run.at)}</span>
        <RoutineMarker routineId={head.routine.id} interactive />
        <span className="truncate text-muted-foreground" title={marked ? head.routine.title : undefined}>{marked ? fireCount(items) : `${head.routine.title} · ${fireCount(items)}`}</span>
      </p>
      <div className="ml-11.5 flex min-w-0 flex-col max-md:ml-2">
        {items.map((item) => <RunRow key={item.run.id} item={item} context={context} showTime={false} />)}
      </div>
    </div>
  )
}

/** Runs between two thread rows, in thread order (design routine-run-rows.html, variant B). */
export function GoalRoutineRunRows({ entries, context }: { entries: readonly RunEntry[]; context: RunRowsContext }) {
  if (!entries.length) return null
  return (
    <div data-slot="goal-run-rows" className="flex min-w-0 flex-col">
      {entries.map((entry) => {
        if (entry.kind === 'idle') return <IdleRow key={entry.key} items={entry.items} context={context} />
        if (entry.kind === 'run') return <RunRow key={entry.key} item={entry.item} context={context} />
        return <FireRows key={entry.key} items={entry.items} context={context} />
      })}
    </div>
  )
}

/** "Yesterday", "Today": where the thread crosses into a new day. */
export function DayDivider({ label }: { label: string }) {
  return (
    <div data-slot="goal-day-divider" role="separator" aria-label={label} className="flex items-center gap-3 eyebrow font-normal tracking-[0.04em] text-soft-foreground/70 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      {label}
    </div>
  )
}
