/**
 * Wall-clock ↔ instant conversion in a named IANA zone, on `Intl` alone (no library, Node-free,
 * so the cockpit and the server share one implementation — spec 2026-09-14-automations-redesign
 * § Architecture). Two consumers: the automation schedule math (`./automation-schedule.ts`) and
 * the usage-limit resume clock (`packages/cezar/src/core/usage-limit.ts`), which is where these
 * functions were born.
 *
 * `zonedWallTimeToUtc` iterates the zone offset to a fixed point. For a wall time that does not
 * exist (the spring-forward gap) the iteration settles on one instant near the gap rather than
 * throwing; for a wall time that exists twice (the fall-back hour) it settles on one of the two.
 * Both are what a schedule wants: fire once, never twice, never never.
 */

export interface ZonedParts {
  year: number;
  month: number; // 1–12
  day: number; // 1–31
  hour: number; // 0–23
  minute: number;
  second: number;
  /** ISO weekday: Monday = 1 … Sunday = 7. */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let cached = formatters.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, cached);
  }
  return cached;
}

/** The wall-clock parts of an instant in a zone, or `null` for an unknown zone. */
export function zonedParts(utcMs: number, timeZone: string): ZonedParts | null {
  try {
    const parts = formatter(timeZone).formatToParts(new Date(utcMs));
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const year = value('year');
    const month = value('month');
    const day = value('day');
    // `hourCycle: 'h23'` — but some engines still print 24 for midnight; fold it.
    const hour = value('hour') % 24;
    return {
      year,
      month,
      day,
      hour,
      minute: value('minute'),
      second: value('second'),
      weekday: isoWeekday(year, month, day),
    };
  } catch {
    return null;
  }
}

/** ISO weekday (Mon = 1 … Sun = 7) of a calendar date, zone-independent. */
export function isoWeekday(year: number, month: number, day: number): number {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 = Sun
  return ((dow + 6) % 7) + 1;
}

/** The zone's offset from UTC at an instant, in milliseconds (positive east of Greenwich). */
export function timeZoneOffsetMs(timeZone: string, utcMs: number): number | null {
  const parts = zonedParts(utcMs, timeZone);
  if (!parts) return null;
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - utcMs;
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const clockChanges = new Map<string, ReadonlyArray<{ at: number; before: number; after: number }>>();

/**
 * Representative forward clock changes in the zone's current tzdata. A full Gregorian cycle
 * after its explicit modern rules covers every date of its repeating future rules. Keep one
 * example per calendar date pattern, transition time and offset pair.
 */
export function forwardClockChanges(timeZone: string, year: number): ReadonlyArray<{ at: number; before: number; after: number }> {
  const key = `${timeZone}|${year}`;
  const cached = clockChanges.get(key);
  if (cached) return cached;
  if (/^(?:UTC|Etc\/UTC|(?:Etc\/)?GMT[+-]?\d*|[+-]\d\d(?::?\d\d)?)$/.test(timeZone)) return [];

  // Using format rather than formatToParts keeps the daily offset walk cheap. Modern tzdata
  // transitions in any one zone are separated by more than a day and occur on minute boundaries.
  const offsets = new Intl.DateTimeFormat('en-US', { timeZone, day: 'numeric', timeZoneName: 'longOffset' });
  const offsetKey = (at: number) => offsets.format(at).split('GMT')[1];
  const changes = new Map<string, { at: number; before: number; after: number }>();
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(Math.max(2100, year) + 400, 0, 1);
  let prior = offsetKey(start - DAY_MS);
  for (let at = start; at <= end; at += DAY_MS) {
    const current = offsetKey(at);
    if (current === prior) continue;
    let low = at - DAY_MS;
    let high = at;
    while (high - low > MINUTE_MS) {
      const mid = low + Math.floor((high - low) / (2 * MINUTE_MS)) * MINUTE_MS;
      if (offsetKey(mid) === prior) low = mid;
      else high = mid;
    }
    prior = current;
    const before = timeZoneOffsetMs(timeZone, low);
    const after = timeZoneOffsetMs(timeZone, high);
    if (before === null || after === null || after <= before) continue;
    const date = new Date(high);
    const leap = new Date(Date.UTC(date.getUTCFullYear(), 1, 29)).getUTCMonth() === 1;
    const signature = [date.getUTCMonth(), date.getUTCDate(), date.getUTCDay(), leap, high % DAY_MS, before, after].join(',');
    changes.set(signature, { at: high, before, after });
  }
  const result = [...changes.values()];
  if (clockChanges.size >= 32) clockChanges.clear();
  clockChanges.set(key, result);
  return result;
}

/** The instant at which a zone's clock reads the given wall time. See the header for DST. */
export function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number | null {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let candidate = wallAsUtc;
  for (let i = 0; i < 3; i += 1) {
    const offset = timeZoneOffsetMs(timeZone, candidate);
    if (offset === null) return null;
    const next = wallAsUtc - offset;
    if (Math.abs(next - candidate) < 1_000) return next;
    candidate = next;
  }
  return candidate;
}

/** `true` when `Intl` knows the zone. */
export function isValidTimeZone(candidate: string | undefined): candidate is string {
  if (!candidate) return false;
  try {
    formatter(candidate).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

/** The host's own zone, as `Intl` reports it. */
export function localTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
