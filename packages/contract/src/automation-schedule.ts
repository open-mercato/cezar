import { z } from 'zod';
import { cronMatchesDay, describeCron, parseCronExpression, type CronFields } from './cron.ts';
import { forwardClockChanges, isoWeekday, isValidTimeZone, zonedParts, zonedWallTimeToUtc } from './zoned-time.ts';

/**
 * A scheduled automation's trigger (spec 2026-09-14-automations-redesign § Data Model) and the
 * pure occurrence math over it, shared by the server's schedule runner and the cockpit's
 * calendars, "next runs" rail and editor preview — one implementation, so what the editor
 * previews is what the timer fires.
 *
 * Five bounded shapes rather than cron: every day at HH:MM, weekdays at HH:MM, one weekday at
 * HH:MM, every N hours from midnight — and `once`, one calendar day at HH:MM (#771's postponed
 * task: "run this tonight at 23:00"). A cron string is DERIVED for display and for the CLI
 * (`cronOf` / `parseCron`), never stored and never evaluated — the shapes are what the math runs.
 * `once` has no cron inverse (cron has no year); the CLI spells it `--at`.
 *
 * Spec 2026-12-15-cron-schedules adds a sixth shape, `cron`: one standard five-field expression
 * (`./cron.ts`). Editors write a legacy shape whenever the expression fits one (`scheduleFromCron`),
 * because an older cezar drops a definition it cannot parse.
 */

export const SCHEDULE_TYPES = ['daily', 'weekdays', 'weekly', 'hours', 'once', 'cron'] as const;
export type ScheduleType = (typeof SCHEDULE_TYPES)[number];

/** The `every` choices for the `hours` shape — the ones that divide a day evenly. */
export const SCHEDULE_HOURS_OPTIONS = [1, 2, 3, 4, 6, 8, 12] as const;
export type ScheduleEvery = (typeof SCHEDULE_HOURS_OPTIONS)[number];

export const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const WEEKDAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** `YYYY-MM-DD` naming a real calendar day (`2026-02-30` is refused, not rolled into March). */
export const scheduleDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => parseScheduleDate(value) !== null, 'not a calendar date');

export const automationScheduleSchema = z.object({
  type: z.enum(SCHEDULE_TYPES),
  /** 0–23; `daily`, `weekdays`, `weekly`, `once`. Default 4. */
  hour: z.number().int().min(0).max(23).optional(),
  /** 0–59; `daily`, `weekdays`, `weekly`, `once`. Default 0. */
  minute: z.number().int().min(0).max(59).optional(),
  /** ISO weekday, Monday = 1 … Sunday = 7; `weekly`. Default 1. */
  day: z.number().int().min(1).max(7).optional(),
  /** Hours between runs, from 00:00; `hours`. Default 6. */
  every: z.union([
    z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(6), z.literal(8), z.literal(12),
  ]).optional(),
  /** The calendar day in the schedule's zone; `once`, where it is required. */
  date: scheduleDateSchema.optional(),
  /** A standard five-field cron expression; `cron`, where it is required. */
  expr: z.string().trim().min(1).max(200).optional(),
});
export type AutomationSchedule = z.infer<typeof automationScheduleSchema>;

/** #1818: one task, bounded timed triggers; a once retains its whole-automation retirement. */
export const MAX_AUTOMATION_SCHEDULES = 16;
export const automationSchedulesSchema = z.array(automationScheduleSchema).min(1).max(MAX_AUTOMATION_SCHEDULES)
  .superRefine((schedules, ctx) => {
    if (schedules.length > 1 && schedules.some(schedule => schedule.type === 'once')) {
      ctx.addIssue({ code: 'custom', message: 'a one-time schedule cannot be combined with other schedules' });
    }
    schedules.forEach((schedule, index) => {
      if (schedule.type === 'once' && !schedule.date) ctx.addIssue({ code: 'custom', path: [index, 'date'], message: 'a one-time schedule needs a date' });
      if (schedule.type === 'cron') {
        const parsed = parseCronExpression(schedule.expr ?? '');
        if (!parsed.ok) ctx.addIssue({ code: 'custom', path: [index, 'expr'], message: `cron: ${parsed.error}` });
      }
    });
  });

type ScheduleSelection = { schedule?: AutomationSchedule; schedules?: AutomationSchedule[] };

/** Legacy single definitions stay unchanged; a present list is authoritative. */
export function schedulesOf(selection: ScheduleSelection): AutomationSchedule[] {
  return selection.schedules ?? (selection.schedule ? [selection.schedule] : []);
}

/** Shared storage/HTTP boundary rule: never silently choose between conflicting mirrors. */
export function automationScheduleIssue(selection: ScheduleSelection, kind = 'schedule'): string | null {
  if (kind !== 'schedule') return selection.schedule || selection.schedules ? 'an event automation has no schedule' : null;
  const schedules = schedulesOf(selection);
  const parsed = automationSchedulesSchema.safeParse(schedules);
  if (!parsed.success) return parsed.error.issues[0]?.message ?? 'a scheduled automation needs a schedule';
  const first = selection.schedules?.[0];
  if (selection.schedule && first && JSON.stringify(normalizeSchedule(selection.schedule)) !== JSON.stringify(normalizeSchedule(first))) {
    return 'schedule must match the first entry of schedules';
  }
  return null;
}

/** Union instants, sorted and deduplicated before the caller's cap is applied. */
export function scheduleOccurrencesBetween(selection: ScheduleSelection, fromMs: number, toMs: number, timeZone: string, limit = 1_000): number[] {
  if (limit <= 0) return [];
  return [...new Set(schedulesOf(selection).flatMap(schedule => occurrencesBetween(schedule, fromMs, toMs, timeZone, limit)))].sort((a, b) => a - b).slice(0, limit);
}

export function nextScheduleOccurrence(selection: ScheduleSelection, afterMs: number, timeZone: string): number | null {
  const next = schedulesOf(selection).flatMap(schedule => {
    const at = nextOccurrence(schedule, afterMs, timeZone);
    return at === null ? [] : [at];
  });
  return next.length ? Math.min(...next) : null;
}

/** The same shape with every default filled — what the math and the labels read. */
export interface NormalizedSchedule {
  type: ScheduleType;
  hour: number;
  minute: number;
  day: number;
  every: ScheduleEvery;
  /** `once` only; `null` when absent — such a schedule never fires. */
  date: string | null;
  /** `cron` only: the parsed expression, `null` when it does not parse — such a schedule never fires. */
  cron: CronFields | null;
}

export function normalizeSchedule(schedule: AutomationSchedule): NormalizedSchedule {
  return {
    type: schedule.type,
    hour: schedule.hour ?? 4,
    minute: schedule.minute ?? 0,
    day: schedule.day ?? 1,
    every: schedule.every ?? 6,
    date: schedule.type === 'once' ? schedule.date ?? null : null,
    cron: schedule.type === 'cron' ? cronFieldsOf(schedule) : null,
  };
}

/** Any recurring schedule as parsed cron fields (legacy shapes via `cronOf`); `null` for `once` or a bad expression. */
export function cronFieldsOf(schedule: AutomationSchedule): CronFields | null {
  if (schedule.type === 'once') return null;
  const parsed = parseCronExpression(schedule.type === 'cron' ? schedule.expr ?? '' : cronOf(schedule));
  return parsed.ok ? parsed.cron : null;
}

/**
 * A cron expression as the schedule an editor stores: the legacy shape when it fits one, so an
 * older cezar can still read it, otherwise `{ type: 'cron', expr }` with any macro expanded.
 */
export function scheduleFromCron(expression: string): { schedule: AutomationSchedule } | { error: string } {
  const parsed = parseCronExpression(expression);
  if (!parsed.ok) return { error: parsed.error };
  const legacy = parseCron(parsed.cron.expr);
  return { schedule: legacy ?? { type: 'cron', expr: parsed.cron.expr } };
}

/** The shortest gap two runs may have (spec 2026-12-15-cron-schedules): each run is a whole task. */
export const MIN_SCHEDULE_SPACING_MINUTES = 5;
/** Start at the year cron support shipped so identical inputs validate independent of today's date. */
const CHECK_FROM = Date.UTC(2026, 0, 1);
const TOO_OFTEN = `runs more often than every ${MIN_SCHEDULE_SPACING_MINUTES} minutes; each run starts a whole task, so space it out`;

/** Whether a shape fires at all on a calendar day; its wall times never depend on the day. */
function firesOn(s: NormalizedSchedule, year: number, month: number, day: number): boolean {
  const weekday = isoWeekday(year, month, day);
  switch (s.type) {
    case 'weekdays': return weekday <= 5;
    case 'weekly': return weekday === s.day;
    case 'cron': return !!s.cron && cronMatchesDay(s.cron, year, month, day, weekday % 7);
    case 'once': return false;
    default: return true;
  }
}

/** The sorted minutes of the day a shape fires at, on a day it fires. */
function wallMinutes(s: NormalizedSchedule): number[] {
  const probe = s.type === 'cron' && s.cron ? s.cron.hours.flatMap((h) => s.cron!.minutes.map((m) => h * 60 + m)) : wallTimesOn(s, 2027, 1, 4).map(([h, m]) => h * 60 + m);
  return [...new Set(probe)].sort((a, b) => a - b);
}

/**
 * The shortest wall-clock gap over every kind of calendar day. Which shapes fire on a day depends
 * only on its month, day, weekday and leap year, and 28 years hold every combination (29 February
 * on each weekday included), so walking them is exhaustive; the day's union and the gap across
 * midnight are memoised per set of firing shapes.
 */
function wallSpacingIssue(schedules: readonly NormalizedSchedule[]): boolean {
  const minutes = schedules.map(wallMinutes);
  const unions = new Map<string, number[]>();
  const union = (key: string, mask: readonly number[]) => {
    let found = unions.get(key);
    if (!found) {
      found = [...new Set(mask.flatMap((index) => minutes[index]!))].sort((a, b) => a - b);
      unions.set(key, found);
    }
    return found;
  };
  const seen = new Set<string>();
  let previous: string | null = null;
  const start = Date.UTC(2028, 0, 1);
  for (let d = 0; d < 28 * 366; d += 1) {
    const date = new Date(start + d * 86_400_000);
    const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
    const mask = schedules.flatMap((schedule, index) => (firesOn(schedule, year, month, day) ? [index] : []));
    const key = mask.join(',');
    const today = union(key, mask);
    if (!seen.has(key)) {
      seen.add(key);
      for (let i = 1; i < today.length; i += 1) if (today[i]! - today[i - 1]! < MIN_SCHEDULE_SPACING_MINUTES) return true;
    }
    const pair = `${previous}|${key}`;
    if (previous !== null && today.length && !seen.has(pair)) {
      seen.add(pair);
      const before = unions.get(previous)!;
      if (before.length && 1_440 - before[before.length - 1]! + today[0]! < MIN_SCHEDULE_SPACING_MINUTES) return true;
    }
    if (today.length) previous = key;
    else if (previous !== null) previous = null;
  }
  return false;
}

/** Spring-forward can compress wall-clock gaps; fall-back only lengthens them. */
function transitionSpacingIssue(schedules: readonly NormalizedSchedule[], timeZone: string, fromMs: number): boolean {
  const minutes = schedules.map(wallMinutes);
  const spacing = MIN_SCHEDULE_SPACING_MINUTES * 60_000;
  // The starting year selects the whole tzdata walk, including the next year and its future cycle.
  const changes = forwardClockChanges(timeZone, new Date(fromMs).getUTCFullYear());
  for (const { at, before, after } of changes) {
    // Missing wall times can move by the offset change in either direction. Only those times
    // and their immediate neighbours can produce a new spacing violation.
    const margin = after - before + spacing;
    const first = at + before - margin;
    const last = at + after + margin;
    const instants = new Set<number>();
    for (let dateMs = Math.floor(first / 86_400_000) * 86_400_000; dateMs <= last; dateMs += 86_400_000) {
      const date = new Date(dateMs);
      const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
      schedules.forEach((schedule, index) => {
        if (!firesOn(schedule, year, month, day)) return;
        for (const minute of minutes[index]!) {
          const wall = dateMs + minute * 60_000;
          if (wall < first || wall > last) continue;
          const instant = zonedWallTimeToUtc(year, month, day, Math.floor(minute / 60), minute % 60, timeZone);
          if (instant !== null) instants.add(instant);
        }
      });
    }
    const sorted = [...instants].sort((a, b) => a - b);
    for (let i = 1; i < sorted.length; i += 1) if (sorted[i]! - sorted[i - 1]! < spacing) return true;
  }
  return false;
}

/**
 * The input-boundary timing rules: a recurring schedule must run at least once, and no two runs of
 * the whole list may be closer than `MIN_SCHEDULE_SPACING_MINUTES` — on any calendar day and,
 * in `timeZone`, across its clock changes. Never applied when reading storage, so an older
 * definition is never dropped by it.
 */
export function scheduleTimingIssue(selection: ScheduleSelection, timeZone = 'UTC', fromMs = CHECK_FROM): string | null {
  const schedules = schedulesOf(selection).filter((schedule) => schedule.type !== 'once');
  if (!schedules.length) return null;
  for (const schedule of schedules) {
    if (nextOccurrence(schedule, CHECK_FROM, 'UTC') === null) return `${scheduleLabel(schedule)} never runs: no date matches it`;
  }
  const normalized = schedules.map(normalizeSchedule);
  if (wallSpacingIssue(normalized) || (isValidTimeZone(timeZone) && transitionSpacingIssue(normalized, timeZone, fromMs))) return TOO_OFTEN;
  return null;
}

/** The zone a definition's schedules run in: its own when set and known, else the machine's. */
export function scheduleZoneOf(definition: { timeZone?: string }, fallback: string): string {
  return isValidTimeZone(definition.timeZone) ? definition.timeZone : fallback;
}

/** One sentence for a whole list: `Weekdays at 09:00 and 17:30`. A `once` keeps its own label. */
export function scheduleSentence(selection: ScheduleSelection): string {
  const schedules = schedulesOf(selection);
  const crons = schedules.map(cronFieldsOf);
  if (!schedules.length || crons.some((cron) => cron === null)) return schedules.map(scheduleLabel).join('; ');
  return describeCron(crons as CronFields[]);
}

/** `[year, month, day]` of a `YYYY-MM-DD` string, or `null` when it names no calendar day. */
export function parseScheduleDate(value: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  return [year, month, day];
}

/** The one instant a `once` schedule fires at, in the zone; `null` without a date or for an unknown zone. */
export function onceInstant(schedule: AutomationSchedule, timeZone: string): number | null {
  const s = normalizeSchedule(schedule);
  if (s.type !== 'once' || s.date === null) return null;
  const parsed = parseScheduleDate(s.date);
  if (!parsed) return null;
  return zonedWallTimeToUtc(parsed[0], parsed[1], parsed[2], s.hour, s.minute, timeZone);
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** `HH:MM`. */
export function hm(hour: number, minute = 0): string {
  return `${pad(hour)}:${pad(minute)}`;
}

/** The trigger cell's text: `every day at 04:00`, `weekdays at 07:30`, `every 6 hours`, `Tuesdays at 02:00`, `once on 2026-10-05 at 23:00`. */
export function scheduleLabel(schedule: AutomationSchedule): string {
  const s = normalizeSchedule(schedule);
  switch (s.type) {
    case 'daily': return `every day at ${hm(s.hour, s.minute)}`;
    case 'weekdays': return `weekdays at ${hm(s.hour, s.minute)}`;
    case 'hours': return s.every === 1 ? 'every hour' : `every ${s.every} hours`;
    case 'weekly': return `${WEEKDAY_LONG[s.day - 1]}s at ${hm(s.hour, s.minute)}`;
    case 'once': return s.date === null ? 'once (no date set)' : `once on ${s.date} at ${hm(s.hour, s.minute)}`;
    case 'cron': return s.cron ? describeCron([s.cron]) : `cron ${schedule.expr ?? ''} (invalid)`;
  }
}

/**
 * The derived five-field cron string (cron's Sunday is 0). For `once` it is display-only — the
 * day and month without a year, which cron would repeat every year; `parseCron` never returns it.
 */
export function cronOf(schedule: AutomationSchedule): string {
  const s = normalizeSchedule(schedule);
  switch (s.type) {
    case 'daily': return `${s.minute} ${s.hour} * * *`;
    case 'weekdays': return `${s.minute} ${s.hour} * * 1-5`;
    case 'hours': return `0 */${s.every} * * *`;
    case 'weekly': return `${s.minute} ${s.hour} * * ${s.day % 7}`;
    case 'once': {
      const parsed = s.date === null ? null : parseScheduleDate(s.date);
      return parsed ? `${s.minute} ${s.hour} ${parsed[2]} ${parsed[1]} *` : `${s.minute} ${s.hour} * * *`;
    }
    case 'cron': return s.cron?.expr ?? schedule.expr ?? '';
  }
}

/**
 * The inverse of `cronOf` for the four shapes it emits — and ONLY those. Anything else (a
 * minute step, day-of-month, lists, ranges other than `1-5`) answers `null`; the caller names the
 * supported shapes.
 */
export function parseCron(expression: string): AutomationSchedule | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minuteField, hourField, dom, month, dow] = fields as [string, string, string, string, string];
  if (dom !== '*' || month !== '*') return null;
  const hoursEvery = /^\*\/(\d+)$/.exec(hourField);
  if (hoursEvery && minuteField === '0' && dow === '*') {
    const every = Number(hoursEvery[1]);
    return (SCHEDULE_HOURS_OPTIONS as readonly number[]).includes(every)
      ? { type: 'hours', every: every as ScheduleEvery }
      : null;
  }
  if (!/^\d{1,2}$/.test(minuteField) || !/^\d{1,2}$/.test(hourField)) return null;
  const minute = Number(minuteField);
  const hour = Number(hourField);
  if (minute > 59 || hour > 23) return null;
  if (dow === '*') return { type: 'daily', hour, minute };
  if (dow === '1-5') return { type: 'weekdays', hour, minute };
  if (/^[0-7]$/.test(dow)) {
    const cronDay = Number(dow);
    // cron: 0 and 7 are both Sunday; ISO: Sunday is 7.
    const day = cronDay === 0 ? 7 : cronDay;
    return { type: 'weekly', hour, minute, day };
  }
  return null;
}

/** The wall times (hour, minute) a shape fires at on one calendar day. */
function wallTimesOn(s: NormalizedSchedule, year: number, month: number, day: number): Array<[number, number]> {
  const weekday = isoWeekday(year, month, day);
  switch (s.type) {
    case 'daily': return [[s.hour, s.minute]];
    case 'weekdays': return weekday <= 5 ? [[s.hour, s.minute]] : [];
    case 'weekly': return weekday === s.day ? [[s.hour, s.minute]] : [];
    case 'hours': {
      const out: Array<[number, number]> = [];
      for (let h = 0; h < 24; h += s.every) out.push([h, 0]);
      return out;
    }
    // A single instant, not a daily wall time: `occurrencesBetween` answers it before the walk.
    case 'once': return [];
    case 'cron': {
      const cron = s.cron;
      if (!cron || !cronMatchesDay(cron, year, month, day, weekday % 7)) return [];
      return cron.hours.flatMap((hour) => cron.minutes.map((minute): [number, number] => [hour, minute]));
    }
  }
}

/**
 * Every instant the schedule fires in `[fromMs, toMs)`, ascending, in the zone. Bounded by
 * `limit` so a caller asking for a year of hourly runs gets the first `limit`, not a stall.
 * Each (day, wall time) yields exactly one instant, which is what makes a DST fall-back hour
 * fire once and a spring-forward gap fire once.
 */
export function occurrencesBetween(
  schedule: AutomationSchedule,
  fromMs: number,
  toMs: number,
  timeZone: string,
  limit = 1_000,
): number[] {
  if (limit <= 0 || toMs <= fromMs) return [];
  const s = normalizeSchedule(schedule);
  if (s.type === 'once') {
    const at = onceInstant(schedule, timeZone);
    return at !== null && at >= fromMs && at < toMs ? [at] : [];
  }
  const start = zonedParts(fromMs, timeZone);
  if (!start) return [];
  const out: number[] = [];
  const pending = new Set<number>();
  // Walk calendar days in the zone, starting one day early so an offset change cannot hide the
  // first day's occurrence, and stopping one day past `toMs`.
  const dayCount = Math.ceil((toMs - fromMs) / 86_400_000) + 2;
  for (let d = -1; d <= dayCount; d += 1) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + d));
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    // A spring-forward gap shifts wall times onto, or past, their neighbours: one set per day,
    // sorted, fires each instant once and in order.
    const instants = new Set<number>();
    for (const [hour, minute] of wallTimesOn(s, year, month, day)) {
      const at = zonedWallTimeToUtc(year, month, day, hour, minute, timeZone);
      if (at === null) return out;
      if (at >= fromMs && at < toMs) instants.add(at);
    }
    for (const at of instants) pending.add(at);
    // A midnight offset change can also overlap two wall dates. Every UTC offset is under
    // 24 hours, so no later wall date can add an instant before this date's UTC midnight.
    const completeBefore = d === dayCount ? Infinity : date.getTime();
    for (const at of [...pending].filter((at) => at < completeBefore).sort((a, b) => a - b)) {
      pending.delete(at);
      out.push(at);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** The first instant strictly after `afterMs`, or `null` for an unknown zone — or a `once` already past. */
export function nextOccurrence(schedule: AutomationSchedule, afterMs: number, timeZone: string): number | null {
  if (schedule.type === 'once') {
    const at = onceInstant(schedule, timeZone);
    return at !== null && at > afterMs ? at : null;
  }
  // Every legacy shape recurs within 7 days; 9 covers a weekly at the far end of a DST week. A
  // cron expression may wait years (29 February); nine years covers every leap-day case.
  const span = schedule.type === 'cron' ? 9 * 366 : 9;
  const [first] = occurrencesBetween(schedule, afterMs + 1, afterMs + span * 86_400_000, timeZone, 1);
  return first ?? null;
}
