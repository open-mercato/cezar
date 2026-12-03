import { describe, expect, it } from 'vitest';
import { activeMsFromEvents, forecastRun } from './forecast.ts';

type R = Parameters<typeof forecastRun>[0][number];

const run = (over: Partial<R> & { tokens?: number; minutes?: number } = {}): R => {
  const { tokens = 1000, minutes = 10, ...rest } = over;
  return {
    id: String(Math.random()),
    status: 'review',
    workflow: 'quick-task',
    task: 'x'.repeat(100),
    steps: [],
    startedAt: '2026-11-01T10:00:00.000Z',
    finishedAt: new Date(Date.parse('2026-11-01T10:00:00.000Z') + minutes * 60_000).toISOString(),
    tokensUsed: tokens,
    runner: 'claude',
    ...rest,
  } as R;
};

describe('forecastRun (spec 2026-11-30-run-forecast)', () => {
  it('is unavailable with an empty history', () => {
    expect(forecastRun([], {})).toEqual({ available: false });
  });

  it('is unavailable below the minimum sample count', () => {
    expect(forecastRun([run(), run()], {})).toEqual({ available: false });
  });

  it('reports the quartiles of tokens and duration', () => {
    const f = forecastRun([run({ tokens: 100, minutes: 1 }), run({ tokens: 200, minutes: 2 }), run({ tokens: 300, minutes: 3 })], {
      runner: 'claude',
    });
    expect(f).toMatchObject({ available: true, basis: 'source-runner', samples: 3, tokens: { p25: 150, median: 200, p75: 250 } });
    if (f.available) expect(f.durationMs.median).toBe(120_000);
  });

  it('ignores failed, cancelled, running and zero-token runs', () => {
    const history = [run(), run(), run({ status: 'failed' }), run({ status: 'cancelled' }), run({ status: 'running' }), run({ tokens: 0 })];
    expect(forecastRun(history, {})).toEqual({ available: false });
  });

  it('prefers the tightest tier that has enough samples', () => {
    const codex = [1, 2, 3].map(() => run({ runner: 'codex', tokens: 9000 }));
    const claude = [1, 2, 3].map(() => run({ runner: 'claude', model: 'opus', tokens: 500 }));
    expect(forecastRun([...codex, ...claude], { runner: 'claude', model: 'opus' })).toMatchObject({ basis: 'source-runner-model', tokens: { median: 500 } });
    expect(forecastRun([...codex, ...claude], { runner: 'codex' })).toMatchObject({ basis: 'source-runner', tokens: { median: 9000 } });
  });

  it('falls back to the whole project when the source has no history', () => {
    const history = [1, 2, 3].map(() => run({ workflow: 'review-pr' }));
    expect(forecastRun(history, { source: 'workflow', ref: 'feature', runner: 'pi' })).toMatchObject({ basis: 'project' });
  });

  it('matches a skill run by its one-step inline chain', () => {
    const skill = [1, 2, 3].map(() =>
      run({ workflow: '(planned)', steps: [{ id: 'task', name: 'om-fix', kind: 'agent' }] as R['steps'], tokens: 42 }),
    );
    expect(forecastRun([...skill, run(), run(), run()], { source: 'skill', ref: 'om-fix' })).toMatchObject({ basis: 'source', tokens: { median: 42 } });
  });

  it('weighs prompts of similar length first', () => {
    const short = Array.from({ length: 30 }, () => run({ task: 'x'.repeat(50), tokens: 100 }));
    const long = Array.from({ length: 20 }, () => run({ task: 'x'.repeat(20_000), tokens: 99_000 }));
    expect(forecastRun([...short, ...long], { chars: 20_000 })).toMatchObject({ samples: 30 });
    const f = forecastRun([...short, ...long], { chars: 20_000 });
    if (f.available) expect(f.tokens.median).toBe(99_000);
  });

  it('includes cost only when enough samples reported one', () => {
    expect(forecastRun([run({ costUsd: 1 }), run(), run()], {})).not.toHaveProperty('costUsd');
    expect(forecastRun([run({ costUsd: 1 }), run({ costUsd: 2 }), run({ costUsd: 3 })], {})).toMatchObject({ costUsd: { median: 2 } });
  });

  it('counts an interactive turn parked on the user, timed to waitingSince', () => {
    const parked = [1, 2, 3].map(() =>
      run({ status: 'waiting', finishedAt: undefined, waitingSince: '2026-11-01T10:04:00.000Z' }),
    );
    const f = forecastRun(parked, {});
    expect(f).toMatchObject({ available: true, samples: 3 });
    if (f.available) expect(f.durationMs.median).toBe(240_000);
    expect(forecastRun([1, 2, 3].map(() => run({ status: 'waiting', waitingSince: undefined })), {})).toEqual({ available: false });
  });

  it('times a sample by the agent working time when the log has it', () => {
    const history = [run({ id: 'a', minutes: 60 }), run({ id: 'b', minutes: 60 }), run({ id: 'c', minutes: 60 })];
    const f = forecastRun(history, {}, (id) => (id === 'c' ? undefined : 120_000));
    // Two runs answer from their logs (2 min); the third keeps its wall clock (60 min).
    if (f.available) expect(f.durationMs.median).toBe(120_000);
  });

});
describe('activeMsFromEvents', () => {
  const t = (s: number) => new Date(Date.UTC(2026, 10, 1, 10, 0, s)).toISOString();
  it('sums closed turns and skips the human gap between them', () => {
    expect(
      activeMsFromEvents([
        { type: 'turn.started', ts: t(0) },
        { type: 'turn.completed', ts: t(10) },
        { type: 'user.message', ts: t(40) },
        { type: 'turn.started', ts: t(50) },
        { type: 'turn.failed', ts: t(55) },
      ]),
    ).toBe(15_000);
  });
  it('is undefined without a closed turn', () => {
    expect(activeMsFromEvents([])).toBeUndefined();
    expect(activeMsFromEvents([{ type: 'turn.started', ts: t(0) }])).toBeUndefined();
  });

  it('counts overlapping and interleaved turns once', () => {
    expect(
      activeMsFromEvents([
        { type: 'turn.started', turnId: 'a', stepId: 's1', ts: t(0) },
        { type: 'turn.started', turnId: 'b', stepId: 's2', ts: t(5) },
        { type: 'turn.completed', turnId: 'a', stepId: 's1', ts: t(10) },
        { type: 'turn.completed', turnId: 'b', stepId: 's2', ts: t(20) },
      ]),
    ).toBe(20_000);
    // A repeated start of the same turn keeps the first instant.
    expect(
      activeMsFromEvents([
        { type: 'turn.started', turnId: 'a', ts: t(0) },
        { type: 'turn.started', turnId: 'a', ts: t(8) },
        { type: 'turn.completed', turnId: 'a', ts: t(10) },
      ]),
    ).toBe(10_000);
  });
});

describe('forecastRun tiers and recency', () => {
  it('never claims an agent-and-model basis without an agent in the query', () => {
    const noRunner = [1, 2, 3].map(() => run({ runner: undefined, model: 'opus' }));
    expect(forecastRun(noRunner, { model: 'opus' })).toMatchObject({ basis: 'source' });
  });

  it('prefers the newest runs when there are more than it keeps', () => {
    const old = Array.from({ length: 30 }, () => run({ tokens: 1, finishedAt: '2026-01-01T10:10:00.000Z', startedAt: '2026-01-01T10:00:00.000Z' }));
    const recent = Array.from({ length: 30 }, () => run({ tokens: 2 }));
    expect(forecastRun([...old, ...recent], {})).toMatchObject({ samples: 30, tokens: { median: 2 } });
  });
});
