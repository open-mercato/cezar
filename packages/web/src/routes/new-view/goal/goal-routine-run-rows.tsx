import { ChevronRightIcon, CheckCircle2Icon, CircleMinusIcon, CircleXIcon, ExternalLinkIcon, GitMergeIcon, LoaderCircleIcon, XIcon } from 'lucide-react'
import { useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ReferenceChip } from '@/components/reference-chip'
import { cn } from '@/lib/utils'

import { routinePath } from '../paths'
import type { Routine, RoutineActions, RoutineRun } from '../routines-source'
import { RunNowButton } from '../run-now-button'
import { clockTime, fireCount, isLive, runDuration, runLine, runReference, runTaskTo, type RunEntry, type ThreadRun } from './goal-routine-runs'

/** Shared by the thread's run rows: the routines they belong to, by id, and what Run again needs. */
export interface RunRowsContext {
  workspaceId: string
  routines: ReadonlyMap<string, Routine>
  actions: Pick<RoutineActions, 'runNow'>
}

function RunIcon({ run }: { run: RoutineRun }) {
  const className = 'size-3.5 shrink-0'
  if (isLive(run)) return <LoaderCircleIcon aria-hidden="true" className={cn(className, 'animate-spin text-violet motion-reduce:animate-none')} />
  if (run.state === 'failed') return <CircleXIcon aria-hidden="true" className={cn(className, 'text-danger')} />
  if (run.state === 'cancelled') return <XIcon aria-hidden="true" className={className} />
  if (run.state === 'nothing') return <CircleMinusIcon aria-hidden="true" className={className} />
  if (/^merged\b/i.test(run.text)) return <GitMergeIcon aria-hidden="true" className={cn(className, 'text-violet')} />
  return <CheckCircle2Icon aria-hidden="true" className={cn(className, 'text-success')} />
}

/** A click on the chip or a link inside opens that, not the details. */
const fromControl = (event: MouseEvent) => (event.target as HTMLElement).closest('a, button') !== null

/** One quiet line in the merge-result style (`MergeLine`), with its time; a click opens the details. */
function RowLine({ label, time, icon, chip, text, live = false, open, onToggle, slot }: {
  label: string
  time: string | null
  icon: ReactNode
  chip?: ReactNode
  text: string
  live?: boolean
  open: boolean
  onToggle: () => void
  slot: string
}) {
  return (
    <div
      data-slot={slot}
      data-live={live || undefined}
      onClick={(event) => { if (!fromControl(event)) onToggle() }}
      className="-mx-1.5 flex min-h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-meta text-muted-foreground hover:bg-muted/50 pointer-coarse:min-h-9"
    >
      {time !== null ? <span className="min-w-10 shrink-0 whitespace-nowrap tabular-nums text-soft-foreground">{time}</span> : null}
      {icon}
      {chip ? <span className={cn('flex shrink-0', live && 'animate-pulse motion-reduce:animate-none')}>{chip}</span> : null}
      <span className={cn('min-w-0 flex-1 truncate', live && 'animate-pulse motion-reduce:animate-none')} title={text}>{text}</span>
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

function RunDetails({ item, context }: { item: ThreadRun; context: RunRowsContext }) {
  const { run } = item
  const routine = context.routines.get(item.routine.id)
  const taskTo = runTaskTo(run)
  const reference = runReference(run)
  const duration = runDuration(run)
  const when = isLive(run) ? `started ${clockTime(run.at)}, still working` : `ran ${clockTime(run.at)}${duration ? ` for ${duration}` : ''}`
  return (
    <div data-slot="goal-run-details" className="mb-1 ml-12 flex min-w-0 flex-col gap-0.5 border-l border-border py-1 pl-3 text-meta text-muted-foreground max-md:ml-6">
      <p><span className="text-foreground/90">{item.routine.title}</span> · {when}</p>
      {!isLive(run) && run.text ? <p className="break-words">{run.text}</p> : null}
      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
        {taskTo ? <Link to={taskTo} className={LINK}>Open its task →</Link> : null}
        {reference?.url ? (
          <a href={reference.url} target="_blank" rel="noreferrer" className={cn(LINK, 'inline-flex items-center gap-0.5')}>
            Open {reference.kind === 'PR' ? 'PR' : 'issue'}<ExternalLinkIcon aria-hidden="true" className="size-3" />
          </a>
        ) : null}
        {run.state === 'failed' && routine?.canRunNow ? <RunNowButton routine={routine} actions={context.actions} idleLabel="Run again" /> : null}
        <Link to={routinePath(context.workspaceId, item.routine.id)} className={LINK}>Routine settings</Link>
      </p>
    </div>
  )
}

function RunRow({ item, context, showTime = true }: { item: ThreadRun; context: RunRowsContext; showTime?: boolean }) {
  const [open, setOpen] = useState(false)
  const { run } = item
  const text = runLine(run)
  return (
    <>
      <RowLine
        slot="goal-run-row"
        label={`${clockTime(run.at)}, ${item.routine.title}: ${text}`}
        time={showTime ? clockTime(run.at) : null}
        icon={<RunIcon run={run} />}
        chip={<RunChip run={run} />}
        text={text}
        live={isLive(run)}
        open={open}
        onToggle={() => setOpen((was) => !was)}
      />
      {open ? <RunDetails item={item} context={context} /> : null}
    </>
  )
}

function IdleRow({ items }: { items: readonly ThreadRun[] }) {
  const [open, setOpen] = useState(false)
  const first = clockTime(items[0]!.run.at)
  const last = clockTime(items.at(-1)!.run.at)
  const text = `${items.length} runs · nothing to do · ${first}–${last}`
  return (
    <>
      <RowLine slot="goal-run-idle" label={text} time={last} icon={<CircleMinusIcon aria-hidden="true" className="size-3.5 shrink-0" />} text={text} open={open} onToggle={() => setOpen((was) => !was)} />
      {open ? (
        <ul data-slot="goal-run-details" className="mb-1 ml-12 flex flex-col gap-0.5 border-l border-border py-1 pl-3 text-meta text-muted-foreground max-md:ml-6">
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

/** Runs between two thread rows, in thread order (design routine-run-rows.html, variant B). */
export function GoalRoutineRunRows({ entries, context }: { entries: readonly RunEntry[]; context: RunRowsContext }) {
  if (!entries.length) return null
  return (
    <div data-slot="goal-run-rows" className="flex min-w-0 flex-col">
      {entries.map((entry) => {
        if (entry.kind === 'idle') return <IdleRow key={entry.key} items={entry.items} />
        if (entry.kind === 'run') return <RunRow key={entry.key} item={entry.item} context={context} />
        const head = entry.items[0]!
        return (
          <div key={entry.key} data-slot="goal-run-fire" className="flex min-w-0 flex-col">
            <p className="flex min-h-7 items-center gap-1.5 text-meta text-soft-foreground pointer-coarse:min-h-9">
              <span className="min-w-10 shrink-0 whitespace-nowrap tabular-nums">{clockTime(head.run.at)}</span>
              <span className="truncate text-muted-foreground">{head.routine.title} · {fireCount(entry.items)}</span>
            </p>
            <div className="ml-11.5 flex min-w-0 flex-col max-md:ml-2">
              {entry.items.map((item) => <RunRow key={item.run.id} item={item} context={context} showTime={false} />)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** "Yesterday", "Today": where the thread crosses into a new day. */
export function DayDivider({ label }: { label: string }) {
  return (
    <div data-slot="goal-day-divider" role="separator" aria-label={label} className="flex items-center gap-3 text-xs uppercase tracking-wide text-soft-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
      {label}
    </div>
  )
}
