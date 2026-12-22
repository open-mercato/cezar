import { describe, expect, it } from 'vitest';
import { idleStatusOf, type IdleStatusInput } from './idle-status.ts';

const T = Date.parse('2026-12-22T12:00:00.000Z');
const base: IdleStatusInput = {
  inactive: false,
  pendingForYou: 0,
  followed: { waitingForHuman: 0, monitoring: 0, queued: 0, running: 0, unknown: 0 },
  candidates: [],
  routineUnreadable: false,
  noRunnableRoutine: false,
};
const of = (patch: Partial<IdleStatusInput>) => idleStatusOf({ ...base, ...patch });

describe('idleStatusOf (#3026)', () => {
  it('no schedule at all is event-driven, with no invented time', () => {
    expect(of({})).toEqual({ reason: 'event-driven', nextWake: { source: 'event-driven' }, followed: base.followed });
  });

  it('picks the earliest known scheduled evaluation and names its source', () => {
    const status = of({ candidates: [{ source: 'watch', at: T + 900_000 }, { source: 'job', at: T + 60_000 }, { source: 'goal-routine', at: T + 120_000 }] });
    expect(status.reason).toBe('scheduled');
    expect(status.nextWake).toEqual({ at: new Date(T + 60_000).toISOString(), source: 'job' });
  });

  it('a routine that fires on an event gives no time', () => {
    const status = of({ candidates: [{ source: 'goal-routine' }] });
    expect(status.reason).toBe('event-driven');
    expect(status.nextWake).toEqual({ source: 'event-driven' });
  });

  it('an unreadable routine with nothing else known is unknown, never event-driven', () => {
    const status = of({ routineUnreadable: true });
    expect(status.reason).toBe('unknown');
    expect(status.nextWake).toEqual({ source: 'unknown' });
  });

  it('keeps waiting for a human, monitoring and queued apart, most blocking first', () => {
    const status = of({
      followed: { waitingForHuman: 1, monitoring: 2, queued: 1, running: 0, unknown: 0 },
      candidates: [{ source: 'watch', at: T }],
    });
    expect(status.reason).toBe('waiting-for-you');
    expect(status.also).toEqual(['queued', 'monitoring', 'scheduled']);
  });

  it('monitoring alone is its own reason, not waiting-for-you', () => {
    expect(of({ followed: { ...base.followed, monitoring: 1 } }).reason).toBe('monitoring');
  });

  it('an open question counts as waiting for you', () => {
    expect(of({ pendingForYou: 1 }).reason).toBe('waiting-for-you');
  });

  it('a usage-limit hold wins and its reset is the next wake', () => {
    const status = of({ resumeAt: T + 3_600_000, candidates: [{ source: 'watch', at: T + 900_000 }] });
    expect(status.reason).toBe('usage-limit');
    expect(status.nextWake).toEqual({ at: new Date(T + 3_600_000).toISOString(), source: 'usage-limit-reset' });
  });

  it('a deactivated manager has no next wake', () => {
    const status = of({ inactive: true, candidates: [{ source: 'watch', at: T }] });
    expect(status.reason).toBe('deactivated');
    expect(status.nextWake).toEqual({ source: 'event-driven' });
  });

  it('goals with no enabled routine and no cadence are no-runnable-routine', () => {
    expect(of({ noRunnableRoutine: true }).reason).toBe('no-runnable-routine');
  });

  it('a followed task it cannot read is counted unknown and surfaced', () => {
    const status = of({ followed: { ...base.followed, unknown: 2 } });
    expect(status.reason).toBe('unknown');
    expect(status.followed.unknown).toBe(2);
    expect(of({ followed: { ...base.followed, unknown: 1, queued: 1 } }).also).toEqual(['unknown']);
  });
});
