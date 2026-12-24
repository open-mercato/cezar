/**
 * What the Routines page says about routines, in plain words (prototype `routines.js`, chosen 1 Dec):
 * when one needs you, what a week of runs achieved, and which routines do the same thing.
 */
import { SCHEDULE_HOURS_OPTIONS, type AutomationSchedule, type RoutineResult } from '@open-mercato/cezar-api-client'

import type { Routine, RoutineRun, RoutineRunState } from './routines-source'

// ---- the editor's "when" ------------------------------------------------------------------------

export type When =
  | { k: 'every'; minutes: number }
  | { k: 'daily' | 'weekdays'; at: string }
  | { k: 'weekly'; day: number; at: string }
  /** Any schedule list from the Builder (spec 2026-12-15-cron-schedules), with its pinned zone. */
  | { k: 'schedule'; schedules: AutomationSchedule[]; timeZone?: string }

/** Manager jobs run every N minutes; automations every 1–12 hours (`automationScheduleSchema.every`). */
export const ASK_EVERY = [15, 30, 60, 120, 240, 360, 720, 1440]
export const TASK_EVERY = SCHEDULE_HOURS_OPTIONS.map((hours) => hours * 60)

const closest = (options: readonly number[], minutes: number) =>
  options.reduce((best, option) => (Math.abs(option - minutes) < Math.abs(best - minutes) ? option : best))

/** The allowed automation interval closest to `minutes` (an "every day" job has no `hours` twin). */
export function taskEvery(minutes: number): number {
  return closest(TASK_EVERY, minutes)
}

/** The manager-job interval closest to `minutes` (a 3-hour automation has no job twin). */
export function askEvery(minutes: number): number {
  return closest(ASK_EVERY, minutes)
}

export function scheduleOf(when: When): AutomationSchedule {
  if (when.k === 'schedule') return when.schedules[0] ?? { type: 'daily', hour: 9, minute: 0 }
  if (when.k === 'every') return { type: 'hours', every: (taskEvery(when.minutes) / 60) as AutomationSchedule['every'] }
  const [hour = 9, minute = 0] = when.at.split(':').map(Number)
  return when.k === 'weekly' ? { type: 'weekly', day: when.day, hour, minute } : { type: when.k, hour, minute }
}

/** The schedules a "when" stores, and its pinned zone: what the Builder edits. */
export function schedulesOf(when: When): { schedules: AutomationSchedule[]; timeZone?: string } {
  if (when.k === 'schedule') return { schedules: when.schedules, ...(when.timeZone ? { timeZone: when.timeZone } : {}) }
  return { schedules: [scheduleOf(when)] }
}

const pad = (n: number | undefined, fallback: number) => String(n ?? fallback).padStart(2, '0')

/** A stored schedule as the editor's "when"; `null` for a one-off (`once`), which the sheet cannot pick. */
export function whenOf(schedule: AutomationSchedule): When | null {
  const at = `${pad(schedule.hour, 4)}:${pad(schedule.minute, 0)}`
  switch (schedule.type) {
    case 'hours': return { k: 'every', minutes: (schedule.every ?? 6) * 60 }
    case 'weekly': return { k: 'weekly', day: schedule.day ?? 1, at }
    case 'daily':
    case 'weekdays': return { k: schedule.type, at }
    default: return null
  }
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const STUCK_MS = 6 * 60 * 60 * 1000

export interface Week {
  runs: number
  done: number
  nothing: number
  cancelled: number
  failed: number
}

export function weekOf(routine: Routine, now = Date.now()): Week {
  if (routine.week) return { runs: routine.runs7d, ...routine.week }
  const week: Week = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0 }
  for (const run of routine.runs) {
    if (now - Date.parse(run.at) > WEEK_MS) continue
    week.runs++
    if (run.state === 'done' || run.state === 'nothing' || run.state === 'cancelled' || run.state === 'failed') week[run.state]++
  }
  // The read model counts every run of the week; `runs` holds only the newest few.
  if (routine.runs7d > week.runs) week.runs = routine.runs7d
  return week
}

/** "This week, 12 runs: 9 did something · 2 cancelled · 1 failed" (prototype `rtWeekLine`). */
export function weekLine(routine: Routine, now = Date.now()): string {
  const week = weekOf(routine, now)
  const parts = [
    week.done ? `${week.done} did something` : '',
    week.nothing ? `${week.nothing} quiet ${week.nothing === 1 ? 'check' : 'checks'}` : '',
    week.cancelled ? `${week.cancelled} cancelled` : '',
    week.failed ? `${week.failed} failed` : '',
  ].filter(Boolean)
  return `This week, ${week.runs} ${week.runs === 1 ? 'run' : 'runs'}${parts.length ? `: ${parts.join(' · ')}` : ''}`
}

/** The row's right-hand words: what it achieved, else why not. */
export function achievedLine(routine: Routine, now = Date.now()): string {
  if (routine.results?.length) return resultSummary(routine.results)
  const week = weekOf(routine, now)
  if (week.done) return `Did something ${week.done} ${week.done === 1 ? 'time' : 'times'}`
  if (week.runs) return week.nothing ? `${week.nothing} with nothing to do` : `${week.runs} ${week.runs === 1 ? 'run' : 'runs'} this week`
  return routine.runs.length ? 'No runs this week' : 'No runs yet'
}

// ---- the Runs log: what happened, not every idle tick ------------------------------------------

/** A check that started nothing: nothing to do, skipped, or an item already handled. */
export const isQuiet = (run: RoutineRun): boolean => run.state === 'nothing' && !run.retryReceiptId

/** The runs with an already-handled item listed once, at its newest read (older servers logged one per tick). */
export function distinctRuns(runs: readonly RoutineRun[]): RoutineRun[] {
  const seen = new Set<string>()
  return runs.filter((run) => {
    if (!run.handled) return true
    const ref = run.dest.reference
    const key = ref ? `${ref.kind}:${ref.projectId ?? ''}:${ref.number}` : run.dest.label
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export type RunLogEntry =
  | { kind: 'run'; run: RoutineRun }
  /** Consecutive quiet checks, folded into one muted line; `lastAt` is the newest. */
  | { kind: 'quiet'; count: number; lastAt: string }

/**
 * The Runs log, newest first: runs that did something or failed, each on its own row; quiet checks
 * between them fold into one line unless `showQuiet`. `limit` caps the rows, a fold line not counted.
 */
export function runLog(runs: readonly RoutineRun[], showQuiet: boolean, limit = 8): RunLogEntry[] {
  const out: RunLogEntry[] = []
  let rows = 0
  let fold: Extract<RunLogEntry, { kind: 'quiet' }> | null = null
  for (const run of distinctRuns(runs)) {
    if (isQuiet(run) && !showQuiet) {
      if (fold) fold.count++
      else out.push(fold = { kind: 'quiet', count: 1, lastAt: run.at })
      continue
    }
    if (rows === limit) break
    fold = null
    out.push({ kind: 'run', run })
    rows++
  }
  return out
}

export type Tone = 'ask' | 'bad' | 'warn'
export type FixAction = 'turn-on' | 'run-now' | 'open-task' | 'overlap'

export interface Attention {
  tone: Tone
  short: string
  text: string
  fix?: { label: string; action: FixAction }
  /** The flag is an overlap: the page counts the overlap once, not per routine. */
  overlap?: boolean
}

export interface Overlap {
  id: string
  ids: string[]
  why: string
  /** The routine the others merge into: the busiest one, kept as it is. */
  into: string
  goalId: string | null
}

/** A waiting run whose task a card puts in front of the user; any other waiting run is its manager's. */
export const needsYou = (run: Pick<RoutineRun, 'state' | 'waitingOn'>): boolean => run.state === 'waiting' && run.waitingOn === 'you'

/** A waiting run's words: who has it now. */
export const waitingWords = (run: Pick<RoutineRun, 'state' | 'waitingOn'>): string => (needsYou(run) ? 'Needs you' : 'With manager')

const lastFinished = (routine: Pick<Routine, 'runs'>): RoutineRun | undefined => routine.runs.find((run) => run.state !== 'queued' && run.state !== 'running')

/** The server's script-change pause row (`pauseForChange`); once the routine is on again, it was approved. */
const SCRIPT_PAUSE_RE = /^Paused: .+ (?:changed|is gone) since this automation was enabled\./

/**
 * A script-change pause the user has answered: the routine is on again (enabling approved the
 * script) or a newer run followed. Its row stays in the log, drawn as resolved, not failed.
 */
export function answeredPause(routine: Pick<Routine, 'on' | 'runs'> | undefined, run: RoutineRun): boolean {
  if (!routine || run.state !== 'failed' || !SCRIPT_PAUSE_RE.test(run.why ?? run.text)) return false
  return !!routine.on || (routine.runs?.findIndex((other) => other.id === run.id) ?? -1) > 0
}

/** An answered pause's line, in place of the server's "review it and enable it again". */
export const answeredPauseText = (run: RoutineRun): string =>
  / is gone since /.test(run.why ?? run.text) ? 'Paused: script missing · fixed, resumed' : 'Paused: script changed · approved, resumed'

/** The last finished run failed, and nothing since has answered it: no newer run, no approval of a paused script. */
export function openFailure(routine: Pick<Routine, 'runs' | 'on'>): RoutineRun | undefined {
  const last = lastFinished(routine)
  if (last?.state !== 'failed' || routine.runs[0] !== last) return undefined
  return answeredPause(routine, last) ? undefined : last
}

export function attentionOf(routine: Routine, overlaps: readonly Overlap[], now = Date.now()): Attention | null {
  if (routine.pending) return { tone: 'ask', short: 'Waiting for your yes', text: 'Off until you turn it on.', fix: { label: 'Turn on', action: 'turn-on' } }
  const conv = routine.conversion
  if (conv?.status === 'proposal' && conv.proposalChoice !== 'keep') {
    return {
      tone: 'ask',
      short: conv.pctSaved ? `Optimization ready · ~${conv.pctSaved} % fewer tokens` : 'Optimization ready',
      text: 'An optimization is ready to review in Cost.',
    }
  }
  if (conv?.status === 'waitfile') {
    return {
      tone: 'warn',
      short: 'Waiting for script file',
      text: `Waiting for ${conv.scriptFile ?? 'the script file'} to land on main.`,
    }
  }
  if (conv && (conv.consecutiveScriptFailures ?? 0) >= 3) {
    return {
      tone: 'bad',
      short: 'Script failing',
      text: `The script failed ${conv.consecutiveScriptFailures} rounds in a row.`,
    }
  }
  if (!routine.on) return null
  const running = routine.runs.find((run) => run.state === 'running')
  if (running && now - Date.parse(running.at) > STUCK_MS) {
    const hours = Math.floor((now - Date.parse(running.at)) / 3_600_000)
    return { tone: 'bad', short: `Running for ${hours} hours`, text: `This run started ${hours} hours ago. It may be stuck.`, ...(running.dest.to ? { fix: { label: 'Open its task', action: 'open-task' as const } } : {}) }
  }
  // With its manager it needs nothing from the user; only a card put to them does.
  const parked = lastFinished(routine)
  if (parked && needsYou(parked)) {
    return { tone: 'ask', short: 'Needs you', text: 'A question from its task is waiting for your answer.', ...(parked.dest.to ? { fix: { label: 'Open its task', action: 'open-task' as const } } : {}) }
  }
  const last = openFailure(routine)
  if (last) {
    return { tone: 'bad', short: 'Last run failed', text: last.why ?? 'The last run failed.', fix: routine.canRunNow ? { label: 'Run it again', action: 'run-now' } : last.dest.to ? { label: 'Open its task', action: 'open-task' } : undefined }
  }
  const week = weekOf(routine, now)
  const overlap = overlaps.find((candidate) => candidate.ids.includes(routine.id))
  if (week.runs >= 6 && week.cancelled / week.runs > 0.35) {
    const pct = Math.round((100 * week.cancelled) / week.runs)
    return { tone: 'warn', short: `${pct}% cancelled`, text: `${week.cancelled} of ${week.runs} runs this week were cancelled.`, ...(overlap ? { fix: { label: 'See the overlap', action: 'overlap' as const }, overlap: true } : {}) }
  }
  if (overlap) return { tone: 'warn', short: 'Overlaps', text: 'Does the same as another routine.', fix: { label: 'See the overlap', action: 'overlap' }, overlap: true }
  return null
}

/**
 * A routine row's own buttons (prototype `rtRunActs`, scenario rt-row-acts): a failed last run
 * shows Open failed run and Rerun; a finished one offers Run again on hover, never on a phone.
 * Rerun uses the same run API as the sheet's Run now, so only routines that can run now get it.
 */
export interface RowActions {
  failed: boolean
  /** The failed run to open; `null` = it has no task or page of its own, so the sheet opens. */
  openRun?: { to?: string; href?: string } | null
  rerun: boolean
}

export function rowActions(routine: Routine, phone: boolean): RowActions | null {
  if (routine.pending) return null
  const last = lastFinished(routine)
  if (!last) return null
  const failed = last.state === 'failed' && !answeredPause(routine, last)
  if (!failed && phone) return null
  const inFlight = routine.runs.some((run) => run.state === 'running' || run.state === 'queued')
  const rerun = routine.canRunNow && !inFlight
  if (!failed) return rerun ? { failed, rerun } : null
  const openRun = last.dest.to || last.dest.href ? { ...(last.dest.to ? { to: last.dest.to } : { href: last.dest.href }) } : null
  return { failed, openRun, rerun }
}

/** The row's dot (prototype `rtStateDot`). */
export function stateDot(routine: Routine, attention: Attention | null): 'wait' | 'off' | 'fail' | 'done' {
  if (routine.pending) return 'wait'
  if (!routine.on) return 'off'
  if (attention?.tone === 'bad') return 'fail'
  if (attention) return 'wait'
  return 'done'
}

/** What needs a look: each flagged routine once, and an overlap once however many routines it spans. */
export function needItems(routines: readonly Routine[], attention: ReadonlyMap<string, Attention | null>, overlaps: readonly Overlap[]): string[] {
  const own = routines.flatMap((routine) => {
    const flag = attention.get(routine.id)
    return flag && !flag.overlap ? [flag.short] : []
  })
  return [...own, ...overlaps.map(() => 'Overlap')]
}

// ---- overlaps -----------------------------------------------------------------------------------

/**
 * Routines that do the same thing: automations running the same workflow on a timer, or on the
 * same GitHub events. `quick-task` runs differ by prompt, so two
 * of them overlap only when the prompt is the same too. Manager jobs overlap on an identical prompt.
 */
export function findOverlaps(routines: readonly Routine[], keptApart: ReadonlySet<string>): Overlap[] {
  const groups = new Map<string, Routine[]>()
  for (const routine of routines) {
    if (routine.pending || !routine.on) continue
    const key = overlapKey(routine)
    if (!key) continue
    groups.set(key, [...(groups.get(key) ?? []), routine])
  }
  const out: Overlap[] = []
  for (const list of groups.values()) {
    if (list.length < 2) continue
    const ids = list.map((routine) => routine.id).sort()
    const id = ids.join('+')
    if (keptApart.has(id)) continue
    const into = [...list].sort((a, b) => weekOf(b).runs - weekOf(a).runs)[0]!
    const first = list[0]!
    const why = first.what.kind === 'ask'
      ? 'They ask the manager the same thing.'
      : first.triggerKind === 'github-event'
        ? `They listen for the same GitHub events and run ${first.what.workflow}. The first to see an item usually takes it, so the others are cancelled or never run.`
        : `They run ${first.what.workflow} on a timer${new Set(list.map((routine) => routine.what.kind === 'task' ? routine.what.project : '')).size > 1 ? ' across these projects' : ''}, so they keep picking up the same work.`
    const goals = new Set(list.map((routine) => routine.goalId))
    out.push({ id, ids, why, into: into.id, goalId: goals.size === 1 ? first.goalId : null })
  }
  return out
}

function overlapKey(routine: Routine): string | null {
  if (routine.what.kind === 'ask') return `ask|${routine.what.prompt.trim().toLowerCase()}`
  // The workflow and prompt alone do not describe the work a script does.
  if (routine.what.prepareMode) return null
  const prompt = routine.what.workflow === 'quick-task' ? `|${routine.what.prompt.trim().toLowerCase()}` : ''
  if (routine.triggerKind === 'github-event' || routine.triggerKind === 'tracker-event') return `${routine.triggerKind}|${routine.raw.split(', ').sort().join(',')}|${routine.what.workflow}${prompt}`
  return `timer|${routine.what.workflow}${prompt}`
}

const KEPT_KEY = 'cez-new-view-routines-kept-apart'

export function readKeptApart(): Set<string> {
  try {
    const raw = localStorage.getItem(KEPT_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

const KEPT_EVENT = 'cez-new-view-routines-kept-apart'

export function writeKeptApart(ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(KEPT_KEY, JSON.stringify([...ids]))
  } catch {
    // Private mode: the suggestion comes back next visit.
  }
  window.dispatchEvent(new Event(KEPT_EVENT))
}

/** Calls `listener` when the kept-apart pairs change, here or in another tab; returns the unsubscribe. */
export function subscribeKeptApart(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === KEPT_KEY) listener() }
  window.addEventListener(KEPT_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(KEPT_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}

// ---- groups (one line per goal) -----------------------------------------------------------------

export interface RoutineGroup {
  key: string
  title: string
  /** `unlinked`: project routines in no goal, once the workspace has goals (spec 2026-12-16 § 3). */
  kind: 'goal' | 'workspace' | 'project' | 'unlinked'
  goalId: string | null
  routines: Routine[]
}

/**
 * One line per goal (prototype `rtGroups`). A routine with no goal serves the workspace itself;
 * unlinked automations get a line per project, so a workspace with no goals yet still reads in
 * groups [routines-unlinked-groups].
 */
export function groupRoutines(routines: readonly Routine[], goals: ReadonlyArray<{ id: string; title: string; done: boolean }>): RoutineGroup[] {
  const groups = new Map<string, RoutineGroup>()
  const add = (key: string, make: () => Omit<RoutineGroup, 'routines'>, routine: Routine) => {
    const group = groups.get(key) ?? { ...make(), routines: [] }
    group.routines.push(routine)
    groups.set(key, group)
  }
  for (const routine of routines) {
    const goal = routine.goalId ? goals.find((candidate) => candidate.id === routine.goalId) : undefined
    if (goal) add(`goal:${goal.id}`, () => ({ key: `goal:${goal.id}`, title: goal.title, kind: 'goal', goalId: goal.id }), routine)
    else if (routine.source.kind === 'automation' && goals.some((candidate) => !candidate.done)) {
      add('unlinked', () => ({ key: 'unlinked', title: 'Not in a goal yet', kind: 'unlinked', goalId: null }), routine)
    } else if (routine.source.kind === 'automation') {
      const { projectId, projectName } = routine.source
      add(`project:${projectId}`, () => ({ key: `project:${projectId}`, title: `${projectName}`, kind: 'project', goalId: null }), routine)
    } else add('workspace', () => ({ key: 'workspace', title: 'The workspace itself', kind: 'workspace', goalId: null }), routine)
  }
  const order = (group: RoutineGroup) => (group.kind === 'goal' ? goals.findIndex((goal) => goal.id === group.goalId) : group.kind === 'unlinked' ? 900 : group.kind === 'project' ? 1000 : 2000)
  return [...groups.values()].sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title))
}

export function weeklyResults(routines: readonly Routine[]): RoutineResult[] {
  const unique = new Map<string, RoutineResult>()
  for (const routine of routines) {
    for (const result of routine.results ?? []) {
      const key = `${result.kind}:${result.url}`
      const prior = unique.get(key)
      if (!prior || result.at < prior.at) unique.set(key, result)
    }
  }
  return [...unique.values()].sort((a, b) => b.at.localeCompare(a.at))
}

const RESULT_WORDS = {
  'pr-merged': { label: 'PR', verb: 'merged' },
  'issue-fixed': { label: 'issue', verb: 'fixed' },
  'alert-handled': { label: 'alert', verb: 'handled' },
  'review-posted': { label: 'review', verb: 'posted' },
} as const

export function resultSummary(results: readonly RoutineResult[]): string {
  const counts = { 'pr-merged': 0, 'issue-fixed': 0, 'alert-handled': 0, 'review-posted': 0 }
  for (const result of results) counts[result.kind]++
  return (Object.keys(counts) as Array<RoutineResult['kind']>).flatMap((kind) => {
    const count = counts[kind]
    const { label, verb } = RESULT_WORDS[kind]
    return count ? [`${count} ${label}${count === 1 ? '' : 's'} ${verb}`] : []
  }).join(' · ')
}

export function resultLabel(result: RoutineResult): string {
  const { label, verb } = RESULT_WORDS[result.kind]
  const slug = new URL(result.url).pathname.split('/').filter(Boolean).at(-1)
  const ref = slug && /^[\w-]{1,32}$/.test(slug) ? ` ${/^\d+$/.test(slug) ? '#' : ''}${slug}` : ''
  return `${verb[0]!.toUpperCase()}${verb.slice(1)} ${label}${ref}`
}

export function groupSummary(group: RoutineGroup, results: readonly RoutineResult[]): string {
  if (results.length) return `${resultSummary(results)} this week`
  let runs = 0
  let done = 0
  let failed = 0
  let nothing = 0
  let cancelled = 0
  for (const routine of group.routines) {
    const week = weekOf(routine)
    runs += week.runs
    done += week.done
    failed += week.failed
    nothing += week.nothing
    cancelled += week.cancelled
  }
  if (!runs) return group.routines.some((routine) => routine.runs.length) ? 'No runs this week' : 'No runs yet'
  const details = [done ? `${done} completed` : '', failed ? `${failed} failed` : '', cancelled ? `${cancelled} cancelled` : '', nothing ? `${nothing} quiet` : ''].filter(Boolean)
  return [`${runs} ${runs === 1 ? 'run' : 'runs'} this week`, ...details].join(' · ')
}

/** The newest runs across a group, oldest first, for its strip. */
export function groupStrip(group: RoutineGroup, n = 18): RoutineRunState[] {
  return group.routines
    .flatMap((routine) => routine.runs.slice(0, 12))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, n)
    .reverse()
    .map((run) => run.state)
}

export function word(n: number): string {
  return ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][n] ?? String(n)
}

/** The rail's last words, and the picker's labels (#uc=goal-routines). */
export const REPORT_WORDS: Record<Routine['report'], string> = { every: 'summary', fail: 'failures only', silent: 'silent' }

export function reportWords(report: Routine['report']): string {
  return REPORT_WORDS[report]
}

// ---- Run now (one button in the sheet, the list row and the goal rail) --------------------------

/** Where one Run now click stands; the routine's own runs say whether one is already live. */
export type RunNowPhase =
  | { k: 'idle' }
  | { k: 'starting' }
  | { k: 'started'; at: number }
  /** A job waits behind the manager's current turn: shown until its run appears (#2616). */
  | { k: 'queued'; at: number }
  | { k: 'busy'; reason?: string }
  | { k: 'failed'; reason: string }

export interface RunNowView {
  label: string
  disabled: boolean
  note?: { tone: 'muted' | 'bad'; text: string }
}

/** A job's 409, in the sheet's words: the engine's reasons are written for its agent and the CLI. */
export function jobRefusalText(reason: string): string {
  if (/already running/i.test(reason)) return 'Already running'
  if (/watch check/i.test(reason)) return 'A watch check is running · try again in a moment'
  if (/another job is running/i.test(reason)) return 'Another job is running · try again in a moment'
  if (/inactive/i.test(reason)) return 'The manager is inactive · turn it on to run this'
  return reason
}

/** A run is queued or running: another click would only queue behind it. */
export const hasLiveRun = (routine: Pick<Routine, 'runs'>): boolean => routine.runs.some((run) => run.state === 'running' || run.state === 'queued')

export function runNowView(phase: RunNowPhase, live: boolean): RunNowView {
  if (phase.k === 'starting') return { label: 'Running…', disabled: true }
  if (phase.k === 'started') return { label: 'Started', disabled: true }
  if (phase.k === 'queued' && !live) return { label: 'Queued', disabled: true, note: { tone: 'muted', text: 'Runs when the manager’s current turn ends' } }
  const busy = phase.k === 'busy' ? { note: { tone: 'muted' as const, text: phase.reason ?? 'Already running' } } : {}
  if (live) return { label: 'Running', disabled: true, ...busy }
  if (phase.k === 'failed') return { label: 'Retry', disabled: false, note: { tone: 'bad', text: phase.reason } }
  return { label: 'Run now', disabled: false, ...busy }
}

/** How long "Started" stays when the new run has not shown up yet. */
export const STARTED_MS = 6000
/** "Queued" waits out a whole manager turn (its 30-minute limit) before it gives up on the run showing. */
export const QUEUED_MS = 30 * 60_000
/** Server and browser clocks: a run stamped this much before the click still counts as its run. */
const MANUAL_SLACK_MS = 5000

/** A run appeared at or after the click: "Started" has done its job. */
export const startedRunShown = (routine: Pick<Routine, 'runs'>, at: number): boolean =>
  routine.runs.some((run) => Date.parse(run.at) >= at - MANUAL_SLACK_MS)
