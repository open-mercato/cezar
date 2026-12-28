/**
 * Standard five-field cron (`minute hour day-of-month month day-of-week`) for scheduled
 * automations and manager jobs (spec 2026-12-15-cron-schedules). Node-free: the cockpit's
 * preview and the server's timer share this one parser, so what the editor previews is what fires.
 *
 * Accepted: `*`, numbers, `a-b`, lists, `/n` steps, month and weekday names, 0 or 7 = Sunday, the
 * `@hourly @daily @weekly @monthly @yearly` macros, and `L` (last day of the month) in the
 * day-of-month field. Refused: seconds or years (6–7 fields), Quartz `? W #`, Jenkins `H`.
 * Day-of-month and day-of-week follow Vixie cron: when both are restricted a day matches either;
 * a field that starts with `*` counts as unrestricted.
 */

export interface CronFields {
  /** The expression with any macro expanded — what is stored and shown. */
  expr: string;
  minutes: number[];
  hours: number[];
  days: number[];
  /** `L` in day-of-month: the month's last day. */
  lastDay: boolean;
  months: number[];
  /** 0 = Sunday … 6 = Saturday. */
  weekdays: number[];
  daysStar: boolean;
  weekdaysStar: boolean;
}

export type CronParse = { ok: true; cron: CronFields } | { ok: false; error: string };

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export const CRON_MACROS: Readonly<Record<string, string>> = {
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
  '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@hourly': '0 * * * *',
};

interface FieldSpec { name: string; min: number; max: number; top?: number; names?: string[]; base?: number }
const FIELDS: FieldSpec[] = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'day-of-month', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12, names: MONTH_NAMES, base: 1 },
  { name: 'day-of-week', min: 0, max: 6, top: 7, names: DAY_NAMES, base: 0 },
];

class FieldError extends Error {}

function parseField(raw: string, spec: FieldSpec, allowLast: boolean): { values: Set<number>; last: boolean } {
  const values = new Set<number>();
  let last = false;
  const value = (token: string): number => {
    const upper = token.toUpperCase();
    if (spec.names?.includes(upper)) return spec.names.indexOf(upper) + (spec.base ?? 0);
    if (!/^\d+$/.test(token)) throw new FieldError(`"${token}" is not a number${spec.names ? ' or a name' : ''}`);
    const n = Number(token);
    const top = spec.top ?? spec.max;
    if (n < spec.min || n > top) throw new FieldError(`${n} is outside ${spec.min}–${top}`);
    return n;
  };
  for (const part of raw.split(',')) {
    if (!part) throw new FieldError('empty list item');
    if (part.toUpperCase() === 'L') {
      if (!allowLast) throw new FieldError('L (last day) is only allowed in day-of-month');
      last = true;
      continue;
    }
    const bits = part.split('/');
    if (bits.length > 2) throw new FieldError(`"${part}" has two steps`);
    let step = 1;
    if (bits.length === 2) {
      if (!/^\d+$/.test(bits[1]!) || Number(bits[1]) < 1) throw new FieldError(`step "${bits[1]}" must be a positive number`);
      step = Number(bits[1]);
    }
    const range = bits[0]!;
    let lo: number;
    let hi: number;
    if (range === '*') { lo = spec.min; hi = spec.max; }
    else if (range.includes('-')) {
      const ends = range.split('-');
      if (ends.length !== 2) throw new FieldError(`"${range}" is not a range`);
      lo = value(ends[0]!);
      hi = value(ends[1]!);
      if (lo > hi) throw new FieldError(`range ${range} runs backwards`);
    } else {
      lo = value(range);
      hi = bits.length === 2 ? (spec.top ?? spec.max) : lo;
    }
    for (let i = lo; i <= hi; i += step) values.add(spec.name === 'day-of-week' && i === 7 ? 0 : i);
  }
  return { values, last };
}

const sorted = (values: Set<number>): number[] => [...values].sort((a, b) => a - b);

/** Parse one expression; the error names the field and the reason. */
export function parseCronExpression(input: string): CronParse {
  let expr = input.trim().replace(/\s+/g, ' ');
  if (!expr) return { ok: false, error: 'the cron expression is empty' };
  if (expr.startsWith('@')) {
    const macro = CRON_MACROS[expr.toLowerCase()];
    if (!macro) return { ok: false, error: expr === '@reboot' ? '@reboot has no time of day; it is not supported' : `unknown macro ${expr}` };
    expr = macro;
  }
  const parts = expr.split(' ');
  if (parts.length === 6 || parts.length === 7) return { ok: false, error: `${parts.length} fields: seconds and years are not supported; use 5 (minute hour day month weekday)` };
  if (parts.length !== 5) return { ok: false, error: `${parts.length} field${parts.length === 1 ? '' : 's'}; cron needs 5: minute hour day month weekday` };
  for (const part of parts) {
    const withoutNames = part.replace(/[A-Za-z]{3}/g, (word) => (MONTH_NAMES.includes(word.toUpperCase()) || DAY_NAMES.includes(word.toUpperCase()) ? '' : word));
    if (/[?W#H]/i.test(withoutNames)) return { ok: false, error: `"${part}": ? W # and H are Quartz/Jenkins extensions, not standard cron` };
  }
  const fields: Array<{ values: Set<number>; last: boolean }> = [];
  for (let i = 0; i < 5; i += 1) {
    try {
      fields.push(parseField(parts[i]!, FIELDS[i]!, i === 2));
    } catch (error) {
      if (error instanceof FieldError) return { ok: false, error: `${FIELDS[i]!.name} "${parts[i]}": ${error.message}` };
      throw error;
    }
  }
  return {
    ok: true,
    cron: {
      expr,
      minutes: sorted(fields[0]!.values),
      hours: sorted(fields[1]!.values),
      days: sorted(fields[2]!.values),
      lastDay: fields[2]!.last,
      months: sorted(fields[3]!.values),
      weekdays: sorted(fields[4]!.values),
      daysStar: parts[2]!.startsWith('*'),
      weekdaysStar: parts[4]!.startsWith('*'),
    },
  };
}

/** The number of days in a calendar month (1–12). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Whether a calendar day matches; `weekday` is 0 = Sunday … 6 = Saturday. */
export function cronMatchesDay(cron: CronFields, year: number, month: number, day: number, weekday: number): boolean {
  if (!cron.months.includes(month)) return false;
  const dayMatch = cron.days.includes(day) || (cron.lastDay && day === daysInMonth(year, month));
  const weekdayMatch = cron.weekdays.includes(weekday);
  return cron.daysStar || cron.weekdaysStar ? dayMatch && weekdayMatch : dayMatch || weekdayMatch;
}

// ---- the human-readable sentence -------------------------------------------------------------

const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pad = (n: number): string => String(n).padStart(2, '0');
const hhmm = (hour: number, minute: number): string => `${pad(hour)}:${pad(minute)}`;
const cap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** `a`, `a and b`, `a, b and c`. */
export function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'}`;
}

function stepOf(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const step = values[1]! - values[0]!;
  for (let i = 2; i < values.length; i += 1) if (values[i]! - values[i - 1]! !== step) return null;
  return step;
}

function runsOf(values: readonly number[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const value of values) {
    const last = out[out.length - 1];
    if (last && value === last[1] + 1) last[1] = value;
    else out.push([value, value]);
  }
  return out;
}

type TimePart = { list: Array<[number, number]> } | { freq: string };

function timePart(cron: CronFields): TimePart {
  const { minutes, hours } = cron;
  const allHours = hours.length === 24;
  const steppedHours = minutes.length === 1 && hours.length >= 4 && stepOf(hours) !== null;
  if (minutes.length * hours.length <= 6 && !allHours && !steppedHours) {
    return { list: hours.flatMap((h) => minutes.map((m): [number, number] => [h, m])) };
  }
  const minuteStep = stepOf(minutes);
  if (minutes.length === 60 || (minutes[0] === 0 && minuteStep !== null && minuteStep * minutes.length === 60)) {
    const n = minutes.length === 60 ? 1 : minuteStep!;
    const base = n === 1 ? 'every minute' : `every ${n} minutes`;
    if (allHours) return { freq: base };
    const runs = runsOf(hours);
    if (runs.length === 1) return { freq: `${base}, ${hhmm(runs[0]![0], 0)}–${hhmm(runs[0]![1], 60 - n)}` };
    return { freq: `${base} during hours ${joinWords(runs.map(([a, b]) => (a === b ? pad(a) : `${pad(a)}–${pad(b)}`)))}` };
  }
  if (minutes.length === 1) {
    const m = minutes[0]!;
    if (allHours) return { freq: m ? `every hour at :${pad(m)}` : 'every hour' };
    const hourStep = stepOf(hours);
    if (hourStep === 1) return { freq: `every hour, ${hhmm(hours[0]!, m)}–${hhmm(hours[hours.length - 1]!, m)}` };
    if (hourStep !== null && hours[0]! < hourStep && hours[hours.length - 1]! + hourStep > 23) {
      return { freq: `every ${hourStep} hours${m ? ` at :${pad(m)}` : ''}` };
    }
    if (hourStep !== null) return { freq: `every ${hourStep} hours, ${hhmm(hours[0]!, m)}–${hhmm(hours[hours.length - 1]!, m)}` };
  }
  const list = hours.flatMap((h) => minutes.map((m): [number, number] => [h, m]));
  if (list.length <= 12) return { list };
  return { freq: `at minute ${joinWords(minutes.map(String))} past hour ${joinWords(hours.map(String))}` };
}

function weekdaysText(weekdays: readonly number[]): string {
  const key = weekdays.join(',');
  if (key === '1,2,3,4,5') return 'weekdays';
  if (key === '0,6') return 'weekends';
  const mondayFirst = weekdays.map((d) => (d + 6) % 7).sort((a, b) => a - b);
  const runs = runsOf(mondayFirst);
  if (runs.length === 1 && runs[0]![1] - runs[0]![0] >= 2) return `${DAY_LONG[(runs[0]![0] + 1) % 7]} to ${DAY_LONG[(runs[0]![1] + 1) % 7]}`;
  return joinWords(mondayFirst.map((d) => `${DAY_LONG[(d + 1) % 7]}s`));
}

function daysText(cron: CronFields): string {
  const runs = runsOf(cron.days);
  const last = cron.lastDay ? ['last day'] : [];
  if (!cron.lastDay && runs.length === 1 && runs[0]![1] - runs[0]![0] >= 2) return `days ${runs[0]![0]}–${runs[0]![1]}`;
  return `the ${joinWords([...cron.days.map(ordinal), ...last])}`;
}

function monthsText(cron: CronFields): string {
  if (cron.months.length === 12) return 'every month';
  if (cron.months.join(',') === '1,4,7,10') return 'each quarter (Jan, Apr, Jul, Oct)';
  return joinWords(cron.months.map((m) => MONTH_LONG[m - 1]!));
}

function dayPart(cron: CronFields): { lead: string; tail: string } {
  const allMonths = cron.months.length === 12;
  if ((cron.daysStar && cron.days.length < 31) || (cron.weekdaysStar && cron.weekdays.length < 7)) {
    return { lead: 'On matching days', tail: ' on matching days' };
  }
  if (!cron.daysStar && !cron.weekdaysStar) {
    const text = `on ${daysText(cron)} of ${monthsText(cron)}, or on ${weekdaysText(cron.weekdays)}`;
    return { lead: cap(text), tail: ` ${text}` };
  }
  if (!cron.daysStar) {
    const text = `on ${daysText(cron)} of ${monthsText(cron)}`;
    return { lead: cap(text), tail: ` ${text}` };
  }
  const inMonths = allMonths ? '' : ` in ${monthsText(cron)}`;
  if (!cron.weekdaysStar && cron.weekdays.length < 7) {
    const text = weekdaysText(cron.weekdays);
    const compact = cron.weekdays.length > 1 && text !== 'weekdays' && text !== 'weekends'
      ? [1, 2, 3, 4, 5, 6, 0].filter((day) => cron.weekdays.includes(day)).map((day) => DAY_LONG[day]!.slice(0, 3)).join(', ')
      : cap(text);
    return { lead: `${compact}${inMonths}`, tail: ` on ${text}${inMonths}` };
  }
  return { lead: `Every day${inMonths}`, tail: inMonths };
}

/** One sentence for one or more expressions: `Weekdays at 09:00 and 17:30`, `Every 15 minutes`. */
export function describeCron(crons: readonly CronFields[]): string {
  const groups = new Map<string, Array<[number, number]>>();
  const loose: string[] = [];
  for (const cron of crons) {
    const time = timePart(cron);
    const day = dayPart(cron);
    if ('list' in time) groups.set(day.lead, [...(groups.get(day.lead) ?? []), ...time.list]);
    else loose.push(cap(`${time.freq}${day.tail}`));
  }
  const listed = [...groups.entries()].map(([lead, times]) => {
    const unique = [...new Set(times.map(([h, m]) => hhmm(h, m)))].sort();
    return `${lead} at ${joinWords(unique)}`;
  });
  return [...listed, ...loose].join('; ');
}
