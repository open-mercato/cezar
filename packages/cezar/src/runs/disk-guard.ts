// The disk-space guard (spec 2026-11-19-worktree-disk-usage, decision 3). Each pass is one `statfs`
// per worktrees volume plus cached `du` sizes; only when a threshold is crossed does it open
// projects and reclaim idle trees, oldest activity first across every project, until back under.
// A pure planner decides the next tree; the enforcer only probes, reclaims and records.
import { join } from 'node:path';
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
import { folderSizeBytes, WORKTREES_DIR } from '../git-worktree.ts';
import type { RunRecord } from './store.ts';
import { isIdleReclaimable, reclaimSelectedWorktrees, storeActivity, type ReclaimOptions, type RetentionStore } from './retention.ts';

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
}

export interface DiskGuardDeps {
  /** Every registered project with a root on disk — the registry, never a context build. */
  roots: () => Promise<readonly GuardRoot[]>;
  /** Open one project to reclaim in it (builds its context); undefined when it cannot. */
  open: (id: string) => Promise<GuardProject | undefined>;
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
   *  Unknown: the free space its removal gave back stands in for it this pass, and the folder's
   *  cached total is dropped so the next pass rescans it once. */
  treeSize?: (path: string) => number | undefined;
  /** Reclaim these runs' trees; returns the ids reclaimed. Defaults to `reclaimSelectedWorktrees`.
   *  `diskShort`: the candidate's volume is below its floor (not merely over `maxWorktreesGb`). */
  reclaim?: (project: GuardProject, ids: readonly string[], opts: { diskShort: boolean }) => Promise<string[]>;
  /** Tell the cached sizes a tree of `bytes` under `worktreesDir` is gone. */
  reclaimed?: (worktreesDir: string, worktreePath: string, bytes: number | undefined) => void;
  now?: () => number;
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
}

export interface DiskGuardPass {
  reclaimed: { projectId: string; runId: string }[];
  status: DiskGuardStatus;
}

const defaultSize = (dir: string) => dirSizeForBackground(dir, folderSizeBytes);

function defaultReclaimed(worktreesDir: string, worktreePath: string, bytes: number | undefined): void {
  forgetDirSize(worktreePath);
  // An unknown amount freed leaves the folder's cached total wrong: drop it so the next pass rescans.
  if (bytes !== undefined) adjustCachedDirSize(worktreesDir, -bytes);
  else forgetDirSize(worktreesDir);
}

function defaultReclaim(project: GuardProject, ids: readonly string[], opts: { diskShort: boolean }): Promise<string[]> {
  // A short disk skips the grace period; the size cap alone keeps it. Content and in-use checks always hold.
  return reclaimSelectedWorktrees(project.root, project.store, ids, {
    isLive: project.isLive,
    ...(opts.diskShort ? { graceMs: 0 } : {}),
    activity: storeActivity(project.store),
    ...(project.lifecycle ? { lifecycle: project.lifecycle } : {}),
  });
}

/**
 * One guard pass. Never throws and never touches a live, pinned, scheduled or in-use run
 * (`reclaimSelectedWorktrees` re-checks each right before removal). Re-probes the volume and
 * subtracts the tree's cached size after every reclaim, and stops as soon as nothing is over.
 */
export async function runDiskGuard(deps: DiskGuardDeps): Promise<DiskGuardPass> {
  const probe = deps.probe ?? probeDiskSpace;
  const volumeKey = deps.volume ?? volumeOf;
  const size = deps.size ?? defaultSize;
  const treeSize = deps.treeSize ?? knownDirSize;
  const reclaim = deps.reclaim ?? defaultReclaim;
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
  let freedBytes: number | undefined;

  const triggered = () => {
    const { shortVolumes, overTotal } = guardTriggers(state(), thresholds);
    return overTotal || shortVolumes.size > 0;
  };

  // `autoReclaim` gates only what it added (the margin, `reclaimFor`, retries): the configured
  // thresholds reclaim as before it, and have their own off switch (0).
  if (triggered()) {
    // Only now pay for opening projects: the common pass ends above with a statfs and cached sizes.
    const opened = new Map<string, GuardProject>();
    const candidates: GuardCandidate[] = [];
    for (const root of roots) {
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
    let remaining = candidates;
    for (let next = nextGuardCandidate(state(), thresholds, remaining); next; next = nextGuardCandidate(state(), thresholds, remaining)) {
      const picked = next;
      remaining = remaining.filter((candidate) => candidate !== picked);
      const project = opened.get(picked.projectId)!;
      const path = project.store.listRuns().find((run) => run.id === picked.runId)?.worktreePath;
      // Never spawn a single-worktree `du` for a tree about to be removed (#3121): a tree the folder
      // scan does not know is measured by the free space its removal gave back, a `statfs` each side.
      const known = path ? treeSize(path) : undefined;
      const dir = dirOfProject.get(picked.projectId)!;
      const freeBefore = known === undefined ? probe(dir)?.freeBytes : undefined;
      const diskShort = picked.volume !== undefined && guardTriggers(state(), thresholds).shortVolumes.has(picked.volume);
      const done = await reclaim(project, [picked.runId], { diskShort }).catch(() => [] as string[]);
      if (!done.includes(picked.runId)) continue;
      reclaimed.push({ projectId: picked.projectId, runId: picked.runId });
      const freeAfter = freeBefore !== undefined ? probe(dir)?.freeBytes : undefined;
      // No gain seen says nothing (another writer, a deferred free): unknown, never "freed 0".
      const bytes = known ?? (freeBefore !== undefined && freeAfter !== undefined && freeAfter > freeBefore ? freeAfter - freeBefore : undefined);
      // The cached folder total is corrected only by a measured size; an estimate drops it to a rescan.
      if (path) onReclaimed(dir, path, known);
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
    }
  }

  const tightest = [...volumes.values()].sort((a, b) => a.freeBytes - b.freeBytes)[0];
  const at = new Date(now()).toISOString();
  const status: DiskGuardStatus = {
    thresholds,
    checkedAt: at,
    ...(tightest ? { freeBytes: tightest.freeBytes, totalBytes: tightest.totalBytes } : {}),
    ...(worktreesBytes !== undefined ? { worktreesBytes } : {}),
    ...(reclaimed.length > 0 ? { lastAction: { at, reclaimed: reclaimed.length, ...(freedBytes !== undefined ? { freedBytes } : {}) } } : {}),
    ...(triggered() ? { warning: diskGuardWarning(worktreesBytes, reclaimed.length) } : {}),
  };
  return { reclaimed, status };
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
  private last: DiskGuardStatus = {};
  private stopped = false;

  constructor(
    private readonly deps: DiskGuardDeps,
    private readonly intervalMs = DISK_GUARD_INTERVAL_MS,
    private readonly log: (message: string) => void = () => {},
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
    return this.last;
  }

  runOnce(): Promise<DiskGuardPass> {
    if (this.running && !this.runningOnDemand) return this.running;
    // A tick during an on-demand pass still refreshes the status and retries refused tasks after it.
    if (this.running) return this.running.then(() => this.runOnce());
    return this.track(this.deps);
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

  private track(deps: DiskGuardDeps, onDemand = false): Promise<DiskGuardPass> {
    // Assigned before the pass's first await, so its `finally` always sees it.
    let running: Promise<DiskGuardPass> | undefined = undefined;
    this.runningOnDemand = onDemand;
    running = (async () => {
      try {
        const pass = await runDiskGuard(deps);
        const lastAction = pass.status.lastAction ?? this.last.lastAction;
        // An on-demand pass ran with its own target: keep the periodic pass's thresholds and warning.
        this.last = onDemand
          ? { ...this.last, ...(lastAction ? { lastAction } : {}) }
          : { ...pass.status, ...(lastAction ? { lastAction } : {}) };
        if (pass.reclaimed.length > 0) {
          this.log(`disk guard reclaimed ${pass.reclaimed.length} idle worktree(s), branch kept: ${pass.reclaimed.map((r) => r.runId.slice(0, 8)).join(', ')}`);
        }
        if (!onDemand) await this.retryRefused();
        return pass;
      } catch {
        return { reclaimed: [], status: this.last };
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
      const project = await this.deps.open(root.id).catch(() => undefined);
      try {
        retried += (await project?.retryLowDiskRefused?.()) ?? 0;
      } catch {
        // One project's retry never stops the others.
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
