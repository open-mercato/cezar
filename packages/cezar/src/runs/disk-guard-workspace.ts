// The disk guard's view of the workspace (spec 2026-11-19-worktree-disk-usage, decision 3): every
// registered project's root from the registry, and the trees of every registered project — open
// projects use their live context, and closed projects claim the data-dir lock and open a
// lightweight `keepLive` store (never building a full context, so no `recover()`, timers, or
// watchers run) so worktrees in closed projects can still be reclaimed when the shared disk runs
// low. If another process holds the data-dir lock, the project is skipped; if this process opens
// the project mid-pass, the guard aborts work on that project without flushing stale state.
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { claimDataDirLock } from '../runtime/data-dir-lock.ts';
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
  claimDataDir?: typeof claimDataDirLock;
}): DiskGuardDeps {
  const { boot, contexts } = opts;
  const loadConfig = opts.loadConfig ?? loadWorkspaceConfig;
  const claimDataDir = opts.claimDataDir ?? claimDataDirLock;
  const project = (
    id: string,
    root: string,
    store: RunStore,
    manager: BootProject['manager'],
    extra?: { aborted?: () => boolean; close?: () => void | Promise<void> },
  ): GuardProject => ({
    id,
    root,
    store,
    isLive: (runId) => manager.isActive(runId),
    ...(manager.lifecycle ? { lifecycle: manager.lifecycle } : {}),
    ...(manager.retryLowDiskRefused ? { retryLowDiskRefused: () => manager.retryLowDiskRefused!() } : {}),
    ...(extra?.aborted ? { aborted: extra.aborted } : {}),
    ...(extra?.close ? { close: extra.close } : {}),
  });
  return {
    roots: async () => {
      const registered = await opts.listProjects().catch(() => [] as ProjectContextSource[]);
      const others: GuardRoot[] = registered
        .filter((p) => p.status !== 'missing' && p.id !== boot.id && !sameRoot(p.root, boot.root))
        .map((p) => ({ id: p.id, root: p.root }));
      return [{ id: boot.id, root: boot.root }, ...others];
    },
    open: async (id, openOpts) => {
      if (id === boot.id) return project(boot.id, boot.root, boot.store, boot.manager);
      const ctx = contexts.peek(id);
      if (ctx) return project(ctx.id, ctx.root, ctx.store, ctx.manager);
      if (openOpts?.openOnly) return undefined;
      // Closed project: never call `contexts.context(id)` (which builds a RunManager and runs
      // `recover()`). Claim the data-dir lock first so we never race another cezar process, then
      // open a lightweight `keepLive` store directly when `runs.json` exists.
      const registered = await opts.listProjects().catch(() => [] as ProjectContextSource[]);
      const match = registered.find((p) => p.id === id && p.status !== 'missing');
      if (!match) return undefined;
      const dataDir = join(match.root, '.ai', 'cezar');
      if (!existsSync(join(dataDir, 'runs.json'))) return undefined;
      // Yielding: a context this process opens mid-pass takes the lock over (and the pass stops on it).
      let preempted = false;
      let store: RunStore | undefined;
      // Runs before the new owner opens its store: persist what the pass did, then write nothing more.
      const onPreempt = () => {
        preempted = true;
        try { store?.flush(); } catch { /* best effort */ }
        store?.detach();
      };
      const claim = await claimDataDir(dataDir, { onPreempt });
      if (claim.kind === 'held') return undefined;
      const release = async () => {
        if (claim.kind === 'owned') await claim.release();
      };
      // Re-check after awaiting the lock: if the project opened in-process meanwhile, hand off to it.
      const liveNow = contexts.peek(id);
      if (liveNow) {
        await release();
        return project(liveNow.id, liveNow.root, liveNow.store, liveNow.manager);
      }
      try {
        store = RunStore.open(dataDir, { keepLive: true });
        const health = store.getIndexReadHealth();
        // An unreadable or partly read index would flush back as fewer runs and turn every
        // unlisted tree into an "orphan": leave such a project alone (#3208 review).
        if (health.state !== 'complete' || health.omittedRuns > 0) {
          store.detach();
          await release();
          return undefined;
        }
        const opened = store;
        const wentLive = () => preempted || contexts.peek(id) !== undefined;
        return project(
          match.id,
          match.root,
          opened,
          { isActive: () => false },
          {
            aborted: wentLive,
            close: async () => {
              // Never flush a stale closed-project store over a ProjectContext that opened mid-pass.
              try {
                if (!wentLive()) opened.flush();
                opened.detach();
              } finally {
                await release();
              }
            },
          },
        );
      } catch {
        store?.detach();
        await release();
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
