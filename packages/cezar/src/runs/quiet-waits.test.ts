import { describe, expect, it } from 'vitest';

import { taskEventOf, taskAttention } from '../managers/snapshot.ts';
import { QUIET_WAIT_SETTLE_MS, quietWaitSettle } from './quiet-waits.ts';
import type { RunRecord } from './store.ts';

const NOW = Date.parse('2026-12-18T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const park = (extra: Partial<RunRecord> = {}): RunRecord => ({
  id: 'r1', title: 't', workflow: 'quick-task', task: 't', createdAt: iso(NOW - 10 * QUIET_WAIT_SETTLE_MS),
  status: 'waiting', steps: [], waitingSince: iso(NOW - 60 * 60_000), idleClosedAt: iso(NOW - 45 * 60_000),
  ...extra,
} as RunRecord);

describe('quietWaitSettle', () => {
  it('settles a read-only idle park at once, a writable one only after the quiet period', () => {
    expect(quietWaitSettle(park({ enforceReadOnly: true }), NOW)).toBe('read-only');
    expect(quietWaitSettle(park(), NOW)).toBeUndefined();
    expect(quietWaitSettle(park({ waitingSince: iso(NOW - QUIET_WAIT_SETTLE_MS) }), NOW)).toBe('quiet');
  });

  it('settles when its own PR ended after the wait began, not before', () => {
    expect(quietWaitSettle(park({ prEnded: { number: 3, state: 'merged', at: iso(NOW - 60_000) } }), NOW)).toBe('pr-ended');
    expect(quietWaitSettle(park({ prEnded: { number: 3, state: 'closed', at: iso(NOW - 2 * 60 * 60_000) } }), NOW)).toBeUndefined();
  });

  it('never settles a live wait, a child, or a wait on the user', () => {
    const old = { waitingSince: iso(NOW - 2 * QUIET_WAIT_SETTLE_MS), enforceReadOnly: true as const };
    const ask = { requestId: 'q1', askedAt: iso(NOW - 2 * QUIET_WAIT_SETTLE_MS), questions: [{ header: 'Pick', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] };
    expect(quietWaitSettle(park({ ...old, idleClosedAt: undefined }), NOW)).toBeUndefined();
    expect(quietWaitSettle(park({ ...old, dispatch: { parentRunId: 'p', rootRunId: 'p' } } as Partial<RunRecord>), NOW)).toBeUndefined();
    expect(quietWaitSettle(park({ ...old, askParked: true, asks: [ask] }), NOW)).toBeUndefined();
    expect(quietWaitSettle(park({ ...old, asks: [ask] }), NOW)).toBeUndefined();
    expect(quietWaitSettle(park({ ...old, stalledAt: iso(NOW) }), NOW)).toBeUndefined();
    expect(quietWaitSettle(park({ ...old, parked: { kind: 'auth' } } as Partial<RunRecord>), NOW)).toBeUndefined();
    // A park whose question was answered after it began waits on nobody.
    const answered = { ...ask, closed: { reason: 'answered' as const, at: iso(NOW - QUIET_WAIT_SETTLE_MS) } };
    expect(quietWaitSettle(park({ ...old, askParked: true, asks: [answered] }), NOW)).toBe('read-only');
  });
});

describe('a quiet settle is not news to managers', () => {
  const done = (extra: Partial<RunRecord> = {}) => park({ status: 'done', finishedAt: iso(NOW - 60_000), idleClosedAt: undefined, waitingSince: undefined, ...extra });

  it('posts no follow event and no attention item', () => {
    expect(taskEventOf('p', done({ quietSettledAt: iso(NOW - 60_000) }))).toBeUndefined();
    expect(taskAttention('p', [done({ quietSettledAt: iso(NOW - 60_000) })], NOW)).toEqual([]);
    expect(taskEventOf('p', done())?.state).toBe('done');
  });
});
