import { isValidTimeZone, localTimeZone, nextScheduleOccurrence, scheduleOccurrencesBetween, scheduleTimingIssue, scheduleZoneOf, type ManagerJob } from '@open-mercato/cezar-contract';

/**
 * A manager job on a wall-clock schedule (spec 2026-12-15-cron-schedules) instead of its
 * `everyMinutes` interval. `schedules` wins when present; `everyMinutes` stays stored so an older
 * cezar still reads the job.
 */

/** Like an automation, a job whose occurrence is older than a day skips to the next one. */
export const JOB_CATCH_UP_MS = 24 * 60 * 60_000;
/** A schedule with no future occurrence parks a year out rather than arming an endless timer. */
const NEVER_MS = 365 * 86_400_000;

export const jobIsScheduled = (job: Pick<ManagerJob, 'schedules'>): boolean => (job.schedules?.length ?? 0) > 0;

const msOf = (iso: string | undefined): number => (iso ? Date.parse(iso) || 0 : 0);

/**
 * Where a scheduled job counts from: its last run, but never before its schedule was set (a new
 * 09:00 job added at 10:00 waits for tomorrow) nor before the manager's reactivation. A job saved
 * before `scheduledSince` existed falls back to the manager's creation.
 */
export function scheduledJobBase(job: Pick<ManagerJob, 'lastRunAt' | 'scheduledSince'>, manager: { createdAt: string; activeSince?: string | undefined }): number {
  const since = job.scheduledSince ? msOf(job.scheduledSince) : job.lastRunAt ? 0 : msOf(manager.createdAt);
  return Math.max(msOf(job.lastRunAt), since, msOf(manager.activeSince));
}

/** Due times by (schedules, zone, base), shared by the engine and routine projections. */
const dueCache = new Map<string, { first: number | null; armed?: number }>();

/** The job's next occurrence after `baseMs` (`scheduledJobBase`), in its zone. */
export function scheduledJobDueAt(job: Pick<ManagerJob, 'schedules' | 'timeZone'>, baseMs: number, nowMs: number, fallbackZone: string): number {
  const zone = scheduleZoneOf(job, fallbackZone);
  const selection = { schedules: job.schedules ?? [] };
  const key = `${JSON.stringify(selection.schedules)}|${zone}|${baseMs}`;
  let due = dueCache.get(key);
  if (!due) {
    due = { first: nextScheduleOccurrence(selection, baseMs, zone) };
    if (dueCache.size >= 512) dueCache.delete(dueCache.keys().next().value!);
    dueCache.set(key, due);
  }
  if (due.first === null) return nowMs + NEVER_MS;
  if (nowMs - due.first <= JOB_CATCH_UP_MS) return due.first;
  // After skipping a stale occurrence, keep the replacement armed across ticks so it can fire.
  if (due.armed !== undefined && nowMs - due.armed <= JOB_CATCH_UP_MS) return due.armed;
  const thisMinute = Math.floor(nowMs / 60_000) * 60_000;
  const next = nextScheduleOccurrence(selection, thisMinute - 1, zone);
  if (next === null) return nowMs + NEVER_MS;
  due.armed = next;
  return next;
}

/** How many occurrences fell in `[fromMs, toMs)` — the "skipped while inactive" count. */
export function scheduledJobRunsBetween(job: Pick<ManagerJob, 'schedules' | 'timeZone' | 'scheduledSince'>, fromMs: number, toMs: number, fallbackZone: string): number {
  const start = job.scheduledSince ? Math.max(fromMs, msOf(job.scheduledSince) + 1) : fromMs;
  return scheduleOccurrencesBetween({ schedules: job.schedules ?? [] }, start, toMs, scheduleZoneOf(job, fallbackZone), 10_000).length;
}

/** The input-boundary check for a job's schedule and zone; `null` when it may be saved. */
export function jobScheduleIssue(job: Pick<ManagerJob, 'schedules' | 'timeZone'>, fallbackZone = localTimeZone()): string | null {
  if (job.timeZone !== undefined && !isValidTimeZone(job.timeZone)) return `unknown time zone "${job.timeZone}"; use an IANA name such as Europe/Warsaw`;
  if (!jobIsScheduled(job)) return null;
  if (job.schedules!.some((schedule) => schedule.type === 'once')) return 'a job repeats: a one-time schedule is not allowed';
  return scheduleTimingIssue({ schedules: job.schedules }, scheduleZoneOf(job, fallbackZone));
}

/**
 * `scheduledSince` for a saved job: kept while its schedule and zone stay the same, stamped `now`
 * when a schedule is new or changed (an interval job switched to one included), dropped without one.
 */
export function stampScheduledSince(job: ManagerJob, previous: ManagerJob | undefined, nowIso: string): ManagerJob {
  const { scheduledSince: _since, ...rest } = job;
  if (!jobIsScheduled(job)) return rest;
  const same = previous && jobIsScheduled(previous) && JSON.stringify(previous.schedules) === JSON.stringify(job.schedules) && previous.timeZone === job.timeZone;
  return { ...rest, scheduledSince: same && previous.scheduledSince ? previous.scheduledSince : nowIso };
}
