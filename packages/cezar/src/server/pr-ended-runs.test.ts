import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deriveTaskState, type TaskAskRecord } from '@open-mercato/cezar-contract';

import { RunStore } from '../runs/store.ts';
import { stampEndedPr } from './pr-ended-runs.ts';

const ask = (requestId: string, askedAt: string): TaskAskRecord => ({
  requestId,
  askedAt,
  questions: [{ header: 'Merge', question: 'Merge it?', options: [{ label: 'Yes' }, { label: 'No' }] }],
});

describe('stampEndedPr', () => {
  let root: string;
  let store: RunStore;
  // After the store's own `waitingSince` stamps (real clock).
  const NOW = Date.now() + 60_000;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-pr-ended-'));
    mkdirSync(join(root, '.ai', 'cezar'), { recursive: true });
    store = RunStore.open(join(root, '.ai', 'cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(root, { recursive: true, force: true });
  });

  /** A task parked on its question, 49 days ago, with PR #17 as its own. */
  const waitingOnPr = (pr: number) => {
    const run = store.createRun({ title: 'Shepherd #17', workflow: 'w', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'waiting', pullRequestUrl: `https://github.com/o/r/pull/${pr}` });
    store.recordTaskAsk(run.id, ask('q1', '2026-10-14T10:00:00.000Z'));
    return run.id;
  };

  it('marks the task done and expires its stale open question', () => {
    const id = waitingOnPr(17);
    expect(deriveTaskState(store.getRun(id)!)).toBe('waiting_on_you');

    const stamped = stampEndedPr([{ id: 'p', root, store }], root, 17, 'merged', () => NOW);

    expect(stamped.map((entry) => entry.run.id)).toEqual([id]);
    const run = store.getRun(id)!;
    expect(run.prEnded).toEqual({ number: 17, state: 'merged', at: new Date(NOW).toISOString() });
    expect(deriveTaskState(run)).toBe('done');
    expect(run.asks?.[0]?.closed).toMatchObject({ reason: 'expired', detail: 'PR #17 merged' });
  });

  it('leaves other PRs, other repos and a second read of the same end alone', () => {
    const other = waitingOnPr(16);
    expect(stampEndedPr([{ id: 'p', root, store }], join(root, 'elsewhere'), 16, 'merged', () => NOW)).toEqual([]);
    expect(stampEndedPr([{ id: 'p', root, store }], root, 99, 'merged', () => NOW)).toEqual([]);
    expect(store.getRun(other)!.asks?.[0]?.closed).toBeUndefined();

    stampEndedPr([{ id: 'p', root, store }], root, 16, 'merged', () => NOW);
    // A question asked after the merge is the task's real wait: a later read must not expire it.
    store.recordTaskAsk(other, ask('q2', new Date(NOW + 30_000).toISOString()));
    expect(stampEndedPr([{ id: 'p', root, store }], root, 16, 'merged', () => NOW + 120_000)).toEqual([]);
    expect(store.getRun(other)!.asks?.find((entry) => entry.requestId === 'q2')?.closed).toBeUndefined();
  });

  it('stamps a running task without expiring anything', () => {
    const run = store.createRun({ title: 'r', workflow: 'w', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'running', pullRequestUrl: 'https://github.com/o/r/pull/12' });
    stampEndedPr([{ id: 'p', root, store }], root, 12, 'closed', () => NOW);
    expect(store.getRun(run.id)!.prEnded?.state).toBe('closed');
    expect(deriveTaskState(store.getRun(run.id)!)).toBe('in_progress');
  });
});
