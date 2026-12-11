import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore, type RunRecord } from '../runs/store.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/**
 * An accepted Continue used to leave the task reading `done` (or `review`, `failed`) for as long
 * as its session took to prepare: the lifecycle gate, re-materializing a reclaimed worktree,
 * cloning its dependencies, the agent lease. The cockpit showed "Sent — waiting for the session…"
 * under the message while every task list still said the task was finished. The record now says
 * `running` with `activity: 'starting'` from the moment the Continue is accepted.
 *
 * Driven dry through `scripts/mock-claude.mjs`.
 */
describe('an accepted Continue reads as starting at once', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  const savedEnv: Record<string, string | undefined> = {};
  const SINGLE_STEP: WorkflowDef = {
    name: 'quick-task',
    source: 'built-in',
    steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
  };

  beforeEach(async () => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-continue-starting-'));
    savedEnv.CEZ_DRY_RUN = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(() => {
    for (const record of store.listRuns()) manager.cancel(record.id);
    manager.dispose();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const waitFor = async (id: string, pred: (r: RunRecord | undefined) => boolean, ms = 20_000) => {
    const deadline = Date.now() + ms;
    while (!pred(store.getRun(id))) {
      if (Date.now() > deadline) throw new Error('condition not met in time');
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  it('flips a finished task to running/starting in the same tick the Continue is accepted', async () => {
    const first = manager.startRun(SINGLE_STEP, { task: 'mock:done finish first' });
    await waitFor(first.id, (r) => r?.status === 'done' && !manager.isActive(first.id));

    expect(manager.continueRun(first.id, { text: 'one more thing' })).toEqual({ ok: true });
    // No await between acceptance and this read: the record must already say so.
    expect(store.getRun(first.id)).toMatchObject({ status: 'running', activity: 'starting' });
    expect(store.getRun(first.id)?.finishedAt).toBeUndefined();

    // The session opens: the mark is gone, and the task settles as before.
    await waitFor(first.id, (r) => r?.activity === undefined);
    await waitFor(first.id, (r) => r?.status === 'done' || r?.status === 'review' || r?.status === 'waiting');
    expect(store.getRun(first.id)?.activity).toBeUndefined();
  }, 40_000);

  it('a restart while a Continue is starting fails it plainly instead of resuming on a generic prompt', async () => {
    const first = manager.startRun(SINGLE_STEP, { task: 'mock:done finish first' });
    await waitFor(first.id, (r) => r?.status === 'done' && !manager.isActive(first.id));
    manager.dispose();

    // What the previous process left behind: the mark, and no process.
    store.updateRun(first.id, { status: 'running', activity: 'starting', finishedAt: undefined });
    store.flush();
    const reopened = RunStore.open(join(repoRoot, '.ai/cezar'), { keepLive: true });
    store = reopened;
    manager = new RunManager(reopened, repoRoot);
    await manager.recover();

    const after = reopened.getRun(first.id);
    expect(after).toMatchObject({ status: 'failed', activity: undefined });
    expect(after?.error).toContain('send your message again');
    expect(manager.isActive(first.id)).toBe(false);
  }, 40_000);

  it('a dequeued (queued) continuation keeps queued until its session starts', async () => {
    const first = manager.startRun(SINGLE_STEP, { task: 'mock:done finish first' });
    await waitFor(first.id, (r) => r?.status === 'done' && !manager.isActive(first.id));
    // `deferForCapacity` is the queue path recovery and agent handoffs use.
    expect(manager.continueRun(first.id, { text: 'queued follow-up' }, true)).toEqual({ ok: true });
    expect(store.getRun(first.id)?.activity).not.toBe('starting');
    await waitFor(first.id, (r) => r?.status === 'done' || r?.status === 'review' || r?.status === 'waiting');
    expect(store.getRun(first.id)?.activity).toBeUndefined();
  }, 40_000);
});
