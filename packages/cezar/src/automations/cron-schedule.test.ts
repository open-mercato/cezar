import { Cron } from 'croner';
import { describe, expect, it } from 'vitest';
import {
  automationSchedulesSchema,
  cronOf,
  describeCron,
  nextOccurrence,
  occurrencesBetween,
  parseCronExpression,
  scheduleFromCron,
  scheduleLabel,
  scheduleOccurrencesBetween,
  scheduleSentence,
  scheduleTimingIssue,
  scheduleZoneOf,
  type AutomationSchedule,
  type CronFields,
} from '@open-mercato/cezar-contract';

// Spec 2026-12-15-cron-schedules: our own five-field parser, checked against croner as the oracle.

const cron = (expr: string): AutomationSchedule => ({ type: 'cron', expr });
const fields = (expr: string): CronFields => {
  const parsed = parseCronExpression(expr);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.cron;
};
const iso = (ms: number) => new Date(ms).toISOString();

function ours(expr: string, timeZone: string, from: number, count: number): string[] {
  return occurrencesBetween(cron(expr), from + 1, from + 9 * 366 * 86_400_000, timeZone, count).map(iso);
}
function oracle(expr: string, timeZone: string, from: number, count: number): string[] {
  // Our walk is bounded at nine years; compare only what falls inside it.
  return new Cron(expr, { timezone: timeZone }).nextRuns(count, new Date(from))
    .filter((date) => date.getTime() < from + 9 * 366 * 86_400_000).map((date) => date.toISOString());
}

describe('parseCronExpression', () => {
  it('reads every standard form', () => {
    expect(fields('*/15 9-17 * * 1-5')).toMatchObject({ minutes: [0, 15, 30, 45], hours: [9, 10, 11, 12, 13, 14, 15, 16, 17], weekdays: [1, 2, 3, 4, 5], daysStar: true, weekdaysStar: false });
    expect(fields('0 9 1,15 JAN,jul *')).toMatchObject({ days: [1, 15], months: [1, 7] });
    expect(fields('0 0 * * 7').weekdays).toEqual([0]);
    expect(fields('0 0 * * SUN,sat').weekdays).toEqual([0, 6]);
    expect(fields('@monthly').expr).toBe('0 0 1 * *');
    expect(fields('  0   9  *  *  1-5 ').expr).toBe('0 9 * * 1-5');
  });

  it('reads L as the last day of the month, alone or in a list', () => {
    expect(fields('0 18 L * *')).toMatchObject({ lastDay: true, days: [], daysStar: false });
    expect(fields('0 9 1,15,L * *')).toMatchObject({ lastDay: true, days: [1, 15] });
  });

  it.each([
    ['0 9 * *', '4 fields'],
    ['0 0 9 * * *', 'seconds and years are not supported'],
    ['60 * * * *', 'minute "60": 60 is outside 0–59'],
    ['0 24 * * *', 'hour "24"'],
    ['0 9 * * 8', 'day-of-week "8"'],
    ['0 9 ? * MON', 'Quartz'],
    ['0 9 * * 5#3', 'Quartz'],
    ['H 9 * * *', 'Jenkins'],
    ['0 9 L * L', 'only allowed in day-of-month'],
    ['0 9 5-1 * *', 'runs backwards'],
    ['0 9 * * MON-', 'not a number'],
    ['@reboot', '@reboot'],
    ['', 'empty'],
  ])('refuses %j naming the reason', (expr, reason) => {
    const parsed = parseCronExpression(expr);
    expect(parsed.ok).toBe(false);
    expect(parsed.ok ? '' : parsed.error).toContain(reason);
  });
});

describe('next runs against croner', () => {
  const from = Date.UTC(2026, 11, 15, 10, 7);
  // Zones without DST, plus DST zones with hours kept clear of the switch (the DST rule is ours, pinned below).
  it.each([
    ['0 9 * * 1-5', 'Europe/Warsaw'],
    ['30 17 * * 2,4', 'America/New_York'],
    ['*/15 9-17 * * 1-5', 'Asia/Tokyo'],
    ['0 8-18/2 * * 1-5', 'Europe/London'],
    ['0 10 1,15 * *', 'Australia/Sydney'],
    ['0 7 1 1,4,7,10 *', 'UTC'],
    ['0 9 1 * 1', 'Europe/Warsaw'],
    ['0 22 * * 0,6', 'Asia/Kolkata'],
    ['5 4 * * SUN', 'America/Los_Angeles'],
    ['0 0 * * *', 'UTC'],
    ['*/5 * * * *', 'Asia/Kolkata'],
    ['0 12 29 2 *', 'Europe/Warsaw'],
    ['0 18 L * *', 'Europe/Warsaw'],
    ['0 9 L 2 *', 'UTC'],
    ['30 6 1,L * *', 'America/New_York'],
    ['0 12 L * 5', 'UTC'],
  ])('%s in %s', (expr, zone) => {
    expect(ours(expr, zone, from, 12)).toEqual(oracle(expr, zone, from, 12));
  });

  it('agrees on a seeded sample of random expressions', () => {
    let seed = 20261215;
    const rand = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31; return seed % n; };
    const pick = (lo: number, hi: number, safe?: (v: number) => boolean) => {
      const kind = rand(4);
      if (kind === 0) return '*';
      const a = lo + rand(hi - lo + 1);
      if (safe && !safe(a)) return String(lo + ((a - lo + 5) % (hi - lo + 1)));
      if (kind === 1) return String(a);
      if (kind === 2) { const b = Math.min(hi, a + rand(4)); return `${a}-${b}`; }
      return `${a},${Math.min(hi, a + 1 + rand(3))}`;
    };
    for (let i = 0; i < 60; i += 1) {
      const minute = rand(3) === 0 ? `*/${[5, 10, 15, 20, 30][rand(5)]}` : String(rand(60));
      const hour = String(4 + rand(18)); // 04–21: clear of every DST switch
      const dom = rand(5) === 0 ? 'L' : pick(1, 28);
      const month = pick(1, 12);
      const dow = pick(0, 6);
      const expr = `${minute} ${hour} ${dom} ${month} ${dow}`;
      for (const zone of ['UTC', 'Europe/Warsaw', 'America/New_York']) {
        expect(ours(expr, zone, from, 8), `${expr} in ${zone}`).toEqual(oracle(expr, zone, from, 8));
      }
    }
  });
});

describe('the last day of the month', () => {
  const at = (expr: string, from: number, count: number) => ours(expr, 'UTC', from, count).map((value) => value.slice(0, 10));

  it('lands on 28 February, 29 in a leap year, and 30/31 otherwise', () => {
    expect(at('0 18 L * *', Date.UTC(2027, 0, 1), 4)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(at('0 18 L * *', Date.UTC(2028, 0, 1), 3)).toEqual(['2028-01-31', '2028-02-29', '2028-03-31']);
    expect(at('0 9 L 2 *', Date.UTC(2026, 11, 1), 4)).toEqual(['2027-02-28', '2028-02-29', '2029-02-28', '2030-02-28']);
  });

  it('matches croner across February in leap and common years', () => {
    for (const year of [2027, 2028, 2100]) {
      const from = Date.UTC(year, 0, 20);
      expect(ours('0 9 L * *', 'Europe/Warsaw', from, 3)).toEqual(oracle('0 9 L * *', 'Europe/Warsaw', from, 3));
      expect(ours('0 9 27,L 2 *', 'UTC', from, 2)).toEqual(oracle('0 9 27,L 2 *', 'UTC', from, 2));
    }
  });

  it('reads as a sentence', () => {
    expect(describeCron([fields('0 18 L * *')])).toBe('On the last day of every month at 18:00');
    expect(describeCron([fields('0 9 15,L * *')])).toBe('On the 15th and last day of every month at 09:00');
  });
});

describe('clock changes keep today\'s rule: one run per wall time', () => {
  const warsaw = 'Europe/Warsaw';
  it('fires a time in the spring-forward gap once, shifted', () => {
    const runs = occurrencesBetween(cron('30 2 * * *'), Date.UTC(2027, 2, 27, 12), Date.UTC(2027, 2, 29, 12), warsaw).map(iso);
    expect(runs).toEqual(['2027-03-28T00:30:00.000Z', '2027-03-29T00:30:00.000Z']);
  });
  it('fires the repeated fall-back hour once and an hourly schedule 23 or 24 times a day, never 25', () => {
    const spring = occurrencesBetween(cron('0 * * * *'), Date.UTC(2027, 2, 27, 23), Date.UTC(2027, 2, 28, 22), warsaw);
    const autumn = occurrencesBetween(cron('0 * * * *'), Date.UTC(2027, 9, 30, 22), Date.UTC(2027, 9, 31, 23), warsaw);
    expect(spring).toHaveLength(23);
    expect(new Set(autumn).size).toBe(autumn.length);
    expect(autumn).toHaveLength(24);
  });
  it('a minute list across the spring-forward gap fires each instant once, in order, and the limit counts instants', () => {
    // 02:00 and 02:30 do not exist on 28 March; they shift onto 01:00 and 01:30 CET.
    const day = [Date.UTC(2027, 2, 27, 23), Date.UTC(2027, 2, 28, 2)] as const;
    const runs = occurrencesBetween(cron('0,30 1,2,3 * * *'), day[0], day[1], warsaw).map(iso);
    expect(runs).toEqual(['2027-03-28T00:00:00.000Z', '2027-03-28T00:30:00.000Z', '2027-03-28T01:00:00.000Z', '2027-03-28T01:30:00.000Z']);
    expect(occurrencesBetween(cron('0,30 1,2,3 * * *'), day[0], day[1], warsaw, 3).map(iso)).toEqual(runs.slice(0, 3));
  });

  it('orders a shifted run across midnight before a later run on the previous wall date', () => {
    const runs = occurrencesBetween(cron('0,10,50 0,23 * * *'), Date.UTC(1985, 11, 31, 18), Date.UTC(1985, 11, 31, 19, 30), 'Asia/Kathmandu', 3);
    expect(runs.map(iso)).toEqual(['1985-12-31T18:15:00.000Z', '1985-12-31T18:20:00.000Z', '1985-12-31T18:25:00.000Z']);
  });
});

describe('the sentence', () => {
  it.each([
    [['0 9 * * 1-5'], 'Weekdays at 09:00'],
    [['0 9 * * *', '30 17 * * *'], 'Every day at 09:00 and 17:30'],
    [['0 6 * * 1'], 'Mondays at 06:00'],
    [['0 14 * * 2,4'], 'Tue, Thu at 14:00'],
    [['0 9 * * 1-7'], 'Every day at 09:00'],
    [['0 9-17 * * 1-5'], 'Every hour, 09:00–17:00 on weekdays'],
    [['*/15 * * * *'], 'Every 15 minutes'],
    [['0 8-18/2 * * 1-5'], 'Every 2 hours, 08:00–18:00 on weekdays'],
    [['0 */6 * * *'], 'Every 6 hours'],
    [['0 8 1 * *'], 'On the 1st of every month at 08:00'],
    [['0 7 1 1,4,7,10 *'], 'On the 1st of each quarter (Jan, Apr, Jul, Oct) at 07:00'],
    [['0 22 * * 0,6'], 'Weekends at 22:00'],
    [['0 9 1 * 1'], 'On the 1st of every month, or on Mondays at 09:00'],
  ])('%j → %s', (exprs, sentence) => {
    expect(describeCron(exprs.map(fields))).toBe(sentence);
  });

  it('scheduleSentence merges legacy shapes and cron into one line', () => {
    expect(scheduleSentence({ schedules: [{ type: 'daily', hour: 9 }, cron('30 17 * * *')] })).toBe('Every day at 09:00 and 17:30');
    expect(scheduleSentence({ schedule: { type: 'once', date: '2027-03-01', hour: 23 } })).toBe('once on 2027-03-01 at 23:00');
    expect(scheduleLabel(cron('0 18 L * *'))).toBe('On the last day of every month at 18:00');
  });
});

describe('storage shape', () => {
  it('writes the legacy shape when the expression fits one, cron otherwise', () => {
    expect(scheduleFromCron('0 9 * * 1-5')).toEqual({ schedule: { type: 'weekdays', hour: 9, minute: 0 } });
    expect(scheduleFromCron('@daily')).toEqual({ schedule: { type: 'daily', hour: 0, minute: 0 } });
    expect(scheduleFromCron('0 */4 * * *')).toEqual({ schedule: { type: 'hours', every: 4 } });
    expect(scheduleFromCron('0 9 * * 2,4')).toEqual({ schedule: { type: 'cron', expr: '0 9 * * 2,4' } });
    expect(scheduleFromCron('0  18 L * *')).toEqual({ schedule: { type: 'cron', expr: '0 18 L * *' } });
    expect(scheduleFromCron('0 9 * * 9')).toEqual({ error: expect.stringContaining('day-of-week') });
  });

  it('accepts a cron entry and refuses a bad expression at the schema', () => {
    expect(automationSchedulesSchema.safeParse([cron('0 9 L * *')]).success).toBe(true);
    const bad = automationSchedulesSchema.safeParse([cron('0 9 * *')]);
    expect(bad.success).toBe(false);
    expect(cronOf(cron('0 9 L * *'))).toBe('0 9 L * *');
  });

  it('a monthly cron finds its next run past the legacy nine-day window', () => {
    expect(iso(nextOccurrence(cron('0 12 29 2 *'), Date.UTC(2026, 11, 15), 'UTC')!)).toBe('2028-02-29T12:00:00.000Z');
    expect(nextOccurrence(cron('0 0 30 2 *'), Date.UTC(2026, 11, 15), 'UTC')).toBeNull();
  });

  it('unions schedules and drops coincident instants', () => {
    const runs = scheduleOccurrencesBetween({ schedules: [cron('0 9 * * 1-5'), { type: 'daily', hour: 9 }] }, Date.UTC(2027, 0, 4), Date.UTC(2027, 0, 6), 'UTC');
    expect(runs.map(iso)).toEqual(['2027-01-04T09:00:00.000Z', '2027-01-05T09:00:00.000Z']);
  });
});

describe('input timing rules', () => {
  it('refuses runs closer than five minutes, across the whole list too', () => {
    expect(scheduleTimingIssue({ schedules: [cron('* * * * *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('*/2 * * * *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [{ type: 'daily', hour: 9 }, cron('2 9 * * *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('*/5 * * * *')] })).toBeNull();
    expect(scheduleTimingIssue({ schedules: [{ type: 'daily', hour: 9 }, cron('30 17 * * *')] })).toBeNull();
  });
  it('finds a clash months away between a dense and a sparse schedule', () => {
    expect(scheduleTimingIssue({ schedules: [cron('*/5 * * * *'), cron('2 0 1 6 *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('*/10 * * * *'), cron('5 0 1 6 *')] })).toBeNull();
  });

  it('checks every kind of day, not a sample: 29 February, the first of a month and late in the year', () => {
    expect(scheduleTimingIssue({ schedules: [cron('* * 29 2 *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('*/5 * * * *'), cron('2 0 1 12 *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('*/5 * * * *'), cron('2 12 29 2 *')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('*/10 * * * *'), cron('5 12 L * *')] })).toBeNull();
  });
  it('catches runs that only meet across midnight', () => {
    expect(scheduleTimingIssue({ schedules: [cron('58 23 * * 1'), cron('1 0 * * 2')] })).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('58 23 * * 1'), cron('1 0 * * 3')] })).toBeNull();
    expect(scheduleTimingIssue({ schedules: [cron('58 23 L * *'), cron('1 0 1 * *')] })).toContain('every 5 minutes');
  });
  it('checks the zone\'s clock changes: 01:58 and 03:00 meet in Europe/Warsaw on spring-forward day', () => {
    const close = { schedules: [cron('58 1 * * *'), cron('0 3 * * *')] };
    expect(scheduleTimingIssue(close)).toBeNull();
    expect(scheduleTimingIssue(close, 'Europe/Warsaw')).toContain('every 5 minutes');
    expect(scheduleTimingIssue({ schedules: [cron('0 * * * *')] }, 'Europe/Warsaw')).toBeNull();
  });
  it('checks a sparse DST collision that first occurs years later', () => {
    const close = { schedules: [cron('58 1 31 3 *'), cron('0 3 31 3 *')] };
    expect(scheduleTimingIssue(close, 'UTC')).toBeNull();
    expect(scheduleTimingIssue(close, 'Europe/Warsaw', Date.UTC(2027, 0, 1))).toContain('every 5 minutes');
  });
  it('checks the following spring for a schedule saved in December', () => {
    const december = Date.UTC(2026, 11, 15);
    // On 28 March 2027 in Warsaw, 01:58 and 03:00 are two minutes apart.
    const acrossGap = { schedules: [cron('58 1 28 3 *'), cron('0 3 28 3 *')] };
    expect(scheduleTimingIssue(acrossGap, 'UTC', december)).toBeNull();
    expect(scheduleTimingIssue(acrossGap, 'Europe/Warsaw', december)).toContain('every 5 minutes');
    const closeOnTheClock = { schedules: [cron('58 2 28 3 *'), cron('0 3 28 3 *')] };
    expect(scheduleTimingIssue(closeOnTheClock, 'Europe/Warsaw', december)).toContain('every 5 minutes');
  });
  it('refuses a schedule that never runs, keeps leap days', () => {
    expect(scheduleTimingIssue({ schedules: [cron('0 0 30 2 *')] })).toContain('never runs');
    expect(scheduleTimingIssue({ schedules: [cron('0 12 29 2 *')] })).toBeNull();
    expect(scheduleTimingIssue({ schedules: [{ type: 'once', date: '2027-01-01' }] })).toBeNull();
  });
  it('uses a pinned zone only when it is a real one', () => {
    expect(scheduleZoneOf({ timeZone: 'Asia/Tokyo' }, 'UTC')).toBe('Asia/Tokyo');
    expect(scheduleZoneOf({ timeZone: 'Mars/Olympus' }, 'UTC')).toBe('UTC');
    expect(scheduleZoneOf({}, 'Europe/Warsaw')).toBe('Europe/Warsaw');
  });
});
