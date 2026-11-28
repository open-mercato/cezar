/**
 * Provider usage-limit detection (spec 2026-08-03-auto-resume-after-usage-limit).
 *
 * A subscription that runs out of its window does not fail like an agent bug does: the work is
 * fine, the account is simply closed until a KNOWN instant. That instant is the whole feature —
 * without it there is nothing to schedule, so this module answers exactly one question about a
 * terminal error string: "is this a usage limit, and when does it lift?".
 *
 * The evidence differs per backend, so the shapes are recognized in order of how exact they are:
 *
 *  1. Claude Code's machine-readable envelope, `Claude AI usage limit reached|<epoch>` — the CLI
 *     puts it in an `is_error` result frame, which reaches cezar verbatim as the run's `error`.
 *     Exact, no locale, no parsing of prose. This is the one that matters in practice.
 *  2. An explicit reset instant in the prose (`try again at 2026-08-03T18:00:00Z`) — how Codex and
 *     OpenCode phrase the same thing when they carry a timestamp at all.
 *  3. A clock-only reset in prose (`resets 8:10pm (Europe/Warsaw)`) — how Claude Code phrases
 *     session windows in some interactive output. Allow the whole displayed minute to elapse.
 *  4. A relative delay (`try again in 42 minutes`, `retry-after: 3600`).
 *
 * Nothing else counts. A limit message with no recoverable reset instant returns `null` on
 * purpose: guessing a window would turn one interruption into a retry loop against a provider
 * that is still refusing, and "we don't know when" is an honest answer the caller can surface.
 */

import { isValidTimeZone, zonedParts, zonedWallTimeToUtc } from '@open-mercato/cezar-contract';

export interface UsageLimitHit {
  /** Earliest safe reset instant, including clock-only precision padding. Stale instants clamp to now. */
  resetAt: Date;
  /** Which shape carried it — the lifecycle note quotes this so the schedule is auditable. */
  evidence: 'claude-marker' | 'timestamp' | 'clock' | 'delay';
}

/**
 * The furthest ahead a reset may sit and still be believed. Claude's weekly window is the real
 * ceiling; anything beyond a week is a corrupt or unit-confused number, and parking a task on it
 * would be indistinguishable from losing the task.
 */
export const MAX_USAGE_LIMIT_WAIT_MS = 7 * 24 * 60 * 60_000;

/** Claude's monthly usage-credit allowance names a reset date up to a month out (#2517). */
export const MAX_MONTHLY_USAGE_LIMIT_WAIT_MS = 31 * 24 * 60 * 60_000;
const MONTHLY_CREDITS_RE = /\bout\s+of\s+usage\s+(?:credits|quota)\b/i;

/** Claude's monthly credits wording: an account-wide block whose reset may be weeks out. */
export function isMonthlyCreditsLimit(message: string): boolean {
  return MONTHLY_CREDITS_RE.test(message);
}

// A clock-only message omits reset seconds. Pad before selecting its day (#1081).
const CLOCK_RESET_BUFFER_MS = 60_000;

/** Claude Code's own envelope. The suffix is Unix EPOCH SECONDS (ms tolerated — see below). */
const CLAUDE_MARKER_RE = /claude(?:\s+ai)?\s+usage\s+limit\s+reached\s*\|\s*(\d{9,16})/i;

/**
 * "This is a limit, not a crash." Deliberately narrow: it gates the two prose shapes below, and a
 * false positive there would schedule a resume on a timestamp that means something else entirely.
 */
const LIMIT_PHRASE_RE =
  /\b(?:usage|rate|session|weekly|hourly)[\s-]?limit\b|\b\d+[\s-]hours?\s+limit\b|\brate[_-]?limit(?:_error|ed)?\b|\bquota\s+(?:exceeded|reached)\b|\bout\s+of\s+(?:usage\s+)?(?:credits|quota)\b/i;

/** `…try again at 2026-08-03T18:00:00Z`, `…resets at 2026-08-03 18:00`. */
const RESET_AT_RE =
  /(?:resets?|reset[s]?\s+at|try\s+again|retry|available\s+again|unlocks?)\b[^\n]{0,24}?\b(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?)/i;

/** `...resets 8:10pm (Europe/Warsaw)`, `...try again at 20:10`. */
const RESET_CLOCK_RE =
  /(?:resets?|reset[s]?\s+at|try\s+again|retry|available\s+again|unlocks?)\b[^\n]{0,24}?\b(?:at\s*)?(\d{1,2})(?:(?::(\d{2}))\s*([ap]\.?m\.?)?|\s*([ap]\.?m\.?))(?:\s*\(([^)]+)\))?/i;

/** `…resets Oct 24, 9am (Europe/Warsaw)` — Claude Code's weekly window names its day. Read before
 *  the clock-only form, which would otherwise skip the date and resume at the NEXT 9am. */
const RESET_DATE_CLOCK_RE =
  /(?:resets?|reset[s]?\s+at|try\s+again|retry|available\s+again|unlocks?)\b[^\n]{0,12}?\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:at\s+)?(\d{1,2})(?:(?::(\d{2}))\s*([ap]\.?m\.?)?|\s*([ap]\.?m\.?))(?:\s*\(([^)]+)\))?/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** `…try again in 42 minutes`, `…retry after 3600 seconds`, `retry-after: 3600`. */
const RESET_IN_RE =
  /(?:try\s+again|retry|resets?|available\s+again)\b[^\n]{0,16}?\b(?:in|after)\s+(\d{1,7})\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b/i;
const RETRY_AFTER_HEADER_RE = /\bretry[-_\s]?after\b\s*[:=]?\s*(\d{1,7})\b/i;

const UNIT_MS: Record<string, number> = {
  s: 1_000, sec: 1_000, secs: 1_000, second: 1_000, seconds: 1_000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
};

/** True for any usage-limit error, reset instant or not — `task_failed`'s `usage_limit` kind (#1438). */
export function isUsageLimitMessage(message: string): boolean {
  return CLAUDE_MARKER_RE.test(message) || LIMIT_PHRASE_RE.test(message);
}

/** An exhausted plan allowance, as opposed to a throttle. Rate-limit wording is excluded on purpose. */
const EXHAUSTION_PHRASE_RE =
  /\bhit\s+your\s+(?:(?:usage|session|weekly|monthly|daily|hourly|5[\s-]?hour)\s+)?limit\b|\b(?:usage|weekly|monthly|daily|5[\s-]?hour)[\s-]?limit\b|\b(?:session|hourly)\s+limit\s+reached\b|\bquota\s+(?:exceeded|reached)\b|\bout\s+of\s+(?:usage\s+)?(?:credits|quota)\b|\bcredits\s+ran\s+out\b/i;
/** A billing quota that is gone, even when the provider reports it as an HTTP 429 (OpenAI, Google/Antigravity). */
const QUOTA_GONE_RE =
  /\binsufficient[_\s]quota\b|\bexceeded\s+your\s+current\s+quota\b|\binsufficient_g1_credits_balance\b/i;
/** Google's and proxies' exhausted status. Google also sends it for per-minute throttles, so throttle wording still vetoes it (#2455). */
const PROVIDER_EXHAUSTED_RE = /\bresource_exhausted\b|\bmodel_cooldown\b/i;
const THROTTLE_WORDING_RE = /\b(?:rate[\s_-]?limit|per[\s-]?minute|requests?\s+per|tokens?\s+per\s+minute|too\s+many\s+requests)\b/i;
const THROTTLE_RE = /\b(?:rate[\s_-]?limit|per[\s-]?minute|requests?\s+per|tokens?\s+per\s+minute|too\s+many\s+requests|429)\b/i;

/**
 * Whether the error proves the account's allowance is spent — the only failure that may move a task
 * to another provider (spec 2026-10-20-agent-usage-limit-fallback §Detection). Claude's marker and a
 * spent billing quota always count; other prose counts only when it names exhaustion and does not
 * read as a transient throttle.
 */
export function isUsageExhaustion(message: string | undefined): boolean {
  if (!message) return false;
  if (CLAUDE_MARKER_RE.test(message) || QUOTA_GONE_RE.test(message)) return true;
  if (PROVIDER_EXHAUSTED_RE.test(message) && !THROTTLE_WORDING_RE.test(message)) return true;
  return EXHAUSTION_PHRASE_RE.test(message) && !THROTTLE_RE.test(message);
}

/**
 * Read a usage limit out of a terminal error message, or `null` when it is not one (or carries no
 * usable reset instant). `now` is injected so callers and tests share one clock.
 *
 * Never throws: this runs on the failure path of every run, where a second failure helps nobody.
 */
export function parseUsageLimit(message: string | undefined, now = Date.now()): UsageLimitHit | null {
  if (!message) return null;
  const marker = CLAUDE_MARKER_RE.exec(message);
  if (marker) {
    const raw = Number(marker[1]);
    // Epoch seconds is the documented unit; a value large enough to only make sense as
    // milliseconds is accepted rather than parked ~50,000 years out.
    const epochMs = raw >= 1e12 ? raw : raw * 1_000;
    return settle(epochMs, now, 'claude-marker');
  }
  if (!LIMIT_PHRASE_RE.test(message)) return null;
  const cap = MONTHLY_CREDITS_RE.test(message) ? MAX_MONTHLY_USAGE_LIMIT_WAIT_MS : MAX_USAGE_LIMIT_WAIT_MS;

  const at = RESET_AT_RE.exec(message);
  if (at) {
    // A bare date, or `YYYY-MM-DD HH:MM` without a zone, is read in the host's local time — the
    // provider is talking to the person at this machine, and `Date.parse` would otherwise read the
    // space-separated form as UTC on some runtimes and local on others. A date with no time at all
    // needs the midnight spelled out for the same reason: the ECMAScript date-ONLY form is defined
    // as UTC, so `2026-08-03` alone would land up to a day away from the day the provider named.
    const stamp = at[1]!.includes('T') ? at[1]! : at[1]!.replace(' ', 'T');
    const parsed = Date.parse(stamp.includes('T') ? stamp : `${stamp}T00:00`);
    if (Number.isFinite(parsed)) return settle(parsed, now, 'timestamp', cap);
  }

  const dated = RESET_DATE_CLOCK_RE.exec(message);
  if (dated) {
    // A named day the parser cannot place is not a reason to guess the next clock instead.
    const parsed = parseDatedReset(dated, now);
    if (parsed === null || parsed - now > cap) return null;
    // Minute-truncated like the clock-only form: pad so the resume lands after the reset (#1081).
    // After the cap, so a weekly reset at the window's edge is not dropped for its padding.
    return settle(parsed + CLOCK_RESET_BUFFER_MS, now, 'clock', cap + CLOCK_RESET_BUFFER_MS);
  }

  const clock = RESET_CLOCK_RE.exec(message);
  if (clock) {
    const parsed = parseClockReset(clock, now);
    if (parsed !== null) return settle(parsed, now, 'clock');
  }

  const relative = RESET_IN_RE.exec(message);
  if (relative) {
    const unit = UNIT_MS[relative[2]!.toLowerCase()];
    if (unit !== undefined) return settle(now + Number(relative[1]) * unit, now, 'delay', cap);
  }
  const header = RETRY_AFTER_HEADER_RE.exec(message);
  if (header) return settle(now + Number(header[1]) * 1_000, now, 'delay', cap);

  return null;
}

/** A 12- or 24-hour clock as `{ hour, minute }`, or `null` when it is not a real time of day. */
function readClock(
  hourText: string | undefined,
  minuteText: string | undefined,
  meridiemText: string | undefined,
): { hour: number; minute: number } | null {
  const hourRaw = Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  const meridiem = meridiemText?.toLowerCase().replaceAll('.', '');
  if (!Number.isInteger(hourRaw) || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return null;
  }
  let hour = hourRaw;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === 'am') hour = hour === 12 ? 0 : hour;
    else if (meridiem === 'pm') hour = hour === 12 ? 12 : hour + 12;
    else return null;
  } else if (hour < 0 || hour > 23) {
    return null;
  }
  return { hour, minute };
}

function parseClockReset(match: RegExpExecArray, now: number): number | null {
  const clock = readClock(match[1], match[2], match[3] ?? match[4]);
  if (!clock) return null;
  const timeZone = match[5]?.trim();
  if (isValidTimeZone(timeZone)) return nextClockInTimeZone(clock.hour, clock.minute, timeZone, now);
  return nextLocalClock(clock.hour, clock.minute, now);
}

/** `Oct 24, 9am (TZ)`: this year's date in that zone (the host's without one), next year's when it
 *  already passed — a week-long window opened in late December resets in January. */
function parseDatedReset(match: RegExpExecArray, now: number): number | null {
  const month = MONTHS.indexOf(match[1]!.slice(0, 3).toLowerCase()) + 1;
  const day = Number(match[2]);
  const clock = readClock(match[3], match[4], match[5] ?? match[6]);
  if (month < 1 || !clock || day < 1 || day > 31) return null;
  const timeZone = match[7]?.trim();
  const zoned = isValidTimeZone(timeZone);
  const at = (year: number): number | null => {
    // `Date` rolls Feb 31 into March; a day the month does not have is not a reset instant.
    if (new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) return null;
    if (zoned) return zonedWallTimeToUtc(year, month, day, clock.hour, clock.minute, timeZone);
    return new Date(year, month - 1, day, clock.hour, clock.minute, 0, 0).getTime();
  };
  const year = zoned ? zonedParts(now, timeZone)?.year : new Date(now).getFullYear();
  if (year === undefined) return null;
  const candidate = at(year);
  if (candidate === null) return null;
  // A day ago or more is last year's date read as this year's; minutes ago is a limit that lifted.
  // A stale date rolled a year ahead fails `settle`'s cap and reads as unparsed.
  return now - candidate > 24 * 60 * 60_000 ? at(year + 1) : candidate;
}

/**
 * How far in the past a clock-only reset may read and still name the window that just lifted.
 * The prose is minute-truncated and the provider's clock is not ours, so a limit hit around the
 * reset reads seconds-to-minutes "ago" — rolling that to tomorrow parked the task a whole day.
 */
const CLOCK_JUST_LIFTED_MS = 60 * 60_000;

function nextLocalClock(hour: number, minute: number, now: number): number {
  const candidate = new Date(now);
  candidate.setHours(hour, minute, 0, 0);
  if (now - candidate.getTime() > CLOCK_JUST_LIFTED_MS) candidate.setDate(candidate.getDate() + 1);
  return candidate.getTime() + CLOCK_RESET_BUFFER_MS;
}

function nextClockInTimeZone(hour: number, minute: number, timeZone: string, now: number): number | null {
  const today = zonedParts(now, timeZone);
  if (!today) return null;
  let candidate = zonedWallTimeToUtc(today.year, today.month, today.day, hour, minute, timeZone);
  if (candidate === null) return null;
  if (now - candidate > CLOCK_JUST_LIFTED_MS) {
    const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
    candidate = zonedWallTimeToUtc(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth() + 1,
      tomorrow.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
  }
  return candidate === null ? null : candidate + CLOCK_RESET_BUFFER_MS;
}

/** Bound a candidate instant: past → now (the limit already lifted), absurd → not believed. */
function settle(
  epochMs: number,
  now: number,
  evidence: UsageLimitHit['evidence'],
  maxWaitMs = MAX_USAGE_LIMIT_WAIT_MS,
): UsageLimitHit | null {
  if (!Number.isFinite(epochMs)) return null;
  if (epochMs - now > maxWaitMs) return null;
  return { resetAt: new Date(Math.max(epochMs, now)), evidence };
}
