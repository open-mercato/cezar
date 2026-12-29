import {
  cronOf,
  normalizeSchedule,
  parseCronExpression,
  scheduleFromCron,
  scheduleOccurrencesBetween,
  type AutomationSchedule,
} from '@open-mercato/cezar-api-client'

/**
 * The schedule Builder's model: Daily · Monthly · Every…, plus one-time runs. Repeats compile
 * to cron lines and are stored through `scheduleFromCron`,
 * so a schedule an older cezar can read keeps its legacy shape. `decompile` answers `null` for a
 * schedule the Builder cannot show; the editor then sends the user to the raw cron field.
 */

export type BuilderMode = 'daily' | 'monthly' | 'every' | 'once'

export interface BuilderState {
  mode: BuilderMode
  /** Selected days for Daily. 0 = Sunday … 6 = Saturday. */
  days: number[]
  /** `HH:MM`, daily/monthly/once (once uses the first). */
  times: string[]
  /** Monthly: days of the month, plus `lastDay` for cron's `L`. */
  doms: number[]
  lastDay: boolean
  months: number[]
  /** Every…: minutes between runs, one of `EVERY_CHOICES`. */
  every: number
  /** Every…: only between `from` (inclusive) and `to` (exclusive) o'clock. */
  window: boolean
  from: number
  to: number
  everyDays: number[]
  /** Once: `YYYY-MM-DD`. */
  date: string
}

export const EVERY_CHOICES = [5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720] as const
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 0] as const
export const WEEKDAYS = [1, 2, 3, 4, 5] as const
export const DEFAULT_BUILDER_SCHEDULE = { type: 'daily', hour: 9, minute: 0 } satisfies AutomationSchedule
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

export function everyLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`
  return minutes === 60 ? 'hour' : `${minutes / 60} hours`
}

/** The Builder opens with all seven days selected at 09:00. */
export function defaultBuilder(): BuilderState {
  const { hour, minute } = DEFAULT_BUILDER_SCHEDULE
  return { mode: 'daily', days: [...ALL_DAYS], times: [`${pad(hour)}:${pad(minute)}`], doms: [1], lastDay: false, months: [...ALL_MONTHS], every: 60, window: true, from: 9, to: 18, everyDays: [...WEEKDAYS], date: '' }
}

const pad = (n: number) => String(n).padStart(2, '0')

function runs(values: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const value of values) {
    const last = out[out.length - 1]
    if (last && value === last[1] + 1) last[1] = value
    else out.push([value, value])
  }
  return out
}

/** A cron field for a set: `*` when it is every value, ranges for runs of three or more. */
export function cronList(values: readonly number[], full?: number): string {
  const sorted = [...new Set(values)].sort((a, b) => a - b)
  if (full !== undefined && sorted.length === full) return '*'
  return runs(sorted).map(([a, b]) => (a === b ? `${a}` : b - a === 1 ? `${a},${b}` : `${a}-${b}`)).join(',')
}

function linesFromTimes(times: readonly string[], dom: string, month: string, weekday: string): string[] {
  const byMinute = new Map<number, number[]>()
  for (const time of times) {
    const [h, m] = time.split(':').map(Number)
    if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) continue
    byMinute.set(m, [...(byMinute.get(m) ?? []), h])
  }
  return [...byMinute.entries()].sort((a, b) => a[0] - b[0]).map(([m, hours]) => `${m} ${cronList(hours)} ${dom} ${month} ${weekday}`)
}

/** The cron lines a state stands for (none for `once`). */
export function cronLinesOf(state: BuilderState): string[] {
  switch (state.mode) {
    case 'daily': return linesFromTimes(state.times, '*', '*', cronList(state.days, 7))
    case 'monthly': {
      const doms = [cronList(state.doms), ...(state.lastDay ? ['L'] : [])].filter(Boolean).join(',') || '1'
      return linesFromTimes(state.times, doms, cronList(state.months.length ? state.months : [1], 12), '*')
    }
    case 'every': {
      const dow = cronList(state.everyDays.length ? state.everyDays : [...ALL_DAYS], 7)
      const windowed = state.window && state.to > state.from
      if (state.every < 60) return [`*/${state.every} ${windowed ? `${state.from}-${state.to - 1}` : '*'} * * ${dow}`]
      const k = state.every / 60
      const hours = windowed ? (k === 1 ? `${state.from}-${state.to - 1}` : `${state.from}-${state.to - 1}/${k}`) : (k === 1 ? '*' : `*/${k}`)
      return [`0 ${hours} * * ${dow}`]
    }
    case 'once': return []
  }
}

/** The schedules to store for a state: legacy shapes where they fit, `cron` otherwise. */
export function compileBuilder(state: BuilderState): AutomationSchedule[] {
  if (state.mode === 'once') {
    const [h = 9, m = 0] = (state.times[0] ?? '09:00').split(':').map(Number)
    return [{ type: 'once', date: state.date, hour: h, minute: m }]
  }
  const store = (lines: string[]) => lines.flatMap((line) => {
    const result = scheduleFromCron(line)
    return 'schedule' in result ? [result.schedule] : []
  })
  // One line per time when every one of them fits a legacy shape: an older cezar can still read it.
  if (state.mode !== 'every' && state.times.length > 1) {
    const each = store(state.times.flatMap((time) => cronLinesOf({ ...state, times: [time] })))
    if (each.length === state.times.length && each.every((schedule) => schedule.type !== 'cron')) return each
  }
  return store(cronLinesOf(state))
}

/** The cron text the machinery field shows: one expression per line. */
export function cronTextOf(schedules: readonly AutomationSchedule[]): string {
  return schedules.filter((schedule) => schedule.type !== 'once').map(cronOf).join('\n')
}

/** Parse the machinery field; the error names the line. */
export function schedulesFromCronText(text: string): { schedules: AutomationSchedule[] } | { error: string } {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  if (!lines.length) return { error: 'Add at least one cron line.' }
  if (lines.length > 16) return { error: 'At most 16 schedules.' }
  const schedules: AutomationSchedule[] = []
  for (const [index, line] of lines.entries()) {
    const result = scheduleFromCron(line)
    if ('error' in result) return { error: lines.length === 1 ? result.error : `line ${index + 1}: ${result.error}` }
    schedules.push(result.schedule)
  }
  return { schedules }
}

const SIGNATURE_FROM = Date.UTC(2027, 0, 3)
function signature(schedules: readonly AutomationSchedule[]): string {
  return scheduleOccurrencesBetween({ schedules: [...schedules] }, SIGNATURE_FROM, SIGNATURE_FROM + 9 * 366 * 86_400_000, 'UTC', 60).join(',')
}
function stepOf(values: readonly number[]): number | null {
  if (values.length < 2) return null
  const step = values[1]! - values[0]!
  for (let i = 2; i < values.length; i += 1) if (values[i]! - values[i - 1]! !== step) return null
  return step
}

/** The Builder state that stores exactly these schedules, or `null` when the Builder cannot show them. */
export function decompile(schedules: readonly AutomationSchedule[]): BuilderState | null {
  if (!schedules.length) return null
  const base = defaultBuilder()
  if (schedules[0]!.type === 'once') {
    if (schedules.length > 1) return null
    const s = normalizeSchedule(schedules[0]!)
    return { ...base, mode: 'once', date: s.date ?? '', times: [`${pad(s.hour)}:${pad(s.minute)}`] }
  }
  const parsed = schedules.map((schedule) => parseCronExpression(cronOf(schedule)))
  if (parsed.some((p) => !p.ok)) return null
  const crons = parsed.map((p) => (p.ok ? p.cron : null)!)
  const target = signature(schedules)
  const fits = (state: BuilderState): BuilderState | null => (signature(compileBuilder(state)) === target ? state : null)
  const first = crons[0]!
  if (crons.length === 1 && first.daysStar && first.months.length === 12) {
    const { minutes, hours, weekdays } = first
    const minuteStep = stepOf(minutes)
    const hourField = first.expr.split(/\s+/)[1]
    const hourStep = Number(hourField?.match(/\/(\d+)$/)?.[1]) || (hours.length >= 4 ? stepOf(hours) : null)
    let every: number | null = null
    if (minutes[0] === 0 && minuteStep !== null && minuteStep * minutes.length === 60) every = minuteStep
    else if (minutes.length === 1 && minutes[0] === 0 && hourStep !== null) every = hourStep * 60
    if (every !== null && (EVERY_CHOICES as readonly number[]).includes(every)) {
      const endHour = hourField?.match(/^\d+-(\d+)(?:\/\d+)?$/)?.[1]
      const all = hours.length === 24 || (endHour === undefined && every >= 60 && hours[0] === 0 && hours[hours.length - 1]! + every / 60 > 23)
      const to = endHour === undefined ? hours[hours.length - 1]! + 1 : Number(endHour) + 1
      const state = fits({ ...base, mode: 'every', every, everyDays: [...weekdays], window: !all, from: all ? base.from : hours[0]!, to: all ? base.to : to })
      if (state) return state
    }
  }
  const times = crons.flatMap((cron) => cron.hours.flatMap((h) => cron.minutes.map((m) => `${pad(h)}:${pad(m)}`)))
  if (times.length > 8) return null
  const unique = [...new Set(times)].sort()
  if (crons.every((cron) => cron.daysStar && cron.months.length === 12)) return fits({ ...base, times: unique, days: [...first.weekdays] })
  if (crons.every((cron) => !cron.daysStar && cron.weekdaysStar)) {
    return fits({ ...base, mode: 'monthly', times: unique, doms: [...first.days], lastDay: first.lastDay, months: [...first.months] })
  }
  return null
}

/** Switching the Repeat chip keeps what carries over (the times), and fills sensible defaults. */
export function withMode(state: BuilderState, mode: BuilderMode, today: string): BuilderState {
  const next = { ...state, mode }
  if (mode === 'once' && !next.date) next.date = today
  if (!next.times.length) next.times = ['09:00']
  if (mode === 'once') next.times = next.times.slice(0, 1)
  return next
}

/** A manager job's stored interval as the Builder's nearest schedule (interval jobs predate cron). */
export function scheduleForInterval(everyMinutes: number): AutomationSchedule[] {
  if (everyMinutes < 60) {
    const step = [5, 10, 15, 20, 30].reduce((best, n) => (Math.abs(n - everyMinutes) < Math.abs(best - everyMinutes) ? n : best))
    return [{ type: 'cron', expr: `*/${step} * * * *` }]
  }
  if (everyMinutes >= 10_080) return [{ type: 'weekly', day: 1, hour: 9, minute: 0 }]
  if (everyMinutes >= 1440) return [{ type: 'daily', hour: 9, minute: 0 }]
  const hours = [1, 2, 3, 4, 6, 8, 12].reduce((best, n) => (Math.abs(n * 60 - everyMinutes) < Math.abs(best * 60 - everyMinutes) ? n : best))
  return [{ type: 'hours', every: hours as 1 }]
}

/**
 * The interval an older cezar falls back to for a scheduled job: the gap between its next two
 * runs, clamped to the contract's range. `schedules` wins on this version.
 */
export function fallbackEveryMinutes(schedules: AutomationSchedule[], now = Date.now()): number {
  const [a, b] = scheduleOccurrencesBetween({ schedules }, now, now + 400 * 86_400_000, 'UTC', 2)
  if (a === undefined || b === undefined) return 10_080
  return Math.min(10_080, Math.max(5, Math.round((b - a) / 60_000)))
}
