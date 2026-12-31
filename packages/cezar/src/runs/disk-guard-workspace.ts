// The disk guard's view of the workspace (spec 2026-11-19-worktree-disk-usage, decision 3): every
// registered project's root from the registry, and the trees of every registered project — open
// projects use their live context, and closed projects open a lightweight `keepLive` store (never
// building a full context, so no `recover()`, timers, or watchers run) so worktrees in closed
// projects can still be reclaimed when the shared disk runs low.
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectContexts, ProjectContextSource } from '../server/project-context.ts';
import { loadWorkspaceConfig } from '../workspace/config.ts';
import type { DiskGuardDeps, GuardProject, GuardRoot } from './disk-guard.ts';
import { RunStore } from './store.ts';

interface BootProject {
  id: string;
  root: string;
  store: RunStore;
  manager: { isActive(runId: string): boolean; lifecycle?: GuardProject['lifecycle']; retryLowDiskRefused?: () => Promise<number> };
}

function sameRoot(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

export function workspaceDiskGuardDeps(opts: {
  boot: BootProject;
  contexts: ProjectContexts;
  listProjects: () => Promise<readonly ProjectContextSource[]>;
  loadConfig?: typeof loadWorkspaceConfig;
}): DiskGuardDeps {
  const { boot, contexts } = opts;
  const loadConfig = opts.loadConfig ?? loadWorkspaceConfig;
  const project = (id: string, root: string, store: RunStore, manager: BootProject['manager'], close?: () => void): GuardProject => ({
    id,
    root,
    store,
    isLive: (runId) => manager.isActive(runId),
    ...(manager.lifecycle ? { lifecycle: manager.lifecycle } : {}),
    ...(manager.retryLowDiskRefused ? { retryLowDiskRefused: () => manager.retryLowDiskRefused!() } : {}),
    ...(close ? { close } : {}),
  });
  return {
    roots: async () => {
      const registered = await opts.listProjects().catch(() => [] as ProjectContextSource[]);
      const others: GuardRoot[] = registered
        .filter((p) => p.status !== 'missing' && p.id !== boot.id && !sameRoot(p.root, boot.root))
        .map((p) => ({ id: p.id, root: p.root }));
      return [{ id: boot.id, root: boot.root }, ...others];
    },
    open: async (id) => {
      if (id === boot.id) return project(boot.id, boot.root, boot.store, boot.manager);
      const ctx = contexts.peek(id);
      if (ctx) return project(ctx.id, ctx.root, ctx.store, ctx.manager);
      // Closed project: never call `contexts.context(id)` (which builds a RunManager and runs
      // `recover()`). Open a lightweight `keepLive` store directly when `runs.json` exists so
      // idle/finished worktrees and orphans in closed projects can still be reclaimed on low disk.
      const registered = await opts.listProjects().catch(() => [] as ProjectContextSource[]);
      const match = registered.find((p) => p.id === id && p.status !== 'missing');
      if (!match) return undefined;
      const dataDir = join(match.root, '.ai', 'cezar');
      if (!existsSync(join(dataDir, 'runs.json'))) return undefined;
      try {
        const store = RunStore.open(dataDir, { keepLive: true });
        return project(match.id, match.root, store, { isActive: () => false }, () => store.flush());
      } catch {
        return undefined;
      }
    },
    thresholds: async () => {
      const { diskGuard, autoReclaimOnLowDisk } = (await loadConfig()).resources;
      return { ...diskGuard, lowDiskFloor: autoReclaimOnLowDisk };
    },
    autoReclaim: async () => (await loadConfig()).resources.autoReclaimOnLowDisk,
  };
}
