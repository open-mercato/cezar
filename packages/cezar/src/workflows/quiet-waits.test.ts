import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';

// Waits that end on nobody's answer settle `done` (spec 2026-11-04 § Revision 2026-12-18).
const workflow: WorkflowDef = {
  name: 'quick-task', source: 'built-in', steps: [{ id: 'task', name: 'Task', prompt: '{{task}}' }],
};
const DAY = 24 * 60 * 60_000;
const waitFor = async (predicate: () => boolean) => {
  await vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 15_000, interval: 25 });
};
let root: string;
let store: RunStore;
let manager: RunManager;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cez-quiet-waits-'));
  vi.stubEnv('CEZ_AUTO_NAMING', '0');
  vi.stubEnv('CEZ_DRY_RUN', '0');
  vi.stubEnv('CEZ_REVIEW_GATE', '0');
  vi.stubEnv('CEZ_CLAUDE_BIN', join(import.meta.dirname, '../../scripts/mock-claude.mjs'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
  writeFileSync(join(root, 'a.txt'), 'base\n');
  writeFileSync(join(root, '.gitignore'), '.ai/\n');
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base'], { cwd: root });
  store = RunStore.open(join(root, '.ai/cezar'));
  manager = new RunManager(store, root);
});

afterEach(async () => {
  for (const run of store.listRuns()) manager.cancel(run.id);
  await waitFor(() => store.listRuns().every((run) => !manager.isActive(run.id)));
  manager.dispose();
  store.flush();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

/** A continued run left waiting on a markerless turn, then closed by the inactivity timer. */
async function idleCloseContinued(input: { readOnly?: boolean; enforceReadOnly?: boolean }): Promise<string> {
  const id = manager.startRun(workflow, { task: 'mock:done review the PR', worktree: false, ...input }).id;
  await waitFor(() => store.getRun(id)?.status === 'done' && !manager.isActive(id));
  expect(manager.continueRun(id, { text: 're-review at the current head' }).ok).toBe(true);
  await waitFor(() => store.getRun(id)?.status === 'waiting');
  const live = (manager as unknown as { active: Map<string, { idleClosed?: boolean; session: { end: () => void } }> }).active.get(id)!;
  live.idleClosed = true;
  live.session.end();
  await waitFor(() => !manager.isActive(id));
  return id;
}

describe('quiet waits at the idle close', () => {
  it('a continued read-only review that asked nothing settles done, history kept', async () => {
    const id = await idleCloseContinued({ readOnly: true, enforceReadOnly: true });
    const run = store.getRun(id)!;
    expect(run.status).toBe('done');
    expect(run.quietSettledAt).toBeDefined();
    expect(run.idleClosedAt).toBeUndefined();
    expect(run.steps.length).toBeGreaterThanOrEqual(2);
    expect(run.steps.every((step) => step.status !== 'waiting' && step.status !== 'running')).toBe(true);
    expect(store.readEvents(id).some((event) => event.type === 'lifecycle' && String(event.message).startsWith('settled — the read-only task'))).toBe(true);
    // Still reopens: a message continues it.
    expect(manager.continueRun(id, { text: 'one more look' }).ok).toBe(true);
    await waitFor(() => store.getRun(id)?.status === 'waiting');
    expect(store.getRun(id)?.quietSettledAt).toBeUndefined();
  }, 30_000);

  it('a writable markerless wait keeps its idle park (guard)', async () => {
    const id = await idleCloseContinued({});
    expect(store.getRun(id)).toMatchObject({ status: 'waiting' });
    expect(store.getRun(id)?.idleClosedAt).toBeDefined();
    expect(store.getRun(id)?.quietSettledAt).toBeUndefined();
  }, 30_000);
});

describe('quiet waits across a restart', () => {
  /** A persisted idle park, as an earlier cezar left it. */
  const idlePark = (target: RunStore, opts: { since: number; readOnly?: boolean; ask?: boolean; prEndedAt?: number }) => {
    const run = target.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [{ id: 'task', name: 'Task', kind: 'agent' }] });
    target.updateStep(run.id, 'task', { status: 'waiting', sessionId: 'session-1' });
    target.updateRun(run.id, { status: 'running', ...(opts.readOnly ? { readOnly: true, enforceReadOnly: true } : {}) });
    if (opts.ask) {
      target.recordTaskAsk(run.id, { requestId: 'q1', askedAt: new Date(opts.since).toISOString(), questions: [{ header: 'Pick', question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] });
    }
    target.updateRun(run.id, { status: 'waiting', ...(opts.ask ? { askParked: true } : {}) });
    target.updateRun(run.id, { waitingSince: new Date(opts.since).toISOString(), idleClosedAt: new Date(opts.since + 15 * 60_000).toISOString() });
    if (opts.prEndedAt !== undefined) target.updateRun(run.id, { prEnded: { number: 12, state: 'merged', at: new Date(opts.prEndedAt).toISOString() } });
    return run.id;
  };

  it('settles idle parks that wait on nobody, keeps open questions and recent waits', async () => {
    const now = Date.now();
    const stale = idlePark(store, { since: now - 8 * DAY });
    const recent = idlePark(store, { since: now - DAY });
    const readOnly = idlePark(store, { since: now - DAY, readOnly: true });
    const merged = idlePark(store, { since: now - DAY, prEndedAt: now - 60_000 });
    const asking = idlePark(store, { since: now - 30 * DAY, ask: true, prEndedAt: now - 60_000 });
    // A parent whose dispatched child is still out waits on that child's report.
    const parent = idlePark(store, { since: now - 30 * DAY, readOnly: true });
    const child = store.createRun({ title: 'c', workflow: 'quick-task', task: 'c', steps: [{ id: 'task', name: 'Task', kind: 'agent' }] });
    store.updateRun(child.id, { status: 'waiting', dispatch: { parentRunId: parent, rootRunId: parent } });
    store.flush();
    const copy = mkdtempSync(join(tmpdir(), 'cez-quiet-waits-restart-'));
    execFileSync('git', ['init', '-q'], { cwd: copy });
    cpSync(join(root, '.ai'), join(copy, '.ai'), { recursive: true });
    const recovered = RunStore.open(join(copy, '.ai/cezar'), { keepLive: true });
    const recovery = new RunManager(recovered, copy, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }) });
    try {
      await recovery.recover();
      for (const id of [stale, readOnly, merged]) {
        expect(recovered.getRun(id)).toMatchObject({ status: 'done', completionReason: 'completed' });
        expect(recovered.getRun(id)?.quietSettledAt).toBeDefined();
        expect(recovered.getRun(id)?.steps[0]?.status).toBe('done');
      }
      for (const id of [recent, asking, parent]) {
        expect(recovered.getRun(id)?.status).toBe('waiting');
        expect(recovered.getRun(id)?.idleClosedAt).toBeDefined();
      }
      expect(recovered.getRun(asking)?.asks?.[0]?.closed).toBeUndefined();
    } finally {
      recovery.dispose();
      recovered.flush();
      rmSync(copy, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 30_000);
});
