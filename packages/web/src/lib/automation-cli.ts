import { cronOf, hm, normalizeSchedule, type AutomationDefinition, type AutomationDispatch, type AutomationEvent, type AutomationFilters, type AutomationSchedule, type PrepareInput } from '@open-mercato/cezar-api-client'

/**
 * The editor's "Copy as CLI" card (spec 2026-09-14-automations-redesign Q1): the flag form of
 * `cez automation add` when the definition is expressible in flags, the JSON form of
 * `cez automation create` otherwise. Tracker exports start paused and read-only when access needs review; write grants
 * must be confirmed in the cockpit editor. Other definitions retain their settings.
 *
 * Flag-expressible: any schedule; a poll whose filters are at most `anyLabels` (`--label`) and
 * `authors` (`--author`) at their default lookback and cap. Everything else — assignees, all-of
 * labels, exclusions, a custom lookback — falls back to JSON, which carries it all.
 */
export interface CliDefinition {
  name: string
  kind: 'github' | 'schedule' | 'tracker'
  trackerTrigger?: AutomationDefinition['trackerTrigger']
  schedule?: AutomationSchedule
  schedules?: AutomationSchedule[]
  /** A pinned IANA zone (`--tz`). */
  timeZone?: string
  events?: AutomationEvent[]
  intervalSeconds?: number
  filters?: Partial<AutomationFilters>
  /** A prepare script (spec 2026-12-15-automation-prepare-scripts); always printed as JSON. */
  prepare?: PrepareInput
  task: {
    prompt: string
    workflow?: string
    runner?: string
    model?: string
    autonomous?: boolean
    dispatch?: AutomationDispatch
    tags?: Array<{ id?: string; name: string }>
  }
  enable?: boolean
}

export function trackerCliNeedsReview(definition: Pick<CliDefinition, 'kind' | 'trackerTrigger'>): boolean {
  return definition.kind === 'tracker' && !!definition.trackerTrigger
    && (!definition.trackerTrigger.access || definition.trackerTrigger.access.writes.length > 0)
}

export const TRACKER_CLI_REVIEW_NOTE = 'Creates a paused, read-only automation. Review its prompt and grant any required writes in the cockpit editor before enabling.'

const shellQuote = (value: string): string => `"${value.replace(/(["\\$`!])/g, '\\$1')}"`

/** `5m` / `1h` / `6h` / `24h` for the `--every` flag; falls back to seconds when uneven. */
export function everyFlag(seconds: number): string {
  if (seconds % 3_600 === 0) return `${seconds / 3_600}h`
  if (seconds % 60 === 0) return `${seconds / 60}m`
  return `${seconds}s`
}

export function flagExpressible(definition: CliDefinition): boolean {
  // Several recurring schedules are one repeated `--cron`; a one-time run is `--at` and stands alone.
  if (definition.schedules && definition.schedules.length > 1 && definition.schedules.some((s) => s.type === 'once')) return false
  if (definition.kind === 'tracker' || definition.prepare) return false
  if (definition.kind === 'schedule') return !!definition.schedule && (definition.schedule.type !== 'once' || !!definition.schedule.date)
  if (!definition.events?.length) return false
  const filters = definition.filters ?? {}
  const extra = (['assignees', 'allLabels', 'excludeLabels', 'changedLabels'] as const).some((key) => (filters[key]?.length ?? 0) > 0)
  if (extra) return false
  if (filters.drafts !== undefined && filters.drafts !== 'include') return false
  if (filters.lookbackDays !== undefined && filters.lookbackDays !== 7) return false
  if (filters.maxRecords !== undefined && filters.maxRecords !== 25) return false
  return true
}

/** The flag form. Callers check `flagExpressible` first; an inexpressible poll gets JSON. */
export function cliFlagsOf(definition: CliDefinition): string {
  const parts = ['cez automation add', `--name ${shellQuote(definition.name || 'untitled')}`]
  if (definition.kind === 'schedule' && definition.schedule?.type === 'once') {
    const s = normalizeSchedule(definition.schedule)
    parts.push(`--at ${shellQuote(`${s.date} ${hm(s.hour, s.minute)}`)}`)
  } else if (definition.kind === 'schedule' && definition.schedule) {
    const schedules = definition.schedules?.length ? definition.schedules : [definition.schedule]
    for (const schedule of schedules) parts.push(`--cron ${shellQuote(cronOf(schedule))}`)
  } else {
    parts.push(`--on ${(definition.events ?? []).join(',')}`)
    parts.push(`--every ${everyFlag(definition.intervalSeconds ?? 300)}`)
    for (const label of definition.filters?.anyLabels ?? []) parts.push(`--label ${shellQuote(label)}`)
    for (const author of definition.filters?.authors ?? []) parts.push(`--author ${shellQuote(author)}`)
  }
  if (definition.kind === 'schedule' && definition.timeZone) parts.push(`--tz ${shellQuote(definition.timeZone)}`)
  const { task } = definition
  if (task.workflow) parts.push(`--workflow ${shellQuote(task.workflow)}`)
  if (task.runner) parts.push(`--runner ${shellQuote(task.runner)}`)
  if (task.model) parts.push(`--model ${shellQuote(task.model)}`)
  if (task.autonomous === false) parts.push('--no-autonomous')
  else if (task.autonomous) parts.push('--autonomous')
  if (task.dispatch) {
    parts.push('--dispatch')
    if (task.dispatch.maxSubtasks !== undefined) parts.push(`--max-subtasks ${task.dispatch.maxSubtasks}`)
    if (task.dispatch.reviewChild) parts.push('--review-child')
  }
  // Names only: a pasted command resolves them in whichever project and machine runs it.
  for (const tag of task.tags ?? []) parts.push(`--tag ${shellQuote(tag.name)}`)
  if (definition.enable) parts.push('--enable')
  parts.push(`--prompt ${shellQuote(task.prompt || '…')}`)
  return parts.join(' ')
}

/** The JSON form: the create body, single-quoted for a POSIX shell. */
export function cliJsonOf(definition: CliDefinition): string {
  const body: Record<string, unknown> = {
    name: definition.name || 'untitled',
    kind: definition.kind,
    ...(definition.kind === 'schedule'
      ? { schedule: definition.schedule, ...(definition.schedules ? { schedules: definition.schedules } : {}), ...(definition.timeZone ? { timeZone: definition.timeZone } : {}) }
      : definition.kind === 'tracker'
        ? { trackerTrigger: definition.trackerTrigger ? { ...definition.trackerTrigger, access: { version: 1, writes: [] } } : undefined, intervalSeconds: definition.intervalSeconds ?? 1800, filters: { lookbackDays: 7, maxRecords: 25, ...definition.filters } }
        : { events: definition.events, intervalSeconds: definition.intervalSeconds ?? 300, filters: { lookbackDays: 7, maxRecords: 25, ...definition.filters } }),
    ...(definition.prepare ? { prepare: definition.prepare } : {}),
    task: definition.task,
    ...(definition.enable && !trackerCliNeedsReview(definition) ? { enable: true } : {}),
  }
  return `cez automation create --json '${JSON.stringify(body).replace(/'/g, `'\\''`)}'`
}

/** What the card prints. */
export function cliOf(definition: CliDefinition): string {
  return flagExpressible(definition) ? cliFlagsOf(definition) : cliJsonOf(definition)
}
