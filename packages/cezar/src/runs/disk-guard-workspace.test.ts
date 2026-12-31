import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectContexts } from '../server/project-context.ts';
import { workspaceDiskGuardDeps } from './disk-guard-workspace.ts';
import { RunStore } from './store.ts';

// Spec 2026-11-19-worktree-disk-usage, decision 3: a disk check must never build a project's
// context — that prunes, retains and `recover()`s its runs. Closed projects with `runs.json`
// claim the data-dir lock and open a lightweight `keepLive` store directly so their idle
// worktrees can still be reclaimed without racing live processes or in-process opens.
describe('workspaceDiskGuardDeps', () => {
  const store = { listRuns: () => [] } as unknown as RunStore;
  const manager = { isActive: () => false };
  const boot = { id: 'boot', root: '/repos/boot', store, manager };

  it('opens a closed project with keepLive, flushes mutations on close, and respects openOnly', async () => {
    const closedRoot = mkdtempSync(join(tmpdir(), 'cez-dg-closed-'));
    try {
      const dataDir = join(closedRoot, '.ai', 'cezar');
      mkdirSync(dataDir, { recursive: true });
      const seeded = RunStore.open(dataDir);
      const running = seeded.createRun({ title: 'live task', workflow: 'w', task: 't', steps: [] });
      seeded.updateRun(running.id, { status: 'running' });
      const done = seeded.createRun({ title: 'done task', workflow: 'w', task: 't', steps: [] });
      seeded.updateRun(done.id, { status: 'done' });
      seeded.flush();

      const release = vi.fn(async () => {});
      const claimDataDir = vi.fn(async () => ({ kind: 'owned' as const, release }));
      const context = vi.fn();
      const open = { id: 'open', root: '/repos/open', store, manager };
      const contexts = { peek: (id: string) => (id === 'open' ? open : undefined), context } as unknown as ProjectContexts;
      const deps = workspaceDiskGuardDeps({
        boot,
        contexts,
        listProjects: async () => [{ id: 'closed', root: closedRoot } as never],
        claimDataDir,
      });

      expect((await deps.open('boot'))?.root).toBe('/repos/boot');
      expect((await deps.open('open'))?.root).toBe('/repos/open');
      // `openOnly: true` (used by retryRefused) never opens a closed project.
      expect(await deps.open('closed', { openOnly: true })).toBeUndefined();
      expect(claimDataDir).not.toHaveBeenCalled();

      const closed = await deps.open('closed');
      expect(closed?.root).toBe(closedRoot);
      expect(claimDataDir).toHaveBeenCalledWith(dataDir);
      // keepLive: the `running` record was NOT failed on load.
      expect(closed?.store.listRuns().find((r) => r.id === running.id)?.status).toBe('running');
      expect(closed?.isLive(done.id)).toBe(false);
      // Mutate and close: runs.json on disk persists both the reclaimed stamp and the live run.
      closed?.store.updateRun(done.id, { worktreeReclaimedAt: '2026-12-31T00:00:00.000Z' });
      await closed?.close?.();
      expect(release).toHaveBeenCalledTimes(1);

      const onDisk = JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as Array<{ id: string; status: string; worktreeReclaimedAt?: string }>;
      expect(onDisk.find((r) => r.id === running.id)?.status).toBe('running');
      expect(onDisk.find((r) => r.id === done.id)?.worktreeReclaimedAt).toBe('2026-12-31T00:00:00.000Z');

      expect(await deps.open('unknown')).toBeUndefined();
      expect(context).not.toHaveBeenCalled();
    } finally {
      rmSync(closedRoot, { recursive: true, force: true });
    }
  });

  it('skips a closed project when another process holds its data-dir lock, and aborts without flushing if opened mid-pass', async () => {
    const closedRoot = mkdtempSync(join(tmpdir(), 'cez-dg-race-'));
    try {
      const dataDir = join(closedRoot, '.ai', 'cezar');
      mkdirSync(dataDir, { recursive: true });
      const seeded = RunStore.open(dataDir);
      const done = seeded.createRun({ title: 'done', workflow: 'w', task: 't', steps: [] });
      seeded.updateRun(done.id, { status: 'done' });
      seeded.flush();

      // Another process holds the lock → skipped
      const heldDeps = workspaceDiskGuardDeps({
        boot,
        contexts: { peek: () => undefined, context: vi.fn() } as unknown as ProjectContexts,
        listProjects: async () => [{ id: 'closed', root: closedRoot } as never],
        claimDataDir: async () => ({ kind: 'held', pid: 99999 }),
      });
      expect(await heldDeps.open('closed')).toBeUndefined();

      // Project goes live in-process mid-pass → aborted() turns true and close() does not flush stale writes
      let liveCtx: unknown = undefined;
      const release = vi.fn(async () => {});
      const raceDeps = workspaceDiskGuardDeps({
        boot,
        contexts: { peek: (id: string) => (id === 'closed' ? liveCtx : undefined), context: vi.fn() } as unknown as ProjectContexts,
        listProjects: async () => [{ id: 'closed', root: closedRoot } as never],
        claimDataDir: async () => ({ kind: 'owned', release }),
      });
      const closed = await raceDeps.open('closed');
      expect(closed?.aborted?.()).toBe(false);
      closed?.store.updateRun(done.id, { worktreeReclaimedAt: '2026-12-31T00:00:00.000Z' });
      liveCtx = { id: 'closed', root: closedRoot, store, manager };
      expect(closed?.aborted?.()).toBe(true);
      await closed?.close?.();
      expect(release).toHaveBeenCalledTimes(1);
      // Because it went live, stale mutations were not flushed over runs.json
      const onDisk = JSON.parse(readFileSync(join(dataDir, 'runs.json'), 'utf8')) as Array<{ id: string; worktreeReclaimedAt?: string }>;
      expect(onDisk.find((r) => r.id === done.id)?.worktreeReclaimedAt).toBeUndefined();
    } finally {
      rmSync(closedRoot, { recursive: true, force: true });
    }
  });
});
