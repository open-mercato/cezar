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

/** Without a recorded fire (a GitHub poll), items launched together land within seconds. */
export const FIRE_WINDOW_MS = 60_000

const ms = (iso: string) => new Date(iso).getTime()

/** The chat messages a run posted. */
const messageIds = (run: RoutineRun) => [run.dest.messageId, ...(run.dest.extra ?? []).map((ref) => ref.messageId)].filter((id): id is string => !!id)

/**
 * Every run the thread does not already show, oldest first. A manager job's run IS its chat
 * message, and an automation's failed or asking report is one too: those stay messages, never a
 * second row. A plain report is folded into its row first (`foldedReports`).
 */
export function threadRuns(routines: ReadonlyArray<Pick<Routine, 'id' | 'title' | 'runs'> & { source?: Pick<Routine['source'], 'kind'> }>, shown: ReadonlySet<string> = new Set()): ThreadRun[] {
  return routines
    .filter((routine) => routine.source?.kind !== 'job')
    .flatMap((routine) => routine.runs.map((run) => ({ routine: { id: routine.id, title: routine.title }, run })))
    // A live run keeps its row until it finishes, even if its report lands first.
    .filter((entry) => Number.isFinite(ms(entry.run.at)) && (isLive(entry.run) || !messageIds(entry.run).some((id) => shown.has(id))))
    .sort((a, b) => ms(a.run.at) - ms(b.run.at))
}

/** The thread's messages, as far as `foldedReports` reads them. */
interface ReportMessage {
  id: string
  kind: string
  text?: string
  important?: boolean
  ask?: unknown
  automationReport?: { outcome: string }
}

/**
 * A routine's plain finished-run reports in the thread, by message id, with their text: each folds into
 * its run's row, its report one click away in the row's details. A failure or a report that asks
 * something stays a message, so it still stands out.
 */
export function foldedReports(routines: ReadonlyArray<Pick<Routine, 'runs'> & { source?: Pick<Routine['source'], 'kind'> }>, messages: readonly ReportMessage[]): Map<string, string> {
  const runMessages = new Set(routines
    .filter((routine) => routine.source?.kind !== 'job')
    .flatMap((routine) => routine.runs.filter((run) => !isLive(run) && run.state !== 'failed').flatMap(messageIds)))
  const folded = new Map<string, string>()
  for (const message of messages) {
    if (message.kind !== 'assistant' || message.automationReport?.outcome !== 'success' || message.important || message.ask) continue
    if (runMessages.has(message.id)) folded.set(message.id, message.text ?? '')
  }
  return folded
}

/** A folded run's report text, for its details: without the routine's bold name line and its task card line. */
export function runReport(run: RoutineRun, reports: ReadonlyMap<string, string> | undefined): string | undefined {
  const text = messageIds(run).map((id) => reports?.get(id)).find((found) => found !== undefined)
  if (!text) return undefined
  const lines = text.split(/\r?\n/).filter((line) => !/^\s*\[\[task:[^\]]+\]\]\s*$/.test(line))
  if (/^\*\*[^*]+\*\*\s*$/.test(lines[0] ?? '') && lines.slice(1).some((line) => line.trim())) lines.shift()
  return lines.join('\n').trim() || undefined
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

/** Two runs of one routine came from one fire: the same recorded fire, else close together and both by hand or both not. */
function sameFire(head: ThreadRun, item: ThreadRun): boolean {
  if (head.routine.id !== item.routine.id) return false
  if (head.run.fire || item.run.fire) return head.run.fire === item.run.fire
  return !head.run.manual === !item.run.manual && ms(item.run.at) - ms(head.run.at) <= FIRE_WINDOW_MS
}

/** One slot's runs as thread entries. An entry is keyed by its first run, so a fire that grows keeps its key. */
export function runEntries(runs: readonly ThreadRun[]): RunEntry[] {
  const entries: RunEntry[] = []
  for (const item of runs) {
    const last = entries.at(-1)
    if (item.run.state === 'nothing') {
      // Only one routine's: a folded line then belongs to one routine card (routine-log-attribution.html).
      if (last?.kind === 'idle' && last.items[0]!.routine.id === item.routine.id) last.items.push(item)
      else entries.push({ kind: 'idle', key: `run-${item.run.id}`, items: [item] })
      continue
    }
    const head = last?.kind === 'fire' ? last.items[0]! : last?.kind === 'run' ? last.item : undefined
    if (last && head && sameFire(head, item)) {
      if (last.kind === 'fire') last.items.push(item)
      else entries[entries.length - 1] = { kind: 'fire', key: last.key, items: [head, item] }
      continue
    }
    entries.push({ kind: 'run', key: `run-${item.run.id}`, item })
  }
  // A lone nothing-to-do run is an ordinary row.
  return entries.map((entry) => (entry.kind === 'idle' && entry.items.length === 1 ? { kind: 'run', key: entry.key, item: entry.items[0]! } : entry))
}

/** The pull request (or issue) a run is about, drawn as its chip. */
export function runReference(run: RoutineRun): RunReference | undefined {
  return run.dest.reference ?? run.dest.extra?.find((ref) => ref.reference)?.reference
}

/** The task the run started, when it started one. */
export function runTask(run: RoutineRun): { projectId: string; runId: string } | undefined {
  return run.dest.task ?? run.dest.extra?.find((ref) => ref.task)?.task
}

/** The task's page, when the run started a task. */
export function runTaskTo(run: RoutineRun): string | undefined {
  if (run.dest.openLabel === 'Open its task') return run.dest.to
  return run.dest.extra?.find((ref) => ref.openLabel === 'Open its task')?.to
}

export const isLive = (run: RoutineRun) => run.state === 'running' || run.state === 'queued'

const TASK_OUTCOME: Record<RoutineRun['state'], string> = {
  done: 'Finished',
  nothing: 'Nothing to do',
  cancelled: 'Cancelled',
  failed: 'Failed',
  running: 'Working…',
  queued: 'Queued…',
}

/**
 * The row's one line: what the run came to, or that it is working. A task run's `text` is the
 * task's title, so its line is the recorded result, else a word for its state.
 */
export function runLine(run: RoutineRun): string {
  if (isLive(run)) return TASK_OUTCOME[run.state]
  if (run.result) return run.result
  return runTask(run) ? TASK_OUTCOME[run.state] : run.text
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

/** The run ids after the thread's last row, newest last: the chat's tail follows them (review of #2977). */
export function trailingRunIds(steps: readonly ThreadStep[]): string[] {
  let lastRow = -1
  steps.forEach((step, index) => { if (step.kind === 'row') lastRow = index })
  const after = steps.slice(lastRow + 1)
  // A nothing-to-do poll is no news: it neither scrolls the tail nor counts as new below.
  return after.flatMap((step) => (step.kind !== 'runs' ? [] : step.entries.flatMap((entry) => (entry.kind === 'idle' ? [] : entry.kind === 'run' ? [entry.item] : entry.items)
    .filter((item) => item.run.state !== 'nothing').map((item) => item.run.id))))
}

/** Midnight to midnight: the day dividers' "Today" moves on with the clock. */
export const msUntilTomorrow = (now: Date = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime()
