import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { RunManager } from './run.ts';

const AT = '2026-12-01T10:00:00.000Z';

/** "Mark as done" (#2053): an idle-closed run settles like Finish; nothing else takes it. */
describe('RunManager.markDone', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-markdone-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });
  afterEach(() => {
    manager.dispose();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const idleClosed = (extra: Record<string, unknown> = {}): string => {
    const record = store.createRun({
      title: 't',
      workflow: 'quick-task',
      task: 't',
      steps: [{ id: 'task', name: 'Task', kind: 'agent' }],
    } as never);
    store.updateRun(record.id, { status: 'running' });
    store.updateStep(record.id, 'task', { status: 'failed', error: 'idle', finishedAt: AT });
    store.updateRun(record.id, { status: 'failed', error: 'idle', finishedAt: AT, idleClosedAt: AT, ...extra });
    return record.id;
  };

  it('settles an idle-closed run as done/accepted and rewrites the closing step', async () => {
    const id = idleClosed();
    expect(await manager.markDone(id)).toBe(true);
    const run = store.getRun(id)!;
    expect(run).toMatchObject({ status: 'done', completionReason: 'accepted', idleClosedAt: undefined, error: undefined });
    expect(run.steps[0]).toMatchObject({ status: 'done', error: undefined });
    expect(run.seenAt).toBeDefined();
  });

  it('refuses a run that is not idle-closed, and a second press', async () => {
    const plain = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] } as never);
    store.updateRun(plain.id, { status: 'running' });
    store.updateRun(plain.id, { status: 'failed', error: 'boom', finishedAt: AT });
    expect(await manager.markDone(plain.id)).toBe(false);
    expect(store.getRun(plain.id)?.status).toBe('failed');

    const asking = idleClosed({ awaitingAnswerSince: AT });
    expect(await manager.markDone(asking)).toBe(false);

    const id = idleClosed();
    expect(await manager.markDone(id)).toBe(true);
    expect(await manager.markDone(id)).toBe(false);
    expect(await manager.markDone('missing')).toBe(false);
  });
});
