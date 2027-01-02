// The disk-space guard (spec 2026-11-19-worktree-disk-usage, decision 3). Each pass is one `statfs`
// per worktrees volume plus cached `du` sizes; only when a threshold is crossed does it open
// projects and reclaim idle trees, oldest activity first across every project, until back under.
// A pure planner decides the next tree; the enforcer only probes, reclaims and records.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_WORKTREE_RETENTION, resolveWorktreeRetention } from '../config.ts';
import { pruneAgentExecClones } from '../core/disclaim-spawn.ts';
import {
  adjustCachedDirSize,
  dirSizeForBackground,
  diskFloorBytes,
  forgetDirSize,
  formatBytes,
  isLowDiskRefusal,
  knownDirSize,
  lowDiskReclaimTarget,
  probeDiskSpace,
  volumeOf,
  type DiskReclaim,
  type DiskSpace,
} from '../disk-space.ts';
import { folderSizeBytes, pruneOrphans, WORKTREES_DIR } from '../git-worktree.ts';
import type { RunRecord } from './store.ts';
import { isIdleReclaimable, reclaimSelectedWorktrees, storeActivity, worktreesInUse, type ReclaimOptions, type RetentionStore } from './retention.ts';
import { slimWorktree } from './worktree-slim.ts';

const GIB = 1024 ** 3;

/** Every pass after boot: free space moves slowly next to a 10-minute `du` TTL. */
export const DISK_GUARD_INTERVAL_MS = 10 * 60_000;

export interface DiskGuardThresholds {
  minFreePercent: number;
  minFreeGb: number;
  maxWorktreesGb: number;
  /** Automatic low-disk reclaim is on: a free-space trigger that is on also keeps free space at
   *  `lowDiskReclaimTarget`, so a task never meets the refusal floor (disk-space.ts). Both free
   *  thresholds at 0 still turn the free-space trigger off. */
  lowDiskFloor?: boolean;
}

/** Free space below this triggers the guard: the SMALLER of the two free thresholds, each 0 = off,
 *  raised to the low-disk target when `lowDiskFloor`. `undefined` when both are off. */
export function freeFloorBytes(totalBytes: number, thresholds: DiskGuardThresholds): number | undefined {
  const floors: number[] = [];
  if (thresholds.minFreePercent > 0) floors.push(totalBytes * (thresholds.minFreePercent / 100));
  if (thresholds.minFreeGb > 0) floors.push(thresholds.minFreeGb * GIB);
  const configured = floors.length ? Math.min(...floors) : undefined;
  if (configured === undefined || !thresholds.lowDiskFloor) return configured;
  return Math.max(configured, lowDiskReclaimTarget(totalBytes));
}

export interface GuardVolume {
  key: string;
  freeBytes: number;
  totalBytes: number;
}

export interface GuardState {
  volumes: readonly GuardVolume[];
  /** All task worktrees, every project; undefined while no `du` has answered yet. */
  worktreesBytes?: number;
}

/** What is over: the volumes short of free space, and whether the worktrees total is too big. */
export function guardTriggers(state: GuardState, thresholds: DiskGuardThresholds): { shortVolumes: Set<string>; overTotal: boolean } {
  const shortVolumes = new Set<string>();
  for (const volume of state.volumes) {
    const floor = freeFloorBytes(volume.totalBytes, thresholds);
    if (floor !== undefined && volume.freeBytes < floor) shortVolumes.add(volume.key);
  }
  const overTotal = thresholds.maxWorktreesGb > 0 && state.worktreesBytes !== undefined
    && state.worktreesBytes > thresholds.maxWorktreesGb * GIB;
  return { shortVolumes, overTotal };
}

export interface GuardCandidate {
  projectId: string;
  runId: string;
  volume?: string;
  lastActivityMs: number;
}

/**
 * The next tree to reclaim, or undefined when nothing is over or no candidate helps: the oldest
 * activity first, among trees on a short volume — any tree when the worktrees total is over. Pure.
 */
export function nextGuardCandidate(
  state: GuardState,
  thresholds: DiskGuardThresholds,
  candidates: readonly GuardCandidate[],
): GuardCandidate | undefined {
  const { shortVolumes, overTotal } = guardTriggers(state, thresholds);
  if (!overTotal && shortVolumes.size === 0) return undefined;
  return [...candidates]
    .sort((a, b) => a.lastActivityMs - b.lastActivityMs)
    .find((candidate) => overTotal || (candidate.volume !== undefined && shortVolumes.has(candidate.volume)));
}

/** The warning the cockpit, the attention dot and the notification share. */
export function diskGuardWarning(worktreesBytes: number | undefined, reclaimed = 0): string {
  if (worktreesBytes === undefined) {
    return reclaimed > 0
      ? `Disk almost full — still short after reclaiming ${reclaimed} task worktree${reclaimed === 1 ? '' : 's'}`
      : 'Disk almost full — task worktrees could not be reclaimed';
  }
  // Whole GiB: health carries this and is CORS-open, like its other sizes (#431).
  return worktreesBytes < GIB
    ? 'Disk almost full — under 1 GB in task worktrees'
    : `Disk almost full — ${formatBytes(Math.round(worktreesBytes / GIB) * GIB)} in task worktrees`;
}

/** A registered project, cheap to list: no store, no manager. */
export interface GuardRoot {
  id: string;
  root: string;
}

/** A project opened for reclaiming. */
export interface GuardProject extends GuardRoot {
  store: RetentionStore;
  /** True while the project's manager owns the run (`RunManager.isActive`). */
  isLive: (runId: string) => boolean;
  lifecycle?: ReclaimOptions['lifecycle'];
  /** Continue the runs a low-disk refusal stopped (`RunManager.retryLowDiskRefused`); how many. */
  retryLowDiskRefused?: () => number | Promise<number>;
  /** True when a closed project opened in-process mid-pass; stops further mutations on it. */
  aborted?: () => boolean;
  /** Release any lightweight store / data-dir lock opened for a closed project. */
  close?: () => void | Promise<void>;
}

export interface DiskGuardDeps {
  /** Every registered project with a root on disk — the registry, never a context build. */
  roots: () => Promise<readonly GuardRoot[]>;
  /** Open one project to reclaim in it (builds no full context); undefined when it cannot.
   *  `openOnly: true` returns only already-open projects (never opens a closed project's store). */
  open: (id: string, opts?: { openOnly?: boolean }) => Promise<GuardProject | undefined>;
  thresholds: () => Promise<DiskGuardThresholds>;
  /** Settings → Behaviour "Reclaim automatically when the disk runs low" (default on). Off: no
   *  reclaim before a refusal and no retries; the configured-threshold reclaim still runs. */
  autoReclaim?: () => Promise<boolean>;
  probe?: (path: string) => DiskSpace | undefined;
  volume?: (path: string) => string | undefined;
  /** Cached size of a directory, awaiting one `du` only when nothing is cached. */
  size?: (dir: string) => Promise<number | undefined>;
  /** A candidate tree's size as already known (its folder's scan), never starting a `du`: the tree
   *  is about to be removed, and a stale entry used to spawn one `du` per candidate, unbounded.
   *  Unknown: `size` measures that one tree, awaited. */
  treeSize?: (path: string) => number | undefined;
  /** Reclaim these runs' trees; returns the ids reclaimed. Defaults to `reclaimSelectedWorktrees`.
   *  `diskShort`: the candidate's volume is below its floor (not merely over `maxWorktreesGb`).
   *  `explicit`: user-triggered `reclaimNow()` bypasses grace and `worktreeRetention: 0`. */
  reclaim?: (project: GuardProject, ids: readonly string[], opts: { diskShort: boolean; explicit?: boolean }) => Promise<string[]>;
  /** Prune safe orphaned worktrees in `project`. Defaults to `pruneOrphans`. */
  pruneOrphans?: (project: GuardProject, opts: { diskShort: boolean; explicit?: boolean }) => Promise<string[]>;
  /** Slim regenerable build output / `node_modules` in a kept settled worktree when still short. */
  slimWorktree?: (worktreePath: string, opts: { slimNodeModules: boolean }) => Promise<string[]>;
  /** Prune stale/test-fixture clones in `~/.cache/cez/agent-exec`. Defaults to `pruneAgentExecClones`
   *  in real-host passes (skipped when a fake `probe` is injected by unit tests unless provided). */
  pruneAgentExec?: () => Promise<{ removed: string[]; freedBytes: number }>;
  /** Tell the cached sizes a tree of `bytes` under `worktreesDir` is gone. */
  reclaimed?: (worktreesDir: string, worktreePath: string, bytes: number | undefined) => void;
  now?: () => number;
}

export type DiskGuardReclaimStep = 'scanning' | 'agent-exec' | 'worktrees' | 'orphans' | 'slimming';

export interface DiskGuardReclaimLastResult {
  at: string;
  reclaimed: number;
  orphans: number;
  slimmed: number;
  agentExecPruned: number;
  freedBytes?: number;
  error?: string;
}

export interface DiskGuardReclaimState {
  state: 'idle' | 'running';
  startedAt?: string;
  currentProject?: string;
  step?: DiskGuardReclaimStep;
  reclaimed?: number;
  orphans?: number;
  slimmed?: number;
  agentExecPruned?: number;
  freedBytes?: number;
  lastResult?: DiskGuardReclaimLastResult;
}

export interface DiskGuardProgress {
  step: DiskGuardReclaimStep;
  currentProject?: string;
  reclaimed: number;
  orphans: number;
  slimmed: number;
  agentExecPruned: number;
  freedBytes?: number;
}

export interface DiskGuardStatus {
  thresholds?: DiskGuardThresholds;
  checkedAt?: string;
  /** The tightest worktrees volume. */
  freeBytes?: number;
  totalBytes?: number;
  worktreesBytes?: number;
  lastAction?: { at: string; reclaimed: number; freedBytes?: number };
  /** Set while a threshold is still crossed after reclaiming everything it could. */
  warning?: string;
  /** Live state and last result of a user-triggered workspace-wide reclaim. */
  reclaim?: DiskGuardReclaimState;
}

export interface DiskGuardPass {
  reclaimed: { projectId: string; runId: string }[];
  orphans: { projectId: string; runId: string }[];
  slimmed: { projectId: string; runId: string; removed: number }[];
  agentExecPruned: number;
  freedBytes?: number;
  status: DiskGuardStatus;
}

const defaultSize = (dir: string) => dirSizeForBackground(dir, folderSizeBytes);

function defaultReclaimed(worktreesDir: string, worktreePath: string, bytes: number | undefined): void {
  forgetDirSize(worktreePath);
  // An unknown amount freed leaves the folder's cached total wrong: drop it so the next pass rescans.
  if (bytes !== undefined) adjustCachedDirSize(worktreesDir, -bytes);
  else forgetDirSize(worktreesDir);
}

function defaultReclaim(project: GuardProject, ids: readonly string[], opts: { diskShort: boolean; explicit?: boolean }): Promise<string[]> {
  // A short disk skips the grace period; the size cap alone keeps it. Content and in-use checks always hold.
  return reclaimSelectedWorktrees(project.root, project.store, ids, {
    isLive: project.isLive,
    ...(opts.diskShort ? { graceMs: 0 } : {}),
    ...(opts.explicit ? { explicit: true } : {}),
    ...(project.aborted ? { aborted: project.aborted } : {}),
    activity: storeActivity(project.store),
    ...(project.lifecycle ? { lifecycle: project.lifecycle } : {}),
  });
}

function defaultPruneOrphans(project: GuardProject, opts: { diskShort: boolean; explicit?: boolean }): Promise<string[]> {
  if (project.aborted?.()) return Promise.resolve([]);
  const known = new Set(project.store.listRuns().map((r) => r.id));
  return pruneOrphans(
    project.root,
    known,
    async (id) => {
      if (project.aborted?.()) return false;
      return project.lifecycle?.allowOrphanPrune ? project.lifecycle.allowOrphanPrune(id) : true;
    },
    {
      ...(opts.diskShort || opts.explicit ? { graceMs: 0 } : {}),
      ...(opts.explicit ? { autoReclaim: true } : {}),
    },
  );
}

async function autoReclaimAllowed(repoRoot: string): Promise<boolean> {
  const keep = await resolveWorktreeRetention(repoRoot).catch(() => DEFAULT_WORKTREE_RETENTION);
  return Number.isFinite(keep) && keep > 0;
}

function defaultSlimWorktree(worktreePath: string, opts: { slimNodeModules: boolean }): Promise<string[]> {
  return slimWorktree(worktreePath, {
    ...(opts.slimNodeModules ? { canRecloneNodeModules: async () => true } : {}),
  });
}

/**
 * One guard pass. Never throws and never touches a live, pinned, scheduled or in-use run
 * (`reclaimSelectedWorktrees` re-checks each right before removal). Re-probes the volume and
 * subtracts the tree's cached size after every reclaim, and stops as soon as nothing is over.
 */
export async function runDiskGuard(
  deps: DiskGuardDeps,
  opts: { force?: boolean; onProgress?: (progress: DiskGuardProgress) => void } = {},
): Promise<DiskGuardPass> {
  const force = opts.force === true;
  const onProgress = opts.onProgress;
  const probe = deps.probe ?? probeDiskSpace;
  const volumeKey = deps.volume ?? volumeOf;
  const size = deps.size ?? defaultSize;
  const treeSize = deps.treeSize ?? knownDirSize;
  const reclaim = deps.reclaim ?? defaultReclaim;
  const pruneOrphansFn = deps.pruneOrphans ?? defaultPruneOrphans;
  const slimFn = deps.slimWorktree ?? defaultSlimWorktree;
  const pruneAgentExecFn = deps.pruneAgentExec ?? (deps.probe ? undefined : pruneAgentExecClones);
  const onReclaimed = deps.reclaimed ?? defaultReclaimed;
  const now = deps.now ?? Date.now;
  const thresholds = await deps.thresholds();
  // Off: nothing is retried, so a refused run's tree is as reclaimable as any other.
  const keepRefused = await (deps.autoReclaim?.() ?? Promise.resolve(true)).catch(() => true);
  const roots = await deps.roots().catch(() => [] as GuardRoot[]);

  const volumes = new Map<string, GuardVolume>();
  const volumeOfProject = new Map<string, string>();
  const dirOfProject = new Map<string, string>();
  let worktreesBytes: number | undefined;
  for (const project of roots) {
    const dir = join(project.root, WORKTREES_DIR);
    dirOfProject.set(project.id, dir);
    const space = probe(dir);
    const key = volumeKey(dir) ?? dir;
    volumeOfProject.set(project.id, key);
    if (space) volumes.set(key, { key, ...space });
    const bytes = await size(dir).catch(() => undefined);
    if (bytes !== undefined) worktreesBytes = (worktreesBytes ?? 0) + bytes;
  }
  const state = (): GuardState => ({ volumes: [...volumes.values()], ...(worktreesBytes !== undefined ? { worktreesBytes } : {}) });
  const reclaimed: DiskGuardPass['reclaimed'] = [];
  const orphans: DiskGuardPass['orphans'] = [];
  const slimmed: DiskGuardPass['slimmed'] = [];
  let agentExecPruned = 0;
  let freedBytes: number | undefined;
  const report = (step: DiskGuardReclaimStep, currentProject?: string) => {
    onProgress?.({
      step,
      ...(currentProject !== undefined ? { currentProject } : {}),
      reclaimed: reclaimed.length,
      orphans: orphans.length,
      slimmed: slimmed.length,
      agentExecPruned,
      ...(freedBytes !== undefined ? { freedBytes } : {}),
    });
  };

  const triggered = () => {
    const { shortVolumes, overTotal } = guardTriggers(state(), thresholds);
    return overTotal || shortVolumes.size > 0;
  };

  // `autoReclaim` gates only what it added (the margin, `reclaimFor`, retries): the configured
  // thresholds reclaim as before it, and have their own off switch (0).
  if (force || triggered()) {
    const opened = new Map<string, GuardProject>();
    try {
      // 1. Prune stale/test-fixture agent-exec clones when disk is short or user forced reclaim.
      if (pruneAgentExecFn && (force || guardTriggers(state(), thresholds).shortVolumes.size > 0)) {
        report('agent-exec');
        const res = await pruneAgentExecFn().catch(() => ({ removed: [] as string[], freedBytes: 0 }));
        agentExecPruned = res.removed.length;
        if (res.freedBytes > 0) freedBytes = (freedBytes ?? 0) + res.freedBytes;
        report('agent-exec');
      }

      // Only now pay for opening projects: the common pass ends above with a statfs and cached sizes.
      report('scanning');
      const candidates: GuardCandidate[] = [];
      for (const root of roots) {
        report('scanning', root.id);
        const project = await deps.open(root.id).catch(() => undefined);
        if (!project) continue;
        opened.set(root.id, project);
        const activity = storeActivity(project.store);
        for (const run of project.store.listRuns()) {
          // A run a low-disk refusal stopped is about to be retried: keep the tree it resumes in.
          if (!isIdleReclaimable(run) || project.isLive(run.id) || (keepRefused && isLowDiskRetryable(run, now()))) continue;
          const volume = volumeOfProject.get(root.id);
          candidates.push({ projectId: root.id, runId: run.id, lastActivityMs: Date.parse(activity(run)) || 0, ...(volume ? { volume } : {}) });
        }
      }

      // 2. Reclaim idle/finished worktrees oldest-first.
      let remaining = candidates;
      const pickNext = () => {
        if (!force) return nextGuardCandidate(state(), thresholds, remaining);
        return [...remaining].sort((a, b) => a.lastActivityMs - b.lastActivityMs)[0];
      };
      for (let next = pickNext(); next; next = pickNext()) {
        const picked = next;
        remaining = remaining.filter((candidate) => candidate !== picked);
        const project = opened.get(picked.projectId)!;
        if (project.aborted?.()) continue;
        report('worktrees', picked.projectId);
        const path = project.store.listRuns().find((run) => run.id === picked.runId)?.worktreePath;
        // A tree newer than the folder's last scan is measured alone (one awaited `du`) before it goes.
        const bytes = path ? treeSize(path) ?? await size(path).catch(() => undefined) : undefined;
        const diskShort = force || (picked.volume !== undefined && guardTriggers(state(), thresholds).shortVolumes.has(picked.volume));
        const done = await reclaim(project, [picked.runId], { diskShort, ...(force ? { explicit: true } : {}) }).catch(() => [] as string[]);
        if (!done.includes(picked.runId)) continue;
        reclaimed.push({ projectId: picked.projectId, runId: picked.runId });
        const dir = dirOfProject.get(picked.projectId)!;
        if (path) onReclaimed(dir, path, bytes);
        if (bytes !== undefined) {
          freedBytes = (freedBytes ?? 0) + bytes;
          if (worktreesBytes !== undefined) worktreesBytes = Math.max(0, worktreesBytes - bytes);
        } else {
          // Freed an unknown amount: the total is unknown now, so it stops driving removals this pass
          // (a stale total would remove every candidate). Free space is re-probed below; the next pass rescans.
          worktreesBytes = undefined;
        }
        const space = probe(dir);
        const key = volumeOfProject.get(picked.projectId)!;
        if (space) volumes.set(key, { key, ...space });
        report('worktrees', picked.projectId);
      }

      // 3. Prune safe orphans in projects on short volumes (or all projects when overTotal/force).
      if (force || triggered()) {
        for (const [projectId, project] of opened) {
          if (project.aborted?.()) continue;
          const { shortVolumes, overTotal } = guardTriggers(state(), thresholds);
          const vol = volumeOfProject.get(projectId);
          const diskShort = force || (vol !== undefined && shortVolumes.has(vol));
          if (!force && !overTotal && !diskShort) continue;
          report('orphans', projectId);
          const pruned = await pruneOrphansFn(project, { diskShort, ...(force ? { explicit: true } : {}) }).catch(() => [] as string[]);
          if (pruned.length === 0) continue;
          const dir = dirOfProject.get(projectId)!;
          for (const runId of pruned) {
            orphans.push({ projectId, runId });
            const wtPath = join(dir, runId);
            const bytes = treeSize(wtPath);
            onReclaimed(dir, wtPath, bytes);
            if (bytes !== undefined) {
              freedBytes = (freedBytes ?? 0) + bytes;
              if (worktreesBytes !== undefined) worktreesBytes = Math.max(0, worktreesBytes - bytes);
            } else {
              worktreesBytes = undefined;
            }
          }
          const space = probe(dir);
          if (space && vol) volumes.set(vol, { key: vol, ...space });
          report('orphans', projectId);
        }
      }

      // 4. If still short (or forced), slim regenerable output & node_modules in kept settled trees.
      if (force || triggered()) {
        for (const [projectId, project] of opened) {
          if (project.aborted?.()) continue;
          // Automatic passes honour `worktreeRetention: 0` (never-reclaim), matching sweepWorktreeBacklog.
          if (!force && !await autoReclaimAllowed(project.root)) continue;
          const { shortVolumes, overTotal } = guardTriggers(state(), thresholds);
          const vol = volumeOfProject.get(projectId);
          const diskShort = force || (vol !== undefined && shortVolumes.has(vol));
          if (!force && !overTotal && !diskShort) continue;
          const settled = project.store.listRuns().filter((r) => isIdleReclaimable(r) && !project.isLive(r.id) && r.worktreePath && existsSync(r.worktreePath));
          if (settled.length === 0) continue;
          report('slimming', projectId);
          const inUse = await worktreesInUse(settled).catch(() => new Map<string, string>());
          const dir = dirOfProject.get(projectId)!;
          for (const run of settled) {
            if (project.aborted?.()) break;
            if (inUse.has(run.id) || !run.worktreePath) continue;
            const beforeSpace = probe(dir)?.freeBytes;
            const removed = await slimFn(run.worktreePath, { slimNodeModules: diskShort }).catch(() => [] as string[]);
            if (removed.length === 0) continue;
            slimmed.push({ projectId, runId: run.id, removed: removed.length });
            forgetDirSize(run.worktreePath);
            forgetDirSize(dir);
            worktreesBytes = undefined;
            const afterSpace = probe(dir);
            if (afterSpace && vol) {
              volumes.set(vol, { key: vol, ...afterSpace });
              if (beforeSpace !== undefined && afterSpace.freeBytes > beforeSpace) {
                freedBytes = (freedBytes ?? 0) + (afterSpace.freeBytes - beforeSpace);
              }
            }
            report('slimming', projectId);
            if (!force && !triggered()) break;
          }
          if (!force && !triggered()) break;
        }
      }
    } finally {
      for (const project of opened.values()) {
        try { await project.close?.(); } catch { /* best effort */ }
      }
    }
  }

  const tightest = [...volumes.values()].sort((a, b) => a.freeBytes - b.freeBytes)[0];
  const at = new Date(now()).toISOString();
  const totalRemoved = reclaimed.length + orphans.length;
  const status: DiskGuardStatus = {
    thresholds,
    checkedAt: at,
    ...(tightest ? { freeBytes: tightest.freeBytes, totalBytes: tightest.totalBytes } : {}),
    ...(worktreesBytes !== undefined ? { worktreesBytes } : {}),
    ...(totalRemoved > 0 || slimmed.length > 0 || agentExecPruned > 0
      ? { lastAction: { at, reclaimed: totalRemoved, ...(freedBytes !== undefined ? { freedBytes } : {}) } }
      : {}),
    ...(triggered() ? { warning: diskGuardWarning(worktreesBytes, totalRemoved) } : {}),
  };
  return { reclaimed, orphans, slimmed, agentExecPruned, ...(freedBytes !== undefined ? { freedBytes } : {}), status };
}

/**
 * The workspace-level guard: one pass at start (boot, after the retention sweep), then every
 * `intervalMs` on an unref'd timer. Passes never overlap. `status()` is what health and the
 * status route read — a pass that reclaimed nothing keeps the previous `lastAction`.
 */
export class DiskGuard {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<DiskGuardPass> | undefined;
  /** The pass in flight is an on-demand `reclaimFor`, not the periodic tick. */
  private runningOnDemand = false;
  /** Active user-triggered reclaim promise (`startReclaim` / `reclaimNow`). */
  private manualReclaim: Promise<DiskGuardPass> | undefined;
  private reclaimState: DiskGuardReclaimState = { state: 'idle' };
  private last: DiskGuardStatus = {};
  private stopped = false;

  constructor(
    private readonly deps: DiskGuardDeps,
    private readonly intervalMs = DISK_GUARD_INTERVAL_MS,
    private readonly log: (message: string) => void = () => {},
    private readonly onChange?: (status: DiskGuardStatus) => void,
  ) {}

  start(): void {
    if (this.timer || this.stopped) return;
    void this.runOnce();
    this.timer = setInterval(() => void this.runOnce(), this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  status(): DiskGuardStatus {
    const hasReclaim = this.reclaimState.state === 'running' || this.reclaimState.lastResult !== undefined;
    return hasReclaim ? { ...this.last, reclaim: this.reclaimState } : this.last;
  }

  runOnce(): Promise<DiskGuardPass> {
    if (this.running && !this.runningOnDemand) return this.running;
    // A tick during an on-demand pass still refreshes the status and retries refused tasks after it.
    if (this.running) return this.running.then(() => this.runOnce());
    return this.track(this.deps);
  }

  /**
   * Start a user-triggered workspace-wide reclaim (`POST /api/v1/workspace/disk-guard/reclaim`)
   * without blocking the HTTP response. If one is already running, returns `{ started: false }`
   * with the live running state instead of starting another pass.
   */
  startReclaim(): { started: boolean; promise: Promise<DiskGuardPass>; status: DiskGuardStatus } {
    if (this.manualReclaim && this.reclaimState.state === 'running') {
      return { started: false, promise: this.manualReclaim, status: this.status() };
    }
    const now = this.deps.now ?? Date.now;
    const startedAt = new Date(now()).toISOString();
    const prevLastResult = this.reclaimState.lastResult;
    this.reclaimState = {
      state: 'running',
      startedAt,
      step: 'scanning',
      reclaimed: 0,
      orphans: 0,
      slimmed: 0,
      agentExecPruned: 0,
      ...(prevLastResult ? { lastResult: prevLastResult } : {}),
    };
    this.onChange?.(this.status());

    let run: Promise<DiskGuardPass> | undefined;
    run = (async (): Promise<DiskGuardPass> => {
      try {
        while (this.running) await this.running;
        let failedErr: unknown;
        const pass = await this.track(
          this.deps,
          false,
          true,
          (progress) => {
            this.reclaimState = {
              state: 'running',
              startedAt,
              step: progress.step,
              ...(progress.currentProject !== undefined ? { currentProject: progress.currentProject } : {}),
              reclaimed: progress.reclaimed,
              orphans: progress.orphans,
              slimmed: progress.slimmed,
              agentExecPruned: progress.agentExecPruned,
              ...(progress.freedBytes !== undefined ? { freedBytes: progress.freedBytes } : {}),
              ...(prevLastResult ? { lastResult: prevLastResult } : {}),
            };
            this.onChange?.(this.status());
          },
          (err) => { failedErr = err; },
        );
        if (failedErr !== undefined) throw failedErr;
        this.reclaimState = {
          state: 'idle',
          lastResult: {
            at: new Date(now()).toISOString(),
            reclaimed: pass.reclaimed.length,
            orphans: pass.orphans.length,
            slimmed: pass.slimmed.length,
            agentExecPruned: pass.agentExecPruned,
            ...(pass.freedBytes !== undefined ? { freedBytes: pass.freedBytes } : {}),
          },
        };
        this.onChange?.(this.status());
        return pass;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.reclaimState = {
          state: 'idle',
          lastResult: {
            at: new Date(now()).toISOString(),
            reclaimed: this.reclaimState.reclaimed ?? 0,
            orphans: this.reclaimState.orphans ?? 0,
            slimmed: this.reclaimState.slimmed ?? 0,
            agentExecPruned: this.reclaimState.agentExecPruned ?? 0,
            ...(this.reclaimState.freedBytes !== undefined ? { freedBytes: this.reclaimState.freedBytes } : {}),
            error: message,
          },
        };
        this.onChange?.(this.status());
        return { reclaimed: [], orphans: [], slimmed: [], agentExecPruned: 0, status: this.status() };
      } finally {
        if (this.manualReclaim === run) this.manualReclaim = undefined;
      }
    })();
    this.manualReclaim = run;
    return { started: true, promise: run, status: this.status() };
  }

  /** User-triggered workspace-wide reclaim, awaited until completion. */
  async reclaimNow(): Promise<DiskGuardPass> {
    return this.startReclaim().promise;
  }

  /** Settings → Behaviour's automatic-reclaim switch as of now (on when the deps cannot say). */
  autoReclaimEnabled(): Promise<boolean> {
    return this.deps.autoReclaim ? this.deps.autoReclaim().catch(() => true) : Promise.resolve(true);
  }

  /**
   * The reclaim a task runs before it is refused for low disk (disk-space.ts `ensureDiskRoom`):
   * the same pass, aimed at `targetFreeBytes` only — no size trigger and no `du`, so it costs a
   * `statfs` per project until it has candidates. Queued behind a pass in flight. `undefined`
   * when automatic reclaim is off; `freedBytes` is the free-space gain the volume reports.
   */
  async reclaimFor(path: string, targetFreeBytes: number): Promise<DiskReclaim | undefined> {
    if (this.deps.autoReclaim && !await this.deps.autoReclaim().catch(() => true)) return undefined;
    while (this.running) await this.running;
    // The wait may have been long: a switch turned off meanwhile still wins.
    if (this.deps.autoReclaim && !await this.deps.autoReclaim().catch(() => true)) return undefined;
    // Another pass may still have started during that read: queue behind it again.
    while (this.running) await this.running;
    const probe = this.deps.probe ?? probeDiskSpace;
    const before = probe(path)?.freeBytes;
    const pass = await this.track({
      ...this.deps,
      thresholds: async () => ({ minFreePercent: 0, minFreeGb: targetFreeBytes / GIB, maxWorktreesGb: 0 }),
      size: async () => undefined,
    }, true);
    const after = probe(path)?.freeBytes;
    const freedBytes = before !== undefined && after !== undefined ? Math.max(0, after - before) : 0;
    return { removed: pass.reclaimed.length, freedBytes };
  }

  private track(
    deps: DiskGuardDeps,
    onDemand = false,
    force = false,
    onProgress?: (progress: DiskGuardProgress) => void,
    onError?: (err: unknown) => void,
  ): Promise<DiskGuardPass> {
    // Assigned before the pass's first await, so its `finally` always sees it.
    let running: Promise<DiskGuardPass> | undefined = undefined;
    this.runningOnDemand = onDemand;
    running = (async () => {
      try {
        const pass = await runDiskGuard(deps, { force, onProgress });
        const lastAction = pass.status.lastAction ?? this.last.lastAction;
        // An on-demand pass ran with its own target: keep the periodic pass's thresholds and warning.
        this.last = onDemand
          ? { ...this.last, ...(lastAction ? { lastAction } : {}) }
          : { ...pass.status, ...(lastAction ? { lastAction } : {}) };
        if (pass.reclaimed.length > 0) {
          this.log(`disk guard reclaimed ${pass.reclaimed.length} idle worktree(s), branch kept: ${pass.reclaimed.map((r) => r.runId.slice(0, 8)).join(', ')}`);
        }
        if (pass.orphans.length > 0) {
          this.log(`disk guard pruned ${pass.orphans.length} orphaned worktree(s)`);
        }
        if (pass.slimmed.length > 0) {
          this.log(`disk guard slimmed ${pass.slimmed.length} kept worktree(s)`);
        }
        if (pass.agentExecPruned > 0) {
          this.log(`disk guard pruned ${pass.agentExecPruned} stale agent-exec clone(s)`);
        }
        if (!onDemand) await this.retryRefused();
        if (!onProgress) this.onChange?.(this.status());
        return pass;
      } catch (err) {
        onError?.(err);
        return { reclaimed: [], orphans: [], slimmed: [], agentExecPruned: 0, status: this.last };
      } finally {
        if (this.running === running) this.running = undefined;
      }
    })();
    this.running = running;
    return running;
  }

  /**
   * Tasks a low-disk refusal stopped are Continued once the disk has room again (whoever freed
   * it). Only from the periodic pass, and only with headroom above the floor: a retry that would
   * be refused again is not tried.
   */
  private async retryRefused(): Promise<void> {
    if (this.deps.autoReclaim && !await this.deps.autoReclaim().catch(() => true)) return;
    const probe = this.deps.probe ?? probeDiskSpace;
    const roots = await this.deps.roots().catch(() => [] as GuardRoot[]);
    let retried = 0;
    for (const root of roots) {
      const space = probe(join(root.root, WORKTREES_DIR));
      if (!space || space.freeBytes < diskFloorBytes(space.totalBytes) + RETRY_HEADROOM_BYTES) continue;
      // Only already-open projects can retry refused runs; never open closed RunStores on healthy passes.
      const project = await this.deps.open(root.id, { openOnly: true }).catch(() => undefined);
      try {
        retried += (await project?.retryLowDiskRefused?.()) ?? 0;
      } catch {
        // One project's retry never stops the others.
      } finally {
        try { await project?.close?.(); } catch { /* best effort */ }
      }
    }
    if (retried > 0) this.log(`disk guard retried ${retried} task(s) stopped for low disk`);
  }
}

/** A low-disk refusal older than this is history, not a blocked task. */
const LOW_DISK_RETRY_WINDOW_MS = 7 * 86_400_000;

/** Automatic low-disk retries per run, counted on the record (`lowDiskRetries`). */
export const LOW_DISK_RETRY_LIMIT = 2;

/** Whether a run stopped by a low-disk refusal would be retried automatically: not a dispatched
 *  child (its parent already heard it failed), retries left. */
export function lowDiskRetryAllowed(run: Pick<RunRecord, 'dispatch' | 'lowDiskRetries'>): boolean {
  return !run.dispatch?.parentRunId && (run.lowDiskRetries ?? 0) < LOW_DISK_RETRY_LIMIT;
}

/** A run a low-disk refusal stopped, recent, not put away and with retries left: what
 *  `RunManager.retryLowDiskRefused` retries (and the guard never reclaims). */
export function isLowDiskRetryable(run: RunRecord, now: number): boolean {
  if (run.status !== 'failed' || run.archived || !isLowDiskRefusal(run.error) || !lowDiskRetryAllowed(run)) return false;
  const at = Date.parse(run.finishedAt ?? run.startedAt ?? '');
  return Number.isFinite(at) && now - at < LOW_DISK_RETRY_WINDOW_MS;
}

/** A direct user turn is a fresh epoch for the retry cap, like `autoResumeAttempts`. True when it reset. */
export function resetLowDiskRetriesOnUserTurn(
  store: { getRun(id: string): RunRecord | undefined; updateRun(id: string, patch: Partial<RunRecord>): unknown },
  runId: string,
  userTurn: boolean | undefined,
): boolean {
  if (!userTurn || store.getRun(runId)?.lowDiskRetries === undefined) return false;
  store.updateRun(runId, { lowDiskRetries: undefined });
  return true;
}

/** Free space above the refusal floor before a refused task is retried. */
export const RETRY_HEADROOM_BYTES = GIB;
