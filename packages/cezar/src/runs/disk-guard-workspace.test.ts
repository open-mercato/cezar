import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectContexts } from '../server/project-context.ts';
import { workspaceDiskGuardDeps } from './disk-guard-workspace.ts';
import { RunStore } from './store.ts';

// Spec 2026-11-19-worktree-disk-usage, decision 3: a disk check must never build a project's
// context — that prunes, retains and `recover()`s its runs. Closed projects with `runs.json`
// open a lightweight `keepLive` store directly so their idle worktrees can still be reclaimed.
describe('workspaceDiskGuardDeps', () => {
  const store = { listRuns: () => [] } as unknown as RunStore;
  const manager = { isActive: () => false };
  const boot = { id: 'boot', root: '/repos/boot', store, manager };

  it('uses open contexts when present and opens a lightweight store for closed projects without building a context', async () => {
    const closedRoot = mkdtempSync(join(tmpdir(), 'cez-dg-closed-'));
    try {
      const dataDir = join(closedRoot, '.ai', 'cezar');
      mkdirSync(dataDir, { recursive: true });
      const seeded = RunStore.open(dataDir);
      const run = seeded.createRun({ title: 'closed task', workflow: 'w', task: 't', steps: [] });
      seeded.flush();

      const context = vi.fn();
      const open = { id: 'open', root: '/repos/open', store, manager };
      const contexts = { peek: (id: string) => (id === 'open' ? open : undefined), context } as unknown as ProjectContexts;
      const deps = workspaceDiskGuardDeps({
        boot,
        contexts,
        listProjects: async () => [{ id: 'closed', root: closedRoot } as never],
      });

      expect((await deps.open('boot'))?.root).toBe('/repos/boot');
      expect((await deps.open('open'))?.root).toBe('/repos/open');
      const closed = await deps.open('closed');
      expect(closed?.root).toBe(closedRoot);
      expect(closed?.store.listRuns().map((r) => r.id)).toEqual([run.id]);
      expect(closed?.isLive(run.id)).toBe(false);
      closed?.close?.();
      expect(await deps.open('unknown')).toBeUndefined();
      expect(context).not.toHaveBeenCalled();
    } finally {
      rmSync(closedRoot, { recursive: true, force: true });
    }
  });
});
