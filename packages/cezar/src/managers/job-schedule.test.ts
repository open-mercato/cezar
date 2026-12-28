import { describe, expect, it } from 'vitest';
import type { ManagerJob } from '@open-mercato/cezar-contract';

import { jobScheduleIssue, scheduledJobBase, scheduledJobDueAt, scheduledJobRunsBetween, stampScheduledSince } from './job-schedule.ts';

const at = (iso: string) => Date.parse(iso);
const job = (extra: Partial<ManagerJob> = {}): ManagerJob => ({
  id: 'j1', name: 'Morning check', prompt: 'Look at the queue', everyMinutes: 1440,
  schedules: [{ type: 'daily', hour: 9, minute: 0 }], enabled: true, ...extra,
});
const manager = { createdAt: '2027-01-01T00:00:00Z' };

describe('scheduled manager jobs (spec 2026-12-15-cron-schedules)', () => {
  it('a new 09:00 job added at 10:00 waits for tomorrow instead of catching up', () => {
    const added = job({ scheduledSince: '2027-01-04T10:00:00Z' });
    const now = at('2027-01-04T10:00:05Z');
    expect(scheduledJobDueAt(added, scheduledJobBase(added, manager), now, 'UTC')).toBe(at('2027-01-05T09:00:00Z'));
  });

  it('an interval job switched to a schedule counts from the switch, not its last run', () => {
    const switched = job({ lastRunAt: '2027-01-04T08:00:00Z', scheduledSince: '2027-01-04T10:00:00Z' });
    expect(scheduledJobBase(switched, manager)).toBe(at('2027-01-04T10:00:00Z'));
  });

  it('a job saved before scheduledSince existed falls back to its last run, else the manager’s creation', () => {
    expect(scheduledJobBase(job({ lastRunAt: '2027-01-03T09:00:00Z' }), manager)).toBe(at('2027-01-03T09:00:00Z'));
    expect(scheduledJobBase(job(), manager)).toBe(at(manager.createdAt));
  });

  it('floors at a reactivation, so nothing missed while inactive fires at once', () => {
    const base = scheduledJobBase(job({ lastRunAt: '2027-01-01T09:00:00Z' }), { ...manager, activeSince: '2027-01-10T12:00:00Z' });
    expect(base).toBe(at('2027-01-10T12:00:00Z'));
    expect(scheduledJobDueAt(job(), base, at('2027-01-10T12:00:01Z'), 'UTC')).toBe(at('2027-01-11T09:00:00Z'));
  });

  it('an occurrence missed by less than a day catches up; an older one skips to the next', () => {
    const base = at('2027-01-04T08:00:00Z');
    expect(scheduledJobDueAt(job(), base, at('2027-01-04T20:00:00Z'), 'UTC')).toBe(at('2027-01-04T09:00:00Z'));
    expect(scheduledJobDueAt(job(), base, at('2027-01-05T09:30:00Z'), 'UTC')).toBe(at('2027-01-06T09:00:00Z'));
    expect(scheduledJobDueAt(job(), base, at('2027-01-06T09:01:00Z'), 'UTC')).toBe(at('2027-01-06T09:00:00Z'));
  });

  it('counts the runs skipped while inactive, in the job’s zone', () => {
    const tokyo = job({ timeZone: 'Asia/Tokyo' });
    // 09:00 in Tokyo is 00:00 UTC: three of them between 3 and 6 January UTC.
    expect(scheduledJobRunsBetween(tokyo, at('2027-01-03T12:00:00Z'), at('2027-01-06T12:00:00Z'), 'UTC')).toBe(3);
    expect(scheduledJobRunsBetween({ ...tokyo, scheduledSince: '2027-01-05T00:00:00Z' }, at('2027-01-03T12:00:00Z'), at('2027-01-06T12:00:00Z'), 'UTC')).toBe(1);
  });

  it('stamps scheduledSince when a schedule is new or changed, and keeps it otherwise', () => {
    const now = '2027-01-04T10:00:00Z';
    const saved = job({ scheduledSince: '2027-01-01T00:00:00Z' });
    expect(stampScheduledSince(job(), saved, now).scheduledSince).toBe('2027-01-01T00:00:00Z');
    expect(stampScheduledSince(job({ timeZone: 'Asia/Tokyo' }), saved, now).scheduledSince).toBe(now);
    expect(stampScheduledSince(job(), { ...saved, schedules: undefined }, now).scheduledSince).toBe(now);
    expect(stampScheduledSince(job({ schedules: undefined, scheduledSince: now }), saved, now)).not.toHaveProperty('scheduledSince');
  });

  it('refuses a one-time run, a bad zone and a schedule that is too frequent in its zone', () => {
    expect(jobScheduleIssue(job({ schedules: [{ type: 'once', date: '2027-02-01', hour: 9, minute: 0 }] }))).toContain('repeats');
    expect(jobScheduleIssue(job({ timeZone: 'Mars/Olympus' }))).toContain('unknown time zone');
    const close = job({ schedules: [{ type: 'cron', expr: '58 1 * * *' }, { type: 'cron', expr: '0 3 * * *' }] });
    expect(jobScheduleIssue(close, 'UTC')).toBeNull();
    expect(jobScheduleIssue({ ...close, timeZone: 'Europe/Warsaw' })).toContain('every 5 minutes');
  });
});
