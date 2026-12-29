import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';

/**
 * What the machine-wide worktree cap counts (spec 2026-12-04-machine-resource-caps): a live
 * session's tree, waiting ones included (owner decision); never an idle-closed session, a
 * parent parked on its own dispatch, or an in-place run.
 */
describe('activeWorktrees: the worktree cap’s count', () => {
  let root: string;
  let store: RunStore;
  let manager: RunManager;
  let semaphore: WorkspaceSemaphore;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-active-wt-'));
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(root, '.ai/cezar'));
    semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 0 } });
    manager = new RunManager(store, root, { semaphore });
  });

  afterEach(() => {
    manager.dispose();
    store.flush();
    rmSync(root, { recursive: true, force: true });
  });

  type Internals = { active: Map<string, unknown>; starting: Set<string>; unitParents: Set<string>; activeWorktrees(): number };
  const internals = (): Internals => manager as unknown as Internals;
  /** A run with a live session in this manager's books. */
  const live = (patch: Parameters<RunStore['updateRun']>[1]): string => {
    const { id } = store.createRun({ title: 't', workflow: 'quick-task', task: 'x', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    store.updateRun(id, patch);
    internals().active.set(id, { cancelled: false, autosaveExcludedPaths: new Map() });
    return id;
  };

  it('counts a running and a waiting session', () => {
    live({ status: 'running' });
    live({ status: 'waiting' });
    expect(internals().activeWorktrees()).toBe(2);
    expect(semaphore.activeWorktrees()).toBe(2);
  });

  it('counts a run still starting, before its worktree lands', () => {
    const { id } = store.createRun({ title: 't', workflow: 'quick-task', task: 'x', steps: [{ id: 'work', name: 'Work', kind: 'agent' }] });
    internals().starting.add(id);
    expect(internals().activeWorktrees()).toBe(1);
  });

  it('does not count a session closed on inactivity', () => {
    const idle = live({ status: 'waiting' });
    store.updateRun(idle, { idleClosedAt: new Date().toISOString() });
    live({ status: 'waiting' });
    expect(internals().activeWorktrees()).toBe(1);
  });

  it('does not count a parent parked on its own dispatched children', () => {
    const parent = live({ status: 'running', activity: 'monitoring' });
    live({ status: 'running' });
    internals().unitParents.add(parent);
    expect(internals().activeWorktrees()).toBe(1);
    internals().unitParents.delete(parent);
    expect(internals().activeWorktrees()).toBe(2);
  });

  it('does not count an in-place run', () => {
    live({ status: 'running', worktree: false });
    expect(internals().activeWorktrees()).toBe(0);
  });
});
