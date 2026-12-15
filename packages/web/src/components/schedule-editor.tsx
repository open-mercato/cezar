import { useEffect, useMemo, useRef, useState } from 'react'

import {
  cronFieldsOf,
  isValidTimeZone,
  nextScheduleOccurrence,
  scheduleOccurrencesBetween,
  scheduleSentence,
  scheduleTimingIssue,
  zonedParts,
  type AutomationSchedule,
} from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronDownIcon } from 'lucide-react'

import { Chip } from '@/components/chip'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  ALL_DAYS,
  EVERY_CHOICES,
  WEEKDAYS,
  compileBuilder,
  cronTextOf,
  decompile,
  defaultBuilder,
  everyLabel,
  schedulesFromCronText,
  withMode,
  type BuilderMode,
  type BuilderState,
} from '@/lib/schedule-builder'
import { cn } from '@/lib/utils'

/** What the editor edits: the schedule list and its optional pinned zone (spec 2026-12-15-cron-schedules). */
export interface ScheduleValue {
  schedules: AutomationSchedule[]
  /** Absent = runs on the machine's clock. */
  timeZone?: string
}

const DAY_SHORT = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MODES: ReadonlyArray<[BuilderMode, string]> = [['daily', 'Daily'], ['monthly', 'Monthly'], ['every', 'Every…']]
const SELECTED_CHIP = 'data-[active=true]:border-primary data-[active=true]:bg-primary/10'
const SELECT = 'h-7 rounded-md border border-border bg-card px-2 text-ui text-foreground'
const pad = (n: number) => String(n).padStart(2, '0')
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

const toggle = (values: readonly number[], value: number, allowEmpty = false): number[] =>
  values.includes(value) ? (allowEmpty || values.length > 1 ? values.filter((v) => v !== value) : [...values]) : [...values, value]

function zoneList(machine: string, current?: string): string[] {
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC', 'Europe/London', 'Europe/Warsaw', 'America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'Asia/Kolkata', 'Australia/Sydney']
  return [...new Set([...(current ? [current] : []), machine, 'UTC', ...all])]
}

function defaultOnceDateIn(timeZone: string, now: number): string {
  const p = zonedParts(now + 86_400_000, timeZone)
  return p ? `${p.year}-${pad(p.month)}-${pad(p.day)}` : new Date(now + 86_400_000).toISOString().slice(0, 10)
}

function formatRun(ms: number, timeZone: string, withYear: boolean): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString()
  }
}

function relative(ms: number, now: number): string {
  const minutes = Math.round((ms - now) / 60_000)
  if (minutes < 60) return `in ${Math.max(0, minutes)} min`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `in ${hours} h`
  const days = Math.round(minutes / 1_440)
  if (days < 45) return `in ${days} d`
  const months = Math.round(days / 30.4)
  return months < 18 ? `in ${months} mo` : `in ${Math.round(days / 365.25)} y`
}

/** A note when a clock change moves or merges a run: the wall time it was due at does not exist, or happens twice. */
function clockNote(ms: number, timeZone: string, wallTimes: ReadonlySet<string>): string {
  const p = zonedParts(ms, timeZone)
  if (!p || !wallTimes.size) return ''
  const at = `${pad(p.hour)}:${pad(p.minute)}`
  if (!wallTimes.has(at)) return `clock change: runs at ${at}`
  for (const delta of [-3_600_000, 3_600_000]) {
    const q = zonedParts(ms + delta, timeZone)
    if (q && q.hour === p.hour && q.minute === p.minute) return `clocks go back: ${at} happens twice — runs once`
  }
  return ''
}

/**
 * The one schedule editor (spec 2026-12-15-cron-schedules, prototype variant A): the sentence and
 * the next runs on top, the Builder below, and the raw cron and time zone one click away, editing
 * the same schedule both ways. A schedule the Builder cannot show stays editable as cron.
 */
export function ScheduleEditor({
  value,
  onChange,
  machineTimeZone,
  allowOnce = true,
  onUseInterval,
  now: pinnedNow,
}: {
  value: ScheduleValue
  onChange: (value: ScheduleValue) => void
  /** The server's zone: what a schedule without its own runs in. */
  machineTimeZone: string
  /** Automations may run once; a manager job always repeats. */
  allowOnce?: boolean
  /** Manager jobs may fall back to a cadence measured from their last run. */
  onUseInterval?: () => void
  /** Pins the clock (tests, design scenarios). */
  now?: number
}) {
  const [tick, setTick] = useState(() => Date.now())
  useEffect(() => {
    if (pinnedNow !== undefined) return
    const timer = setInterval(() => setTick(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [pinnedNow])
  const now = pinnedNow ?? tick
  const zone = value.timeZone && isValidTimeZone(value.timeZone) ? value.timeZone : machineTimeZone
  const pinned = isValidTimeZone(value.timeZone)
  const elsewhere = pinned && zone !== machineTimeZone

  // The Builder keeps its own state (an emptied time chip, an open month row); a value that
  // arrives from outside — the cron field, a reload — is decompiled again.
  const emitted = useRef<string>('')
  const key = JSON.stringify(value.schedules)
  const [builder, setBuilder] = useState<BuilderState | null>(() => decompile(value.schedules))
  const [cronText, setCronText] = useState(() => cronTextOf(value.schedules))
  const [cronError, setCronError] = useState('')
  const [open, setOpen] = useState(() => decompile(value.schedules) === null)
  useEffect(() => {
    if (key === emitted.current) return
    const next = decompile(value.schedules)
    setBuilder(next)
    if (!next) setOpen(true)
    setCronText(cronTextOf(value.schedules))
    setCronError('')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the value's identity.
  }, [key])

  const emit = (schedules: AutomationSchedule[], timeZone: string | undefined = value.timeZone) => {
    emitted.current = JSON.stringify(schedules)
    onChange({ schedules, ...(timeZone ? { timeZone } : {}) }) // '' = back on the machine's clock
  }
  const editBuilder = (next: BuilderState) => {
    setBuilder(next)
    const schedules = compileBuilder(next)
    setCronText(cronTextOf(schedules))
    setCronError('')
    if (schedules.length) emit(schedules)
  }
  const editCron = (text: string) => {
    setCronText(text)
    const parsed = schedulesFromCronText(text)
    if ('error' in parsed) return setCronError(parsed.error)
    setCronError('')
    setBuilder(decompile(parsed.schedules))
    emit(parsed.schedules)
  }

  const once = value.schedules[0]?.type === 'once'
  const issue = useMemo(() => (once ? null : scheduleTimingIssue({ schedules: value.schedules }, zone)), [key, once, zone]) // eslint-disable-line react-hooks/exhaustive-deps
  const runs = useMemo(() => {
    if (!value.schedules.length || issue) return []
    if (once) {
      const at = nextScheduleOccurrence({ schedules: value.schedules }, now, zone)
      return at === null ? [] : [at]
    }
    return scheduleOccurrencesBetween({ schedules: value.schedules }, now + 1, now + 9 * 366 * 86_400_000, zone, 5)
  }, [key, issue, once, now, zone]) // eslint-disable-line react-hooks/exhaustive-deps
  const wallTimes = useMemo(() => new Set(value.schedules.flatMap((schedule) => {
    const cron = cronFieldsOf(schedule)
    return cron ? cron.hours.flatMap((h) => cron.minutes.map((m) => `${pad(h)}:${pad(m)}`)) : []
  })), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const year = zonedParts(now, zone)?.year
  const defaultOnceDate = defaultOnceDateIn(zone, now)

  return (
    <div data-slot="schedule-editor" className="@container flex min-w-0 flex-col gap-4">
      <div data-slot="schedule-summary" className="rounded-lg border border-border bg-muted/40 px-4 py-3">
        {issue ? (
          <p role="alert" className="m-0 text-ui font-medium text-danger">{issue}</p>
        ) : (
          <p data-slot="schedule-sentence" className="m-0 text-lead font-semibold">{capitalize(scheduleSentence({ schedules: value.schedules })) || 'No schedule yet'}</p>
        )}
        <p className="m-0 mt-0.5 text-meta text-soft-foreground">{pinned ? `${zone} time · pinned` : `${zone} · this machine`}</p>
        {issue ? null : runs.length === 0 ? (
          <p className="m-0 mt-2 text-meta text-muted-foreground">{once ? 'This time has passed — pick a later one.' : 'No run in the next nine years.'}</p>
        ) : (
          <ul aria-label="Next runs" className="m-0 mt-2 flex list-none flex-col gap-0.5 p-0">
            {runs.map((ms, index) => {
              const note = clockNote(ms, zone, wallTimes)
              return (
                <li key={ms} data-slot="schedule-run" className={cn('flex flex-wrap items-baseline gap-x-2.5 text-ui', index >= 3 && '@max-[34rem]:hidden')}>
                  <span className="font-medium tabular-nums">{formatRun(ms, zone, zonedParts(ms, zone)?.year !== year)}</span>
                  <span className="text-meta text-soft-foreground">{relative(ms, now)}</span>
                  {elsewhere ? <span className="text-meta text-soft-foreground">{formatRun(ms, machineTimeZone, false).replace(/^\w+ /, '')} here</span> : null}
                  {note ? <span className="text-meta text-warning">{note}</span> : null}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {builder ? (
        <BuilderControls state={builder} onChange={editBuilder} defaultOnceDate={defaultOnceDate} />
      ) : (
        <p data-slot="schedule-custom" className="m-0 rounded-md border border-dashed border-border px-3 py-2.5 text-ui text-muted-foreground">
          Edit this schedule in <b className="font-medium text-foreground">Cron &amp; time zone</b> or{' '}
          <button type="button" className="text-foreground underline underline-offset-2" onClick={() => editBuilder(defaultBuilder())}>start over with the Builder</button>.
        </p>
      )}

      <div data-slot="schedule-machinery" className="border-t border-border pt-2">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex flex-wrap items-center gap-x-1.5 py-1 text-left text-meta text-soft-foreground hover:text-foreground">
          <span className="whitespace-nowrap"><span aria-hidden="true">{open ? '▾' : '▸'}</span> Cron &amp; time zone</span>
          <code className="min-w-0 break-words font-mono text-meta text-muted-foreground">{once ? 'one time' : value.schedules.length === 1 ? cronTextOf(value.schedules) : `${value.schedules.length} lines`} · {value.timeZone ?? 'this machine'}</code>
        </button>
        {open ? (
          <div className="mt-2 flex flex-col gap-3">
            {once ? (
              <p className="m-0 text-meta text-muted-foreground">A one-time run has no cron: cron has no year.</p>
            ) : (
              <label className="flex flex-col gap-1">
                <span className="text-meta text-soft-foreground">Cron — one schedule per line ({value.schedules.length === 1 ? 'one schedule' : `${value.schedules.length} schedules`})</span>
                <textarea
                  aria-label="Cron expressions"
                  spellCheck={false}
                  rows={Math.min(6, Math.max(2, cronText.split('\n').length))}
                  value={cronText}
                  onChange={(event) => editCron(event.target.value)}
                  className="w-full resize-y rounded-md border border-border bg-card px-2.5 py-2 font-mono text-ui"
                />
                {cronError
                  ? <span role="alert" className="font-mono text-meta text-danger">{cronError}</span>
                  : <span className="text-meta text-muted-foreground">minute hour day month weekday · L = last day of the month. Edits here update the builder above, and back.</span>}
              </label>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-meta text-soft-foreground">Time zone</span>
              <span className="flex flex-wrap items-center gap-2">
                <ZonePicker machineTimeZone={machineTimeZone} value={value.timeZone} onChange={(zone) => emit(value.schedules, zone)} />
                <span className="text-meta text-muted-foreground">{value.timeZone ? 'Pinned: runs on this zone’s clock wherever cezar runs.' : 'Follows the computer: a laptop that travels keeps its local time.'}</span>
              </span>
            </div>
            {allowOnce && !once ? <div className="self-start"><Quiet onClick={() => {
              editBuilder(withMode(builder ?? defaultBuilder(), 'once', defaultOnceDate))
              setOpen(false)
            }}>Run once instead</Quiet></div> : null}
            {onUseInterval ? <div className="self-start"><Quiet onClick={onUseInterval}>Use an interval instead</Quiet></div> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function Row({ label, children, start = false }: { label: string; children: React.ReactNode; start?: boolean }) {
  return (
    <div className={cn('flex flex-wrap gap-2 @max-[34rem]:flex-col @max-[34rem]:items-start', start ? 'items-start' : 'items-center')}>
      <span className="min-w-14 pt-1 text-ui text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  )
}

function Quiet({ onClick, children, className }: { onClick: () => void; children: React.ReactNode; className?: string }) {
  return <button type="button" onClick={onClick} className={cn('px-1 text-meta text-soft-foreground underline-offset-2 hover:text-foreground hover:underline', className)}>{children}</button>
}

/** A short list of numbers as the cockpit's Select (the native `<select>` is retired). */
function NumberSelect({ label, value, options, onChange }: { label: string; value: number; options: ReadonlyArray<{ value: number; label: string }>; onChange: (value: number) => void }) {
  return (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next))}>
      <SelectTrigger size="sm" aria-label={label} className="h-7 w-auto text-ui">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => <SelectItem key={option.value} value={String(option.value)}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

function HourSelect({ label, value, from, to, onChange }: { label: string; value: number; from: number; to: number; onChange: (hour: number) => void }) {
  const hours: Array<{ value: number; label: string }> = []
  for (let h = from; h <= to; h += 1) hours.push({ value: h, label: `${pad(h % 24)}:00` })
  return <NumberSelect label={label} value={value} options={hours} onChange={onChange} />
}

/** ~400 IANA zones: a searchable Command popover rather than a long Select. `''` = the machine's clock. */
function ZonePicker({ machineTimeZone, value, onChange }: { machineTimeZone: string; value: string | undefined; onChange: (zone: string) => void }) {
  const [open, setOpen] = useState(false)
  const zones = useMemo(() => zoneList(machineTimeZone, value), [machineTimeZone, value])
  const pick = (zone: string) => {
    onChange(zone)
    setOpen(false)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Time zone" data-slot="schedule-zone-trigger" className={cn(SELECT, 'inline-flex items-center gap-1.5')}>
          <span className="max-w-56 truncate">{value ?? `This machine (${machineTimeZone})`}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 text-soft-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-[300px] max-w-[calc(100vw-2rem)] p-0">
        <Command label="Choose a time zone">
          <CommandInput placeholder="search zones…" />
          <CommandList data-slot="schedule-zone-menu" className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-3rem))]">
            <CommandEmpty>No zone matches.</CommandEmpty>
            <CommandGroup>
              <CommandItem value={`This machine ${machineTimeZone}`} onSelect={() => pick('')}>
                <span className="min-w-0 flex-1 truncate">This machine ({machineTimeZone})</span>
                {value ? null : <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />}
              </CommandItem>
              {zones.map((zone) => (
                <CommandItem key={zone} value={zone} onSelect={() => pick(zone)}>
                  <span className="min-w-0 flex-1 truncate">{zone === machineTimeZone ? `${zone} (pinned)` : zone}</span>
                  {value === zone ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-primary" /> : null}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function DayChips({ days, label, onToggle }: { days: readonly number[]; label: string; onToggle: (day: number) => void }) {
  return (
    <span role="group" aria-label={label} className="grid w-full max-w-[17.25rem] grid-cols-7 gap-1">
      {ALL_DAYS.map((day) => (
        <Chip key={day} active={days.includes(day)} aria-pressed={days.includes(day)} aria-label={DAY_LONG[day]} className={cn('min-w-0 justify-center rounded-md px-0', SELECTED_CHIP)} onClick={() => onToggle(day)}>
          {DAY_SHORT[day]}
        </Chip>
      ))}
    </span>
  )
}

function BuilderControls({ state, defaultOnceDate, onChange }: { state: BuilderState; defaultOnceDate: string; onChange: (next: BuilderState) => void }) {
  const set = (patch: Partial<BuilderState>) => onChange({ ...state, ...patch })
  const [monthsOpen, setMonthsOpen] = useState(state.months.length < 12)
  return (
    <div data-slot="schedule-builder" className="flex flex-col gap-3.5">
      <div role="group" aria-label="Repeat" className="flex flex-wrap gap-1.5">
        {MODES.map(([mode, label]) => (
          <Chip key={mode} active={state.mode === mode} aria-pressed={state.mode === mode} className={SELECTED_CHIP} onClick={() => { if (state.mode !== mode) onChange(withMode(state, mode, defaultOnceDate)) }}>{label}</Chip>
        ))}
      </div>

      {state.mode === 'daily' ? (
        <Row label="On">
          <DayChips days={state.days} label="Days of the week" onToggle={(day) => set({ days: toggle(state.days, day) })} />
          <Quiet onClick={() => set({ days: [...WEEKDAYS] })}>weekdays</Quiet>
          <Quiet onClick={() => set({ days: [0, 6] })}>weekend</Quiet>
        </Row>
      ) : null}

      {state.mode === 'monthly' ? (
        <>
          <Row label="On day" start>
            <span role="group" aria-label="Days of the month" className="grid w-full max-w-[17.25rem] grid-cols-7 gap-1">
              {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                <Chip key={day} active={state.doms.includes(day)} aria-pressed={state.doms.includes(day)} className={cn('min-w-0 justify-center rounded-md px-0 tabular-nums', SELECTED_CHIP)}
                  onClick={() => set({ doms: toggle(state.doms, day, state.lastDay) })}>
                  {day}
                </Chip>
              ))}
              <Chip active={state.lastDay} aria-pressed={state.lastDay} className={cn('col-span-2 justify-center rounded-md px-0', SELECTED_CHIP)}
                onClick={() => { if (!state.lastDay || state.doms.length) set({ lastDay: !state.lastDay }) }}>
                Last day
              </Chip>
            </span>
          </Row>
          <Row label="In">
            {monthsOpen || state.months.length < 12 ? (
              <>
                {MONTHS.map((name, index) => (
                  <Chip key={name} active={state.months.includes(index + 1)} aria-pressed={state.months.includes(index + 1)} className={cn('min-w-11 justify-center rounded-md px-2', SELECTED_CHIP)}
                    onClick={() => set({ months: toggle(state.months, index + 1) })}>{name}</Chip>
                ))}
                <Quiet onClick={() => set({ months: [1, 4, 7, 10] })}>quarterly</Quiet>
                <Quiet onClick={() => { set({ months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }); setMonthsOpen(false) }}>every month</Quiet>
              </>
            ) : (
              <>
                <span className="text-ui">every month</span>
                <Quiet onClick={() => setMonthsOpen(true)}>only some months…</Quiet>
              </>
            )}
          </Row>
        </>
      ) : null}

      {state.mode === 'every' ? (
        <>
          <Row label="Every">
            <NumberSelect label="Interval" value={state.every} options={EVERY_CHOICES.map((minutes) => ({ value: minutes, label: everyLabel(minutes) }))} onChange={(every) => set({ every })} />
          </Row>
          <Row label="Between">
            <label className="flex items-center gap-1.5 text-ui text-muted-foreground">
              <input type="checkbox" aria-label="Only between hours" checked={state.window} onChange={(event) => set({ window: event.target.checked })} /> only
            </label>
            {state.window ? (
              <>
                <HourSelect label="From" value={state.from} from={0} to={23} onChange={(from) => set({ from, to: Math.max(state.to, from + 1) })} />
                <span className="text-ui text-muted-foreground">and</span>
                <HourSelect label="To" value={state.to} from={1} to={24} onChange={(to) => set({ to, from: Math.min(state.from, to - 1) })} />
              </>
            ) : <span className="text-ui text-muted-foreground">around the clock</span>}
          </Row>
          <Row label="On">
            <DayChips days={state.everyDays} label="Days it runs" onToggle={(day) => set({ everyDays: toggle(state.everyDays, day) })} />
          </Row>
        </>
      ) : null}

      {state.mode === 'once' ? (
        <Row label="On">
          <input type="date" aria-label="Date" className={cn(SELECT, 'font-mono')} value={state.date} onChange={(event) => { if (event.target.value) set({ date: event.target.value }) }} />
        </Row>
      ) : null}

      {state.mode !== 'every' ? (
        <Row label="At">
          {state.times.map((time, index) => (
            <span key={index} className="inline-flex items-center rounded-md border border-border bg-card pl-2">
              <input type="time" aria-label={`Time ${index + 1}`} className="w-24 bg-transparent py-1 font-mono text-ui outline-none" value={time}
                onChange={(event) => { if (event.target.value) set({ times: state.times.map((t, i) => (i === index ? event.target.value : t)) }) }} />
              {state.times.length > 1 ? (
                <button type="button" aria-label={`Remove ${time}`} className="px-1.5 text-soft-foreground hover:text-danger" onClick={() => set({ times: state.times.filter((_, i) => i !== index) })}>×</button>
              ) : <span className="w-2" />}
            </span>
          ))}
          {state.mode !== 'once' && state.times.length < 8 ? (
            <Quiet className="text-primary" onClick={() => {
              const [h = 9, m = 0] = (state.times[state.times.length - 1] ?? '09:00').split(':').map(Number)
              set({ times: [...state.times, `${pad((h + 4) % 24)}:${pad(m)}`] })
            }}>+ time</Quiet>
          ) : null}
        </Row>
      ) : null}
    </div>
  )
}
