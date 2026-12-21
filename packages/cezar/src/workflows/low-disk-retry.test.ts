import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord, RunStore as Store } from '../runs/store.ts';
import type { RunManager as Manager } from './run.ts';

const MIB = 1024 ** 2;
const disk = vi.hoisted(() => ({ low: false, spawnOnly: false }));
vi.mock('../disk-space.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../disk-space.ts')>();
  return {
    ...actual,
    // Automatic reclaim is on and finds nothing: a low disk stays short.
    ensureDiskRoom: async (_path: string, opts?: { onStillShort?: (reclaim: { removed: number; freedBytes: number }) => void }) => {
      if (disk.low) opts?.onStillShort?.({ removed: 0, freedBytes: 0 });
      return undefined;
    },
    diskFloorRefusal: (backend: string, path: string) =>
      disk.low && !(disk.spawnOnly && backend === 'worktree') ? actual.lowDiskSpaceMessage(backend, path, 100 * MIB, { removed: 0, freedBytes: 0 }) : null,
  };
});

const { RunStore } = await import('../runs/store.ts');
const { RunManager } = await import('./run.ts');
const { QUICK_TASK_WORKFLOW } = await import('./types.ts');
const { isLowDiskRefusal } = await import('../disk-space.ts');

const run = promisify(execFile);
const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

/** A task refused for low disk before its worktree existed is retried, on its own tree, once there is room. */
describe('retryLowDiskRefused', () => {
  let repoRoot: string;
  let store: Store;
  let manager: Manager | undefined;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const record = (id: string) => store.getRun(id)!;
  const until = (check: () => boolean) => expect.poll(check, { timeout: 20_000 }).toBe(true);

  beforeEach(async () => {
    process.env.CEZ_DRY_RUN = '1';
    disk.low = false;
    disk.spawnOnly = false;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-low-disk-'));
    await run('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    writeFileSync(join(repoRoot, 'a.txt'), 'one\n');
    await run('git', ['add', '-A'], { cwd: repoRoot });
    await run('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
  });

  afterEach(async () => {
    if (manager) {
      for (const { id } of store.listRuns()) manager.cancel(id);
      await until(() => store.listRuns().every(({ id }) => !manager?.isActive(id)));
      manager.dispose();
      manager = undefined;
    }
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }, 40_000);

  async function refusedRun(): Promise<string> {
    disk.low = true;
    const started = manager!.startRun(QUICK_TASK_WORKFLOW, { task: 'mock:done synthetic task' });
    await until(() => record(started.id).status === 'failed' && !manager!.isActive(started.id));
    disk.low = false;
    return started.id;
  }

  it('requeues a run refused before its worktree existed, and it runs in its own worktree', async () => {
    const id = await refusedRun();
    expect(isLowDiskRefusal(record(id).error)).toBe(true);
    expect(record(id).error).toContain('Automatic reclaim: cezar found no finished worktree it could remove safely');
    expect(record(id).worktreePath).toBeUndefined();
    const lines = () => store.readEvents(id).map((event) => String(event.message ?? ''));
    expect(lines()).toContain('cezar retries this task once the disk has room again (automatic retry 1 of 2)');

    await expect(manager!.retryLowDiskRefused()).resolves.toBe(1);
    await until(() => ['review', 'done'].includes(record(id).status) && !manager!.isActive(id));
    const path = record(id).worktreePath;
    expect(path).toBeDefined();
    expect(path).not.toBe(repoRoot);
    expect(existsSync(path!)).toBe(true);
    expect(store.readEvents(id).some((event) => String(event.message ?? '').includes('the disk has room again'))).toBe(true);
    // Settled again: nothing left to retry.
    await expect(manager!.retryLowDiskRefused()).resolves.toBe(0);
  }, 40_000);

  it('leaves archived runs alone and stops after two retries of the same run', async () => {
    const archived = await refusedRun();
    store.setArchived(archived, true);
    await expect(manager!.retryLowDiskRefused()).resolves.toBe(0);
    expect(record(archived).status).toBe('failed');

    store.setArchived(archived, false);
    disk.low = true; // each retry is refused again
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(manager!.retryLowDiskRefused()).resolves.toBe(1);
      await until(() => record(archived).status === 'failed' && !manager!.isActive(archived));
    }
    await expect(manager!.retryLowDiskRefused()).resolves.toBe(0);
    // The count is on the record: a restart does not reset the cap.
    expect(record(archived).lowDiskRetries).toBe(2);
    // The last refusal promised no retry.
    expect(store.readEvents(archived).map((event) => String(event.message ?? '')).at(-1)).not.toContain('cezar retries this task');
    manager!.dispose();
    manager = new RunManager(store, repoRoot);
    await expect(manager.retryLowDiskRefused()).resolves.toBe(0);
  }, 40_000);

  it('never retries a dispatched child (its parent already heard it failed)', async () => {
    const id = await refusedRun();
    store.updateRun(id, { dispatch: { parentRunId: 'parent-run' } } as Partial<RunRecord>);
    await expect(manager!.retryLowDiskRefused()).resolves.toBe(0);
    expect(record(id).status).toBe('failed');
  }, 40_000);

  async function refusedContinue(): Promise<string> {
    const started = manager!.startRun(QUICK_TASK_WORKFLOW, { task: 'mock:done synthetic task', worktree: false });
    await until(() => ['review', 'done'].includes(record(started.id).status) && !manager!.isActive(started.id));
    disk.low = true;
    expect(manager!.continueRun(started.id, { text: 'one more change' }).ok).toBe(true);
    await until(() => record(started.id).status === 'failed' && !manager!.isActive(started.id));
    disk.low = false;
    expect(isLowDiskRefusal(record(started.id).error)).toBe(true);
    expect(record(started.id).steps.some((step) => step.sessionId)).toBe(true);
    return started.id;
  }

  it('Continues a run that already had an agent session, with the low-disk prompt, queued for capacity', async () => {
    const id = await refusedContinue();
    const continueRun = vi.spyOn(manager!, 'continueRun');
    await expect(manager!.retryLowDiskRefused()).resolves.toBe(1);
    expect(continueRun).toHaveBeenCalledTimes(1);
    expect(continueRun.mock.calls[0]?.[0]).toBe(id);
    expect(continueRun.mock.calls[0]?.[1]?.text).toContain('stopped because the disk was almost full');
    expect(continueRun.mock.calls[0]?.[2]).toBe(true);
    expect(store.readEvents(id).some((event) => String(event.message ?? '').includes('the disk has room again'))).toBe(true);
    expect(record(id).lowDiskRetries).toBe(1);
    await until(() => ['review', 'done'].includes(record(id).status) && !manager!.isActive(id));
    // A Continue a manager forwarded or cezar restarted carries `reply` but is no user turn: the cap holds.
    expect(manager!.continueRun(id, { text: 'one more change', reply: {} }).ok).toBe(true);
    expect(record(id).lowDiskRetries).toBe(1);
    // The user's own Continue starts a fresh epoch for the cap.
    expect(manager!.continueRun(id, { text: 'one more change', reply: {}, userTurn: true }).ok).toBe(true);
    expect(record(id).lowDiskRetries).toBeUndefined();
  }, 40_000);

  it('announces the retry once when the worktree check and the step launch both find the disk short', async () => {
    disk.low = true;
    disk.spawnOnly = true; // the worktree is created; the agent launch is refused
    const started = manager!.startRun(QUICK_TASK_WORKFLOW, { task: 'mock:done synthetic task' });
    await until(() => record(started.id).status === 'failed' && !manager!.isActive(started.id));
    expect(record(started.id).worktreePath).toBeDefined();
    const notes = store.readEvents(started.id).filter((event) => String(event.message ?? '').startsWith('cezar retries this task'));
    expect(notes).toHaveLength(1);
    // The announcement is forgotten once the run is no longer awaiting its retry.
    const noted = (manager as unknown as { lowDiskRetryNoted: Map<string, number> }).lowDiskRetryNoted;
    expect(noted.has(started.id)).toBe(true);
    store.setArchived(started.id, true);
    await manager!.retryLowDiskRefused();
    expect(noted.has(started.id)).toBe(false);
  }, 40_000);

  it('notes a Continue the retry could not start, and does not count it as retried', async () => {
    const id = await refusedContinue();
    vi.spyOn(manager!, 'continueRun').mockReturnValueOnce({ ok: false, error: 'synthetic refusal' });
    await expect(manager!.retryLowDiskRefused()).resolves.toBe(0);
    // A retry that could not start spends nothing.
    expect(record(id).lowDiskRetries).toBeUndefined();
    expect(store.readEvents(id).map((event) => String(event.message ?? ''))).toContain('automatic retry after freeing disk could not start — synthetic refusal');
    expect(record(id).status).toBe('failed');
  }, 40_000);
});
