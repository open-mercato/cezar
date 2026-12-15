import { isValidTimeZone, nextScheduleOccurrence, scheduleOccurrencesBetween, scheduleTimingIssue, scheduleZoneOf, type ManagerJob } from '@open-mercato/cezar-contract';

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

/** The job's next occurrence after `baseMs` (its last run, floored at a reactivation), in its zone. */
export function scheduledJobDueAt(job: Pick<ManagerJob, 'schedules' | 'timeZone'>, baseMs: number, nowMs: number, fallbackZone: string): number {
  const zone = scheduleZoneOf(job, fallbackZone);
  const selection = { schedules: job.schedules ?? [] };
  const first = nextScheduleOccurrence(selection, baseMs, zone);
  if (first === null) return nowMs + NEVER_MS;
  if (nowMs - first <= JOB_CATCH_UP_MS) return first;
  return nextScheduleOccurrence(selection, nowMs, zone) ?? nowMs + NEVER_MS;
}

/** How many occurrences fell in `[fromMs, toMs)` — the "skipped while inactive" count. */
export function scheduledJobRunsBetween(job: Pick<ManagerJob, 'schedules' | 'timeZone'>, fromMs: number, toMs: number, fallbackZone: string): number {
  return scheduleOccurrencesBetween({ schedules: job.schedules ?? [] }, fromMs, toMs, scheduleZoneOf(job, fallbackZone), 10_000).length;
}

/** The input-boundary check for a job's schedule and zone; `null` when it may be saved. */
export function jobScheduleIssue(job: Pick<ManagerJob, 'schedules' | 'timeZone'>): string | null {
  if (job.timeZone !== undefined && !isValidTimeZone(job.timeZone)) return `unknown time zone "${job.timeZone}"; use an IANA name such as Europe/Warsaw`;
  if (!jobIsScheduled(job)) return null;
  if (job.schedules!.some((schedule) => schedule.type === 'once')) return 'a job repeats: a one-time schedule is not allowed';
  return scheduleTimingIssue({ schedules: job.schedules });
}
