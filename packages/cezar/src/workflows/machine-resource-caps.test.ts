import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import { RunManager } from './run.ts';
import type { WorkflowDef } from './types.ts';
// After run.ts: paths.ts first would load the workflow graph before its schemas exist.
import { heavySlotsDir } from '../workspace/heavy-slots.ts';

/**
 * Machine-wide caps (spec 2026-12-04-machine-resource-caps): live task worktrees and heavy runs
 * (check steps) are capped across every project; work beyond either cap waits, says why on the
 * task, and starts by itself when a slot frees.
 */

const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];
const settled = ['done', 'failed', 'cancelled', 'review'];

const SLOW: WorkflowDef = { name: 'slow', source: 'built-in', steps: [{ id: 'hold', command: 'node -e "setTimeout(()=>{},1500)"' }] };
const INSTANT: WorkflowDef = { name: 'instant', source: 'built-in', steps: [{ id: 'noop', command: 'node -e ""' }] };

async function waitFor(predicate: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('machine-wide worktree and heavy-run caps', () => {
  const roots: string[] = [];
  const managers: RunManager[] = [];
  const stores: RunStore[] = [];
  const offs: Array<() => void> = [];
  let savedDryRun: string | undefined;

  function project(semaphore: WorkspaceSemaphore): { store: RunStore; manager: RunManager } {
    const root = mkdtempSync(join(tmpdir(), 'cez-caps-'));
    roots.push(root);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    execFileSync('git', [...GIT_ID, 'commit', '--allow-empty', '-q', '-m', 'base'], { cwd: root });
    const store = RunStore.open(join(root, '.ai/cezar'));
    const manager = new RunManager(store, root, { semaphore });
    stores.push(store);
    managers.push(manager);
    return { store, manager };
  }

  beforeEach(() => {
    savedDryRun = process.env.CEZ_DRY_RUN;
    process.env.CEZ_DRY_RUN = '1';
  });

  afterEach(async () => {
    for (const [i, store] of stores.entries()) {
      for (const run of store.listRuns()) if (!settled.includes(run.status)) managers[i]?.cancel(run.id);
    }
    for (const store of stores) {
      await waitFor(() => store.listRuns().every((r) => settled.includes(r.status)), 'teardown').catch(() => undefined);
      store.flush();
    }
    for (const off of offs.splice(0)) off();
    for (const manager of managers.splice(0)) manager.dispose();
    stores.length = 0;
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
  });

  it('queues a start while the machine already holds maxActiveWorktrees live worktrees, then starts it when one frees', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 2 } });
    // Another project holds two live worktrees (waiting sessions: no parallel slot, but a tree).
    let elsewhere = 2;
    offs.push(semaphore.register({ busySlots: () => 0, activeWorktrees: () => elsewhere, pump: () => undefined, oldestQueuedAt: () => null }));
    const { store, manager } = project(semaphore);

    const run = manager.startRun(INSTANT, { task: 'waits for a worktree slot' });
    await waitFor(() => store.getRun(run.id)?.queueWaitReason !== undefined, 'the queued reason');
    expect(store.getRun(run.id)).toMatchObject({ status: 'queued', queueWaitReason: { kind: 'worktree-slot', limit: 2 } });

    elsewhere = 1;
    await semaphore.release();
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the run to start and finish');
    expect(store.getRun(run.id)?.queueWaitReason).toBeUndefined();
  });

  it('names a full parallel-slot cap on the queued task and clears it when the task starts', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 2, maxActiveWorktrees: 8 } });
    // Another project runs two tasks: every workspace slot is taken.
    let elsewhere = 2;
    offs.push(semaphore.register({ busySlots: () => elsewhere, activeWorktrees: () => 0, pump: () => undefined, oldestQueuedAt: () => null }));
    const { store, manager } = project(semaphore);

    const run = manager.startRun(INSTANT, { task: 'waits for a slot' });
    await waitFor(() => store.getRun(run.id)?.queueWaitReason !== undefined, 'the queued reason');
    expect(store.getRun(run.id)).toMatchObject({
      status: 'queued',
      queueWaitReason: { kind: 'parallel-slot', running: 2, limit: 2, scope: 'workspace' },
    });

    elsewhere = 1;
    await semaphore.release();
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the run to start and finish');
    expect(store.getRun(run.id)?.queueWaitReason).toBeUndefined();
  });

  it('names the project ceiling when only this project is full, while workspace slots are free', async () => {
    const projectLimits = new Map<string, number>();
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 8, projectLimits } });
    const { store, manager } = project(semaphore);
    projectLimits.set(realpathSync(roots.at(-1)!), 1);
    const holder = manager.startRun(SLOW, { task: 'holds the project slot' });
    await waitFor(() => store.getRun(holder.id)?.status === 'running', 'the holder to run');

    const next = manager.startRun(INSTANT, { task: 'waits on the project ceiling' });
    await waitFor(() => store.getRun(next.id)?.queueWaitReason !== undefined, 'the queued reason');
    expect(store.getRun(next.id)?.queueWaitReason).toEqual({ kind: 'parallel-slot', running: 1, limit: 1, scope: 'project' });
    await waitFor(() => store.getRun(next.id)?.status === 'done', 'the queued run once the holder settles', 20_000);
    expect(store.getRun(next.id)?.queueWaitReason).toBeUndefined();
  }, 30_000);

  it('a non-git root runs one at a time, and Start now keeps saying so instead of dropping the reason', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cez-caps-plain-'));
    roots.push(root);
    const store = RunStore.open(join(root, '.ai/cezar'));
    const manager = new RunManager(store, root, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 4 } }) });
    stores.push(store);
    managers.push(manager);
    const holder = manager.startRun(SLOW, { task: 'holds the only slot' });
    await waitFor(() => store.getRun(holder.id)?.status === 'running', 'the holder to run');

    const next = manager.startRun(INSTANT, { task: 'waits its turn' });
    const slot = { kind: 'parallel-slot', running: 1, limit: 1, scope: 'project' };
    await waitFor(() => store.getRun(next.id)?.queueWaitReason !== undefined, 'the queued reason');
    expect(store.getRun(next.id)?.queueWaitReason).toEqual(slot);
    expect(await manager.startNow(next.id)).toBe('started');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(store.getRun(next.id)).toMatchObject({ status: 'queued', queueWaitReason: slot });
    await waitFor(() => store.getRun(next.id)?.status === 'done', 'the queued run once the holder settles', 20_000);
  }, 30_000);

  it('holds new work for a pending restart, names it, and clears it when the hold lifts', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 8 } });
    const { store, manager } = project(semaphore);
    semaphore.restartGate.hold();
    const late = manager.startRun(INSTANT, { task: 'arrived while a restart is pending' });
    await waitFor(() => store.getRun(late.id)?.queueWaitReason !== undefined, 'the queued reason');
    expect(store.getRun(late.id)).toMatchObject({ status: 'queued', queueWaitReason: { kind: 'restart-pending' } });
    semaphore.restartGate.release();
    await waitFor(() => store.getRun(late.id)?.status === 'done', 'the held run to start once the hold lifts');
    expect(store.getRun(late.id)?.queueWaitReason).toBeUndefined();
  });

  it('a pump reason never overwrites an account wait', () => {
    const { store, manager } = project(new WorkspaceSemaphore());
    const internals = manager as unknown as { queue: string[]; markPumpWaits(blocked: ReadonlyMap<string, unknown>): void };
    const run = store.createRun({ title: 'synthetic', workflow: 'quick-task', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'queued', queueWaitReason: { kind: 'account-resume' } });
    internals.queue.push(run.id);
    internals.markPumpWaits(new Map([[run.id, { kind: 'restart-pending' }]]));
    expect(store.getRun(run.id)?.queueWaitReason).toEqual({ kind: 'account-resume' });
    // A pump reason of its own is replaced, and cleared once the pump no longer blocks it.
    store.updateRun(run.id, { queueWaitReason: { kind: 'restart-pending' } });
    internals.markPumpWaits(new Map([[run.id, { kind: 'parallel-slot', running: 2, limit: 2, scope: 'workspace' }]]));
    expect(store.getRun(run.id)?.queueWaitReason).toMatchObject({ kind: 'parallel-slot' });
    internals.markPumpWaits(new Map());
    expect(store.getRun(run.id)?.queueWaitReason).toBeUndefined();
    internals.queue.splice(internals.queue.indexOf(run.id), 1);
    store.updateRun(run.id, { status: 'cancelled' });
  });

  it('counts its own live worktrees across projects and dequeues when one settles', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 1, maxHeavyRuns: 4 } });
    const a = project(semaphore);
    const b = project(semaphore);
    const holder = a.manager.startRun(SLOW, { task: 'holds the only worktree slot' });
    await waitFor(() => a.store.getRun(holder.id)?.status === 'running', 'the holder to run');
    expect(semaphore.activeWorktrees()).toBe(1);

    const next = b.manager.startRun(INSTANT, { task: 'second project' });
    await waitFor(() => b.store.getRun(next.id)?.queueWaitReason !== undefined, 'the queued reason');
    expect(b.store.getRun(next.id)).toMatchObject({ status: 'queued', queueWaitReason: { kind: 'worktree-slot', limit: 1 } });

    await waitFor(() => b.store.getRun(next.id)?.status === 'done', 'the queued run once the holder settles', 20_000);
    expect(a.store.getRun(holder.id)?.status).toBe('done');
    expect(b.store.getRun(next.id)?.queueWaitReason).toBeUndefined();
    expect(semaphore.activeWorktrees()).toBe(0);
  }, 30_000);

  it('Start now goes over the worktree cap, as it goes over maxParallel', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 1 } });
    offs.push(semaphore.register({ busySlots: () => 0, activeWorktrees: () => 1, pump: () => undefined, oldestQueuedAt: () => null }));
    const { store, manager } = project(semaphore);
    const run = manager.startRun(INSTANT, { task: 'forced' });
    await waitFor(() => store.getRun(run.id)?.queueWaitReason?.kind === 'worktree-slot', 'the queued reason');
    expect(await manager.startNow(run.id)).toBe('started');
    await waitFor(() => store.getRun(run.id)?.status === 'done', 'the forced run to finish');
  });

  it('runs at most maxHeavyRuns check steps at once and shows the wait on the task', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 8, maxHeavyRuns: 1 } });
    const a = project(semaphore);
    const b = project(semaphore);
    const first = a.manager.startRun(SLOW, { task: 'heavy one' });
    const second = b.manager.startRun(SLOW, { task: 'heavy two' });
    const runs = () => [a.store.getRun(first.id), b.store.getRun(second.id)];
    await waitFor(() => runs().some((run) => run?.queueWaitReason?.kind === 'heavy-slot'), 'one check to wait for a heavy slot');
    const waiting = runs().find((run) => run?.queueWaitReason?.kind === 'heavy-slot');
    expect(waiting).toMatchObject({ status: 'running', queueWaitReason: { kind: 'heavy-slot', limit: 1 } });
    // Both tasks run, one check at a time; the waiter's reason clears when it gets its slot.
    await waitFor(() => runs().every((run) => run?.status === 'done'), 'both checks to finish', 20_000);
    expect(runs().map((run) => run?.queueWaitReason)).toEqual([undefined, undefined]);
  }, 30_000);

  it('a check step marks its slot inheritable by its own child only (#2657 nit 4)', async () => {
    const semaphore = new WorkspaceSemaphore({ initial: { maxParallel: 4, maxActiveWorktrees: 8, maxHeavyRuns: 1 } });
    const out = mkdtempSync(join(tmpdir(), 'cez-caps-out-'));
    roots.push(out);
    const PEEK: WorkflowDef = { name: 'peek', source: 'built-in', steps: [{ id: 'peek', command: `echo $$ > '${out}/pid'; cat '${heavySlotsDir()}/slot-0.lock' > '${out}/lock'` }] };
    const { store, manager } = project(semaphore);
    const run = manager.startRun(PEEK, { task: 'peek' });
    await waitFor(() => settled.includes(store.getRun(run.id)?.status ?? ''), 'the check to finish');
    const lock = JSON.parse(readFileSync(join(out, 'lock'), 'utf8')) as { pid: number; inheritRoot?: number };
    expect(lock.pid).toBe(process.pid);
    expect(lock.inheritRoot).toBe(Number(readFileSync(join(out, 'pid'), 'utf8').trim()));
  }, 30_000);
});
