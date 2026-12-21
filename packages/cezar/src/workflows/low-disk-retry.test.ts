import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunStore as Store } from '../runs/store.ts';
import type { RunManager as Manager } from './run.ts';

const MIB = 1024 ** 2;
const disk = vi.hoisted(() => ({ low: false }));
vi.mock('../disk-space.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../disk-space.ts')>();
  return {
    ...actual,
    ensureDiskRoom: async () => undefined,
    diskFloorRefusal: (backend: string, path: string) =>
      disk.low ? actual.lowDiskSpaceMessage(backend, path, 100 * MIB, { removed: 0, freedBytes: 0 }) : null,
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
  }, 40_000);
});
