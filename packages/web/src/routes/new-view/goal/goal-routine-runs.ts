/**
 * A goal's routine runs as quiet rows in its thread (design routine-run-rows.html, variant B):
 * one status row per run, a fire that touched several PRs under one header, and back-to-back
 * nothing-to-do runs folded into one line.
 */
import type { Routine, RoutineRun, RunReference } from '../routines-source'

export interface ThreadRun {
  routine: Pick<Routine, 'id' | 'title'>
  run: RoutineRun
}

export type RunEntry =
  /** One run: time · icon · chip · outcome. */
  | { kind: 'run'; key: string; item: ThreadRun }
  /** One fire of a routine that touched several items: "10:05 · Self-review PRs · 2 PRs". */
  | { kind: 'fire'; key: string; items: ThreadRun[] }
  /** Back-to-back nothing-to-do runs: "3 runs · nothing to do · 09:00–09:30". */
  | { kind: 'idle'; key: string; items: ThreadRun[] }

/** Items a fan-out routine launches from one fire land within seconds of each other. */
export const FIRE_WINDOW_MS = 60_000

const ms = (iso: string) => new Date(iso).getTime()

/** Every run of the goal's routines, oldest first. */
export function threadRuns(routines: ReadonlyArray<Pick<Routine, 'id' | 'title' | 'runs'>>): ThreadRun[] {
  return routines
    .flatMap((routine) => routine.runs.map((run) => ({ routine: { id: routine.id, title: routine.title }, run })))
    .filter((entry) => Number.isFinite(ms(entry.run.at)))
    .sort((a, b) => ms(a.run.at) - ms(b.run.at))
}

/**
 * Runs placed between the thread's rows by time: slot `i` holds the runs before row `i`, the
 * last slot the runs after every row. `times` must be in thread order.
 */
export function placeRuns(times: readonly string[], runs: readonly ThreadRun[]): ThreadRun[][] {
  const slots: ThreadRun[][] = Array.from({ length: times.length + 1 }, () => [])
  let row = 0
  for (const entry of runs) {
    const at = ms(entry.run.at)
    while (row < times.length && ms(times[row]!) <= at) row += 1
    slots[row]!.push(entry)
  }
  return slots
}

/** One slot's runs as thread entries. */
export function runEntries(runs: readonly ThreadRun[]): RunEntry[] {
  const entries: RunEntry[] = []
  for (const item of runs) {
    const last = entries.at(-1)
    if (item.run.state === 'nothing') {
      if (last?.kind === 'idle') last.items.push(item)
      else entries.push({ kind: 'idle', key: `idle-${item.run.id}`, items: [item] })
      continue
    }
    const head = last?.kind === 'fire' ? last.items[0]! : last?.kind === 'run' ? last.item : undefined
    if (last && head && last.kind !== 'idle' && head.routine.id === item.routine.id && ms(item.run.at) - ms(head.run.at) <= FIRE_WINDOW_MS) {
      if (last.kind === 'fire') last.items.push(item)
      else entries[entries.length - 1] = { kind: 'fire', key: `fire-${head.run.id}`, items: [head, item] }
      continue
    }
    entries.push({ kind: 'run', key: `run-${item.run.id}`, item })
  }
  // A lone nothing-to-do run is an ordinary row.
  return entries.map((entry) => (entry.kind === 'idle' && entry.items.length === 1 ? { kind: 'run', key: `run-${entry.items[0]!.run.id}`, item: entry.items[0]! } : entry))
}

/** The pull request (or issue) a run is about, drawn as its chip. */
export function runReference(run: RoutineRun): RunReference | undefined {
  return run.dest.reference ?? run.dest.extra?.find((ref) => ref.reference)?.reference
}

/** The task the run started, when it started one. */
export function runTaskTo(run: RoutineRun): string | undefined {
  if (run.dest.openLabel === 'Open its task') return run.dest.to
  return run.dest.extra?.find((ref) => ref.openLabel === 'Open its task')?.to
}

export const isLive = (run: RoutineRun) => run.state === 'running' || run.state === 'queued'

/** The row's one line: the outcome, or what the run is doing while it works. */
export function runLine(run: RoutineRun): string {
  if (run.state === 'queued') return 'Queued…'
  if (run.state === 'running') return run.said ? `${run.text.replace(/[.…]+$/, '')}…` : 'Working…'
  return run.text
}

/** "6m", "40s", "1h 5m". */
export function runDuration(run: RoutineRun): string | undefined {
  if (!run.finishedAt) return undefined
  const seconds = Math.round((ms(run.finishedAt) - ms(run.at)) / 1000)
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`
}

export const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** "N PRs" when every item is a pull request, else "N runs". */
export function fireCount(items: readonly ThreadRun[]): string {
  const prs = items.every((item) => runReference(item.run)?.kind === 'PR')
  return `${items.length} ${prs ? 'PRs' : 'runs'}`
}

/** The day divider's words: Today, Yesterday, or the date. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso)
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return at.toLocaleDateString([], { day: 'numeric', month: 'short', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
}

export const dayKey = (iso: string) => new Date(iso).toDateString()

export type ThreadStep =
  | { kind: 'row'; index: number }
  | { kind: 'runs'; key: string; entries: RunEntry[] }
  | { kind: 'divider'; key: string; label: string }

/**
 * The thread's rows with the routine runs placed between them by time, and a day divider where
 * the thread crosses into a new day once it spans more than one (design routine-run-rows.html).
 */
export function threadPlan(times: readonly string[], runs: readonly ThreadRun[], now: Date = new Date()): ThreadStep[] {
  const slots = placeRuns(times, runs)
  const days = new Set([...times, ...runs.map((entry) => entry.run.at)].map(dayKey))
  const dividers = days.size > 1
  const steps: ThreadStep[] = []
  let day: string | null = null
  const enter = (at: string) => {
    const key = dayKey(at)
    if (!dividers || key === day) return
    day = key
    steps.push({ kind: 'divider', key: `day-${key}`, label: dayLabel(at, now) })
  }
  slots.forEach((slot, index) => {
    let chunk: ThreadRun[] = []
    const flush = () => {
      if (chunk.length) steps.push({ kind: 'runs', key: `runs-${chunk[0]!.run.id}`, entries: runEntries(chunk) })
      chunk = []
    }
    for (const entry of slot) {
      if (dividers && dayKey(entry.run.at) !== day) { flush(); enter(entry.run.at) }
      chunk.push(entry)
    }
    flush()
    if (index < times.length) {
      enter(times[index]!)
      steps.push({ kind: 'row', index })
    }
  })
  return steps
}
