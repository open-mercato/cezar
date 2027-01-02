import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { dirSizeForBackground, knownDirSize } from '../disk-space.ts';
import { createWorktree, localBranchExists } from '../git-worktree.ts';
import { resetWorktreeHoldersMemo } from '../worktree-in-use.ts';
import { RunStore, type RunRecord, type RunStatus } from './store.ts';
import {
  DiskGuard,
  diskGuardWarning,
  freeFloorBytes,
  isLowDiskRetryable,
  nextGuardCandidate,
  runDiskGuard,
  type DiskGuardDeps,
  type DiskGuardThresholds,
  type GuardProject,
} from './disk-guard.ts';

const GIB = 1024 ** 3;
const DEFAULTS: DiskGuardThresholds = { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 };

function run(id: string, status: RunStatus, lastActivity: string, extra: Partial<RunRecord> = {}): RunRecord {
  return { id, status, createdAt: lastActivity, worktreePath: `/repo/.ai/cezar/worktrees/${id}`, steps: [], ...extra } as unknown as RunRecord;
}

/** One project on one volume. Reclaiming a tree frees its size on the fake volume. */
function world(opts: {
  runs: RunRecord[];
  sizes: Record<string, number>;
  freeBytes: number;
  totalBytes?: number;
  live?: string[];
  thresholds?: DiskGuardThresholds;
}) {
  const runs = opts.runs;
  let free = opts.freeBytes;
  const reclaimCalls: string[] = [];
  const store = {
    listRuns: () => runs,
    updateRun: (id: string, patch: { worktreeReclaimedAt?: string }) => {
      const r = runs.find((x) => x.id === id)!;
      Object.assign(r, patch);
    },
  };
  const project: GuardProject = { id: 'p', root: '/repo', store, isLive: (id) => (opts.live ?? []).includes(id) };
  const worktreesDir = join('/repo', '.ai/cezar/worktrees');
  const sizeOf = (path: string) => {
    if (path === worktreesDir) return runs.filter((r) => !r.worktreeReclaimedAt).reduce((sum, r) => sum + (opts.sizes[r.id] ?? 0), 0);
    return opts.sizes[path.split('/').pop()!];
  };
  const deps: DiskGuardDeps = {
    roots: async () => [{ id: 'p', root: '/repo' }],
    open: async () => project,
    thresholds: async () => opts.thresholds ?? DEFAULTS,
    probe: () => ({ freeBytes: free, totalBytes: opts.totalBytes ?? 100 * GIB }),
    volume: () => 'vol',
    size: async (dir) => sizeOf(dir),
    treeSize: (path) => sizeOf(path),
    reclaim: async (_project, ids) => {
      const out: string[] = [];
      for (const id of ids) {
        reclaimCalls.push(id);
        const r = runs.find((x) => x.id === id)!;
        if (project.isLive(id)) continue;
        r.worktreeReclaimedAt = '2026-11-19T00:00:00.000Z';
        free += opts.sizes[id] ?? 0;
        out.push(id);
      }
      return out;
    },
    reclaimed: () => {},
    now: () => Date.parse('2026-11-19T12:00:00Z'),
  };
  return { deps, reclaimCalls, runs };
}

describe('freeFloorBytes', () => {
  it('uses the smaller of the percent and GB floors, each 0 = off', () => {
    expect(freeFloorBytes(100 * GIB, DEFAULTS)).toBe(5 * GIB);
    expect(freeFloorBytes(20 * GIB, DEFAULTS)).toBe(2 * GIB);
    expect(freeFloorBytes(100 * GIB, { ...DEFAULTS, minFreeGb: 0 })).toBe(10 * GIB);
    expect(freeFloorBytes(100 * GIB, { ...DEFAULTS, minFreePercent: 0, minFreeGb: 0 })).toBeUndefined();
  });
});

describe('freeFloorBytes with automatic low-disk reclaim', () => {
  it('raises an enabled free-space floor to the refusal floor plus the margin, and keeps 0 = off', () => {
    // 1 GiB refusal floor + 4 GiB margin on a large disk.
    expect(freeFloorBytes(100 * GIB, { ...DEFAULTS, minFreeGb: 2, lowDiskFloor: true })).toBe(5 * GIB);
    // Both free thresholds at 0 still mean the free-space trigger is off.
    expect(freeFloorBytes(100 * GIB, { minFreePercent: 0, minFreeGb: 0, maxWorktreesGb: 0, lowDiskFloor: true })).toBeUndefined();
    expect(freeFloorBytes(100 * GIB, { ...DEFAULTS, minFreeGb: 20, lowDiskFloor: true })).toBe(10 * GIB);
  });
});

describe('isLowDiskRetryable', () => {
  const now = Date.parse('2026-11-19T12:00:00Z');
  const refused = 'step "task" failed: claude: cannot start — only 700 MB free on the disk holding /repo. Please free space';
  it('picks a recent failed, unarchived run a low-disk refusal stopped', () => {
    expect(isLowDiskRetryable(run('a', 'failed', '', { error: refused, finishedAt: '2026-11-19T10:00:00Z' }), now)).toBe(true);
  });
  it('leaves other failures, archived, old and non-failed runs alone', () => {
    expect(isLowDiskRetryable(run('a', 'failed', '', { error: 'boom', finishedAt: '2026-11-19T10:00:00Z' }), now)).toBe(false);
    expect(isLowDiskRetryable(run('a', 'failed', '', { error: refused, archived: true, finishedAt: '2026-11-19T10:00:00Z' }), now)).toBe(false);
    expect(isLowDiskRetryable(run('a', 'failed', '', { error: refused, finishedAt: '2026-11-01T10:00:00Z' }), now)).toBe(false);
    expect(isLowDiskRetryable(run('a', 'waiting', '', { error: refused, finishedAt: '2026-11-19T10:00:00Z' }), now)).toBe(false);
  });
});

describe('nextGuardCandidate', () => {
  const candidates = [
    { projectId: 'a', runId: 'new', volume: 'v1', lastActivityMs: 3 },
    { projectId: 'a', runId: 'old', volume: 'v2', lastActivityMs: 1 },
    { projectId: 'b', runId: 'mid', volume: 'v1', lastActivityMs: 2 },
  ];
  it('picks nothing while under every threshold', () => {
    expect(nextGuardCandidate({ volumes: [{ key: 'v1', freeBytes: 50 * GIB, totalBytes: 100 * GIB }], worktreesBytes: GIB }, DEFAULTS, candidates)).toBeUndefined();
  });
  it('picks the oldest tree on the short volume', () => {
    const state = { volumes: [{ key: 'v1', freeBytes: GIB, totalBytes: 100 * GIB }, { key: 'v2', freeBytes: 50 * GIB, totalBytes: 100 * GIB }] };
    expect(nextGuardCandidate(state, DEFAULTS, candidates)?.runId).toBe('mid');
  });
  it('picks the oldest anywhere when the worktrees total is over', () => {
    expect(nextGuardCandidate({ volumes: [], worktreesBytes: 21 * GIB }, DEFAULTS, candidates)?.runId).toBe('old');
  });
});

describe('runDiskGuard', () => {
  it('does nothing and opens no project while under the thresholds', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: GIB }, freeBytes: 50 * GIB });
    const open = vi.fn(w.deps.open);
    const pass = await runDiskGuard({ ...w.deps, open });
    expect(pass.reclaimed).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    expect(pass.status.warning).toBeUndefined();
    expect(pass.status.worktreesBytes).toBe(GIB);
  });

  it('reclaims oldest activity first and stops once back under the threshold', async () => {
    const w = world({
      runs: [
        run('newest', 'review', '2026-11-18T00:00:00Z'),
        run('oldest', 'done', '2026-09-01T00:00:00Z'),
        run('middle', 'failed', '2026-10-01T00:00:00Z'),
      ],
      sizes: { newest: 2 * GIB, oldest: 2 * GIB, middle: 2 * GIB },
      freeBytes: 2 * GIB, // floor is 5 GB: two reclaims (→ 6 GB) are enough
    });
    const pass = await runDiskGuard(w.deps);
    expect(w.reclaimCalls).toEqual(['oldest', 'middle']);
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['oldest', 'middle']);
    expect(pass.status.warning).toBeUndefined();
    expect(pass.status.lastAction).toEqual({ at: '2026-11-19T12:00:00.000Z', reclaimed: 2, freedBytes: 4 * GIB });
  });

  it('sizes only worktrees folders: a candidate tree it is about to remove never gets a du', async () => {
    const w = world({
      runs: [run('a', 'done', '2026-01-01T00:00:00Z'), run('b', 'done', '2026-02-01T00:00:00Z')],
      sizes: { a: 2 * GIB, b: 2 * GIB },
      freeBytes: GIB,
    });
    const size = vi.fn(w.deps.size!);
    const pass = await runDiskGuard({ ...w.deps, size });
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['a', 'b']);
    expect(size.mock.calls.map(([dir]) => dir)).toEqual([join('/repo', '.ai/cezar/worktrees')]);
  });

  it('measures a tree its folder scan does not know, once, before removing it', async () => {
    const w = world({
      runs: [run('a', 'done', '2026-01-01T00:00:00Z'), run('b', 'done', '2026-02-01T00:00:00Z'), run('c', 'done', '2026-03-01T00:00:00Z')],
      sizes: { a: 2 * GIB, b: 2 * GIB, c: 18 * GIB },
      freeBytes: 500 * GIB,
      totalBytes: 1000 * GIB,
    });
    const size = vi.fn(w.deps.size!);
    const pass = await runDiskGuard({ ...w.deps, size, treeSize: () => undefined });
    expect(size.mock.calls.map(([dir]) => dir)).toEqual([join('/repo', '.ai/cezar/worktrees'), '/repo/.ai/cezar/worktrees/a']);
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['a']);
    expect(pass.status.worktreesBytes).toBe(20 * GIB);
    expect(pass.status.lastAction?.freedBytes).toBe(2 * GIB);
  });

  it('an unmeasurable tree drops the folder\'s cached total so the next pass rescans, and the warning says it reclaimed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cez-guard-'));
    try {
      const folder = join(root, '.ai/cezar/worktrees');
      mkdirSync(folder, { recursive: true });
      const tree = join(folder, 'a');
      mkdirSync(tree);
      const sizer = async (dir: string) => (dir === folder ? 30 * GIB : null);
      await dirSizeForBackground(folder, sizer);
      expect(knownDirSize(folder)).toBe(30 * GIB);
      const runs = [run('a', 'done', '2026-01-01T00:00:00Z', { worktreePath: tree })];
      const store = { listRuns: () => runs, updateRun: () => {} };
      const pass = await runDiskGuard({
        roots: async () => [{ id: 'p', root }],
        open: async () => ({ id: 'p', root, store, isLive: () => false }),
        thresholds: async () => DEFAULTS,
        probe: () => ({ freeBytes: GIB, totalBytes: 100 * GIB }), // still short after the reclaim
        volume: () => 'vol',
        size: (dir) => dirSizeForBackground(dir, sizer),
        treeSize: () => undefined,
        reclaim: async (_project, ids) => [...ids],
        now: () => Date.parse('2026-11-19T12:00:00Z'),
      });
      expect(pass.reclaimed.map((r) => r.runId)).toEqual(['a']);
      expect(knownDirSize(folder)).toBeUndefined();
      expect(pass.status.warning).toBe('Disk almost full — still short after reclaiming 1 task worktree');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('an unmeasurable tree makes the total unknown: no freedBytes, and the total stops driving removals', async () => {
    const w = world({
      runs: [run('a', 'done', '2026-01-01T00:00:00Z'), run('b', 'done', '2026-02-01T00:00:00Z'), run('c', 'done', '2026-03-01T00:00:00Z')],
      sizes: { a: 2 * GIB, b: 2 * GIB, c: 18 * GIB },
      freeBytes: 500 * GIB, // plenty free: only maxWorktreesGb is over
      totalBytes: 1000 * GIB,
    });
    const folder = join('/repo', '.ai/cezar/worktrees');
    const size = async (dir: string) => (dir === folder ? w.deps.size!(dir) : undefined);
    const pass = await runDiskGuard({ ...w.deps, size, treeSize: () => undefined });
    // Without the stop, the stale 22 GB total would remove every candidate.
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['a']);
    expect(pass.status.lastAction).toEqual({ at: '2026-11-19T12:00:00.000Z', reclaimed: 1 });
    expect(pass.status.worktreesBytes).toBeUndefined();
  });

  it('reclaims for the worktrees total, subtracting cached sizes', async () => {
    const w = world({
      runs: [run('a', 'done', '2026-01-01T00:00:00Z'), run('b', 'done', '2026-02-01T00:00:00Z'), run('c', 'done', '2026-03-01T00:00:00Z')],
      sizes: { a: 2 * GIB, b: 2 * GIB, c: 18 * GIB },
      freeBytes: 500 * GIB,
      totalBytes: 1000 * GIB,
    });
    const pass = await runDiskGuard(w.deps);
    // 22 GB > 20 GB: one 2 GB tree brings it to 20, which is not over.
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['a']);
    expect(pass.status.worktreesBytes).toBe(20 * GIB);
  });

  it('never touches active, live, pinned or scheduled runs', async () => {
    const w = world({
      runs: [
        run('running', 'running', '2026-01-01T00:00:00Z'),
        run('queued', 'queued', '2026-01-01T00:00:00Z'),
        run('parked', 'waiting', '2026-01-01T00:00:00Z'),
        run('pinned', 'done', '2026-01-01T00:00:00Z', { pinned: true }),
        run('waking', 'waiting', '2026-01-01T00:00:00Z', { monitoringWakeAt: '2026-11-20T00:00:00Z' }),
        run('idle', 'done', '2026-06-01T00:00:00Z'),
      ],
      sizes: { running: GIB, queued: GIB, parked: GIB, pinned: GIB, waking: GIB, idle: GIB },
      freeBytes: GIB,
      live: ['parked'],
    });
    const pass = await runDiskGuard(w.deps);
    expect(w.reclaimCalls).toEqual(['idle']);
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['idle']);
  });

  it('warns with the worktrees total when reclaiming is not enough', async () => {
    const w = world({
      runs: [run('active', 'running', '2026-01-01T00:00:00Z'), run('idle', 'done', '2026-01-01T00:00:00Z')],
      sizes: { active: 12 * GIB, idle: GIB },
      freeBytes: GIB,
    });
    const pass = await runDiskGuard(w.deps);
    expect(pass.reclaimed.map((r) => r.runId)).toEqual(['idle']);
    expect(pass.status.warning).toBe('Disk almost full — 12.0 GB in task worktrees');
    expect(pass.status.freeBytes).toBe(2 * GIB);
  });

  it('every threshold at 0 turns the guard off', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: 30 * GIB }, freeBytes: 0, thresholds: { minFreePercent: 0, minFreeGb: 0, maxWorktreesGb: 0 } });
    const pass = await runDiskGuard(w.deps);
    expect(pass.reclaimed).toEqual([]);
    expect(pass.status.warning).toBeUndefined();
  });
});

describe('DiskGuard', () => {
  it('reclaimFor re-reads the switch after waiting for a pass in flight', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: 2 * GIB }, freeBytes: 0.5 * GIB, thresholds: { minFreePercent: 0, minFreeGb: 0, maxWorktreesGb: 0 } });
    let on = true;
    const guard = new DiskGuard({ ...w.deps, autoReclaim: async () => on }, 60_000);
    const tick = guard.runOnce();
    const onDemand = guard.reclaimFor('/repo', 5 * GIB);
    on = false; // switched off while the periodic pass runs
    await tick;
    expect(await onDemand).toBeUndefined();
    expect(w.reclaimCalls).toEqual([]);
  });

  it('reclaimFor removes the oldest finished trees until the target is free, skipping a run about to be retried, and reports what it freed', async () => {
    const error = 'worktree: cannot start — only 1 MB free on the disk holding /repo';
    // A recent refusal is about to be retried and keeps its tree; one past the retry window does not.
    const refused = run('refused', 'failed', '2026-01-01T00:00:00Z', { error, finishedAt: '2026-11-19T10:00:00Z' });
    const stale = run('stale', 'failed', '2026-01-15T00:00:00Z', { error, finishedAt: '2026-01-20T00:00:00Z' });
    const w = world({
      runs: [refused, stale, run('old', 'done', '2026-02-01T00:00:00Z'), run('mid', 'done', '2026-03-01T00:00:00Z'), run('new', 'done', '2026-04-01T00:00:00Z'), run('live', 'running', '2026-01-01T00:00:00Z')],
      sizes: { refused: 9 * GIB, stale: 2 * GIB, old: 2 * GIB, mid: 2 * GIB, new: 2 * GIB, live: 9 * GIB },
      freeBytes: 0.5 * GIB,
      thresholds: { minFreePercent: 0, minFreeGb: 0, maxWorktreesGb: 0 },
    });
    const size = vi.fn(w.deps.size!);
    const guard = new DiskGuard({ ...w.deps, size }, 60_000);
    const result = await guard.reclaimFor('/repo', 3 * GIB);
    expect(w.reclaimCalls).toEqual(['stale', 'old']);
    expect(result).toEqual({ removed: 2, freedBytes: 4 * GIB });
    expect(size).not.toHaveBeenCalled();
    expect(guard.status().lastAction?.reclaimed).toBe(2);
  });

  it('a periodic tick during an on-demand pass still runs after it: status refresh and retries', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: 6 * GIB }, freeBytes: 0.5 * GIB });
    const retry = vi.fn(() => 1);
    const project = { ...(await w.deps.open('p'))!, retryLowDiskRefused: retry };
    const guard = new DiskGuard({ ...w.deps, open: async () => project }, 60_000);
    const onDemand = guard.reclaimFor('/repo', 5 * GIB);
    const tick = guard.runOnce();
    await onDemand;
    await tick;
    expect(retry).toHaveBeenCalledTimes(1);
    expect(guard.status().checkedAt).toBeDefined();
    expect(guard.status().thresholds).toEqual(DEFAULTS);
  });

  it('automatic reclaim off: no reclaim before a refusal and no retries, but the configured thresholds still reclaim', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: 2 * GIB }, freeBytes: 0.5 * GIB });
    const retry = vi.fn(() => 0);
    const guard = new DiskGuard({ ...w.deps, autoReclaim: async () => false, open: async () => ({ ...(await w.deps.open('p'))!, retryLowDiskRefused: retry }) }, 60_000);
    expect(await guard.reclaimFor('/repo', 5 * GIB)).toBeUndefined();
    expect(w.reclaimCalls).toEqual([]);
    await guard.runOnce();
    // The pre-existing guard (minFreeGb/minFreePercent) is not this switch's to turn off.
    expect(w.reclaimCalls).toEqual(['a']);
    expect(retry).not.toHaveBeenCalled();
  });

  it('automatic reclaim off: the threshold pass also reclaims a refused run, since nothing will retry it', async () => {
    const error = 'worktree: cannot start — only 1 MB free on the disk holding /repo';
    const w = world({ runs: [run('refused', 'failed', '2026-01-01T00:00:00Z', { error, finishedAt: '2026-11-18T12:00:00Z' })], sizes: { refused: 2 * GIB }, freeBytes: 0.5 * GIB });
    await new DiskGuard({ ...w.deps, autoReclaim: async () => false }, 60_000).runOnce();
    expect(w.reclaimCalls).toEqual(['refused']);
  });

  it('retries refused tasks after a periodic pass leaves room above the floor, not before', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: 6 * GIB }, freeBytes: 0.5 * GIB });
    const retry = vi.fn(() => 1);
    const project = { ...(await w.deps.open('p'))!, retryLowDiskRefused: retry };
    const guard = new DiskGuard({ ...w.deps, open: async () => project }, 60_000);
    await guard.reclaimFor('/repo', 5 * GIB);
    expect(retry).not.toHaveBeenCalled();
    await guard.runOnce();
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('keeps the last action across passes that reclaim nothing, and stops its timer', async () => {
    const w = world({ runs: [run('a', 'done', '2026-01-01T00:00:00Z')], sizes: { a: GIB }, freeBytes: 4.5 * GIB });
    const guard = new DiskGuard(w.deps, 60_000);
    await guard.runOnce();
    expect(guard.status().lastAction?.reclaimed).toBe(1);
    await guard.runOnce();
    expect(guard.status().lastAction?.reclaimed).toBe(1);
    expect(guard.status().warning).toBeUndefined();
    guard.start();
    guard.stop();
  });

  it('words the warning without a size when none is known', () => {
    expect(diskGuardWarning(undefined)).toBe('Disk almost full — task worktrees could not be reclaimed');
    expect(diskGuardWarning(undefined, 1)).toBe('Disk almost full — still short after reclaiming 1 task worktree');
    expect(diskGuardWarning(undefined, 3)).toBe('Disk almost full — still short after reclaiming 3 task worktrees');
  });

  it('never rounds a small worktrees total up to a gigabyte it does not hold', () => {
    expect(diskGuardWarning(48 * 1024)).toBe('Disk almost full — under 1 GB in task worktrees');
    expect(diskGuardWarning(17.4 * 1024 ** 3)).toBe('Disk almost full — 17.0 GB in task worktrees');
  });
});

// PR #2657 review: the guard's own reclaim goes through the real removal verdict — no grace
// period while the disk is short, but user work and commits off the kept branch still stay.
describe('runDiskGuard through the real removal verdict', () => {
  const exec = promisify(execFile);
  const GIT_ID = ['-c', 'user.name=test', '-c', 'user.email=test@local'];

  /** Two finished trees an hour old (inside the 24 h grace): one committed, one with uncommitted work. */
  async function seedRepo() {
    const repo = mkdtempSync(join(tmpdir(), 'cez-guard-'));
    await exec('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    writeFileSync(join(repo, '.gitignore'), '.ai/cezar/\n');
    writeFileSync(join(repo, 'base.txt'), 'base\n');
    await exec('git', ['add', '-A'], { cwd: repo });
    await exec('git', [...GIT_ID, 'commit', '-q', '-m', 'base'], { cwd: repo });
    mkdirSync(join(repo, '.ai/cezar'), { recursive: true });
    const store = RunStore.open(join(repo, '.ai/cezar'));
    const seed = async (file: string) => {
      const created = store.createRun({ title: file, workflow: 'w', task: 't', steps: [] });
      const wt = await createWorktree(repo, created.id, 'main');
      writeFileSync(join(wt.path, file), 'x\n');
      await exec('git', ['add', '-A'], { cwd: wt.path });
      await exec('git', [...GIT_ID, 'commit', '-q', '-m', file], { cwd: wt.path });
      const at = new Date(Date.now() - 60 * 60_000).toISOString(); // an hour ago: inside the 24 h grace
      return store.updateRun(created.id, { status: 'done', createdAt: at, startedAt: at, finishedAt: at, worktreePath: wt.path, branch: wt.branch, baseBranch: 'main' })!;
    };
    const committed = await seed('committed.txt');
    const dirty = await seed('dirty.txt');
    writeFileSync(join(dirty.worktreePath!, 'base.txt'), 'edited\n');
    const project: GuardProject = { id: 'p', root: repo, store, isLive: () => false };
    return { repo, store, committed, dirty, project };
  }

  it('removes recent trees whose commits are on their kept branch, keeps uncommitted work', async () => {
    const { repo, store, committed, dirty, project } = await seedRepo();
    try {
      const pass = await runDiskGuard({
        roots: async () => [{ id: 'p', root: repo }],
        open: async () => project,
        thresholds: async () => DEFAULTS,
        probe: () => ({ freeBytes: GIB, totalBytes: 100 * GIB }), // always short
        volume: () => 'vol',
        size: async () => GIB,
        reclaimed: () => {},
      });
      expect(pass.reclaimed.map((r) => r.runId)).toEqual([committed.id]);
      expect(existsSync(committed.worktreePath!)).toBe(false);
      expect(await localBranchExists(repo, committed.branch!)).toBe(true);
      expect(existsSync(join(dirty.worktreePath!, 'base.txt'))).toBe(true);
      store.flush();
    } finally {
      rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    }
  });
  it('keeps the grace period when only the worktrees total is over and the disk has room', async () => {
    const { repo, store, committed, project } = await seedRepo();
    try {
      const pass = await runDiskGuard({
        roots: async () => [{ id: 'p', root: repo }],
        open: async () => project,
        thresholds: async () => DEFAULTS,
        probe: () => ({ freeBytes: 90 * GIB, totalBytes: 100 * GIB }), // plenty free
        volume: () => 'vol',
        size: async () => 30 * GIB, // over maxWorktreesGb
        reclaimed: () => {},
      });
      expect(pass.reclaimed).toEqual([]);
      expect(existsSync(committed.worktreePath!)).toBe(true);
      store.flush();
    } finally {
      rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('reclaimNow forces reclaim even with healthy free space, skips live/pinned/waiting/in-use trees in step 4, and closes opened projects', async () => {
    const { repo, store, committed, dirty, project } = await seedRepo();
    const seedExtra = async (name: string, patch: Partial<RunRecord>) => {
      const created = store.createRun({ title: name, workflow: 'w', task: 't', steps: [] });
      const wt = await createWorktree(repo, created.id, 'main');
      writeFileSync(join(wt.path, '.gitignore'), 'dist/\nnode_modules/\n.ai/cezar/\n');
      mkdirSync(join(wt.path, 'dist'), { recursive: true });
      writeFileSync(join(wt.path, 'dist/bundle.js'), 'bundle');
      const at = new Date(Date.now() - 60 * 60_000).toISOString();
      return store.updateRun(created.id, {
        status: 'done', createdAt: at, startedAt: at, finishedAt: at, worktreePath: wt.path, branch: wt.branch, baseBranch: 'main', ...patch,
      })!;
    };
    const pinned = await seedExtra('pinned', { pinned: true });
    const waiting = await seedExtra('waiting', { status: 'waiting' });
    const liveRun = await seedExtra('live', { status: 'done' });
    const inUseRun = await seedExtra('inuse', { status: 'done' });
    writeFileSync(join(inUseRun.worktreePath!, 'base.txt'), 'dirty-in-use\n');
    const holderProc = process.platform === 'darwin' || process.platform === 'linux'
      ? spawn('sleep', ['30'], { cwd: inUseRun.worktreePath!, stdio: 'ignore' })
      : undefined;
    if (holderProc) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      resetWorktreeHoldersMemo();
    }
    try {
      // Create an orphan worktree and regenerable dist + node_modules inside the kept dirty tree
      const orphanId = '99999999-9999-4999-8999-999999999999';
      const orphanWt = await createWorktree(repo, orphanId, 'main');
      writeFileSync(join(dirty.worktreePath!, '.gitignore'), 'dist/\nnode_modules/\n.ai/cezar/\n');
      mkdirSync(join(dirty.worktreePath!, 'dist'), { recursive: true });
      writeFileSync(join(dirty.worktreePath!, 'dist/bundle.js'), 'bundle');
      mkdirSync(join(dirty.worktreePath!, 'node_modules/pkg'), { recursive: true });
      writeFileSync(join(dirty.worktreePath!, 'node_modules/pkg/index.js'), 'pkg');

      let closed = false;
      let agentPruned = false;
      const openCalls: Array<{ id: string; openOnly?: boolean }> = [];
      const guard = new DiskGuard({
        roots: async () => [{ id: 'p', root: repo }],
        open: async (id, opts) => {
          openCalls.push({ id, openOnly: opts?.openOnly });
          return { ...project, isLive: (runId) => runId === liveRun.id, close: () => { closed = true; } };
        },
        thresholds: async () => DEFAULTS,
        // Healthy free space (90 GiB free, 1 GiB worktrees): only `force: true` triggers reclaim.
        probe: () => ({ freeBytes: 90 * GIB, totalBytes: 100 * GIB }),
        volume: () => 'vol',
        size: async () => GIB,
        pruneAgentExec: async () => { agentPruned = true; return { removed: ['fake-test.mjs'], freedBytes: 1024 }; },
        reclaimed: () => {},
      }, 60_000);

      const pass = await guard.reclaimNow();
      expect(pass.reclaimed).toEqual([{ projectId: 'p', runId: committed.id }]);
      expect(existsSync(committed.worktreePath!)).toBe(false);
      expect(pass.orphans).toEqual([{ projectId: 'p', runId: orphanId }]);
      expect(existsSync(orphanWt.path)).toBe(false);
      expect(pass.slimmed.map((s) => s.runId)).toEqual([dirty.id]);
      expect(existsSync(join(dirty.worktreePath!, 'dist'))).toBe(false);
      expect(existsSync(join(dirty.worktreePath!, 'node_modules'))).toBe(false);
      expect(existsSync(join(dirty.worktreePath!, 'base.txt'))).toBe(true);
      // Step 4 must skip pinned, waiting, live, and in-use worktrees
      expect(existsSync(join(pinned.worktreePath!, 'dist/bundle.js'))).toBe(true);
      expect(existsSync(join(waiting.worktreePath!, 'dist/bundle.js'))).toBe(true);
      expect(existsSync(join(liveRun.worktreePath!, 'dist/bundle.js'))).toBe(true);
      if (holderProc) expect(existsSync(join(inUseRun.worktreePath!, 'dist/bundle.js'))).toBe(true);
      expect(agentPruned).toBe(true);
      expect(pass.agentExecPruned).toBe(1);
      expect(closed).toBe(true);
      // retryRefused() called open with openOnly: true
      expect(openCalls.some((c) => c.openOnly === true)).toBe(true);
      store.flush();
    } finally {
      if (holderProc) {
        holderProc.kill('SIGKILL');
        await new Promise((resolve) => holderProc.once('exit', resolve));
        resetWorktreeHoldersMemo();
      }
      rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    }
  }, 15_000);

  it('automatic pass skips kept-tree slimming when worktreeRetention is 0 (never-reclaim)', async () => {
    const { repo, store, dirty, project } = await seedRepo();
    try {
      writeFileSync(join(repo, '.ai/cezar/config.json'), JSON.stringify({ worktreeRetention: 0 }));
      writeFileSync(join(dirty.worktreePath!, '.gitignore'), 'dist/\n.ai/cezar/\n');
      mkdirSync(join(dirty.worktreePath!, 'dist'), { recursive: true });
      writeFileSync(join(dirty.worktreePath!, 'dist/bundle.js'), 'bundle');
      const pass = await runDiskGuard({
        roots: async () => [{ id: 'p', root: repo }],
        open: async () => project,
        thresholds: async () => DEFAULTS,
        probe: () => ({ freeBytes: GIB, totalBytes: 100 * GIB }),
        volume: () => 'vol',
        size: async () => GIB,
        reclaimed: () => {},
      });
      expect(pass.slimmed).toEqual([]);
      expect(existsSync(join(dirty.worktreePath!, 'dist/bundle.js'))).toBe(true);
      store.flush();
    } finally {
      rmSync(repo, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('startReclaim exposes live progress, guards against concurrent starts, and records lastResult or error', async () => {
    let releaseReclaim!: () => void;
    const reclaimBlocked = new Promise<void>((resolve) => { releaseReclaim = resolve; });
    const w = world({
      runs: [run('a', 'done', '2026-11-10T00:00:00Z')],
      sizes: { a: 2 * GIB },
      freeBytes: 50 * GIB,
    });
    const reclaimCalls: string[] = [];
    const seenSnapshots: Array<NonNullable<ReturnType<DiskGuard['status']>['reclaim']>> = [];
    const guard = new DiskGuard(
      {
        ...w.deps,
        reclaim: async (project, ids, opts) => {
          reclaimCalls.push(...ids);
          await reclaimBlocked;
          return w.deps.reclaim!(project, ids, opts);
        },
      },
      60_000,
      () => {},
      (st) => { if (st.reclaim) seenSnapshots.push(structuredClone(st.reclaim)); },
    );

    const first = guard.startReclaim();
    expect(first.started).toBe(true);
    expect(first.status.reclaim?.state).toBe('running');
    expect(first.status.reclaim?.startedAt).toBeDefined();

    // Concurrent start while running must NOT launch another pass
    const second = guard.startReclaim();
    expect(second.started).toBe(false);
    expect(second.status.reclaim?.state).toBe('running');

    releaseReclaim();
    await first.promise;

    expect(reclaimCalls).toEqual(['a']);
    expect(guard.status().reclaim?.state).toBe('idle');
    expect(guard.status().reclaim?.lastResult).toEqual(expect.objectContaining({
      reclaimed: 1,
      orphans: 0,
      slimmed: 0,
      agentExecPruned: 0,
      freedBytes: 2 * GIB,
    }));
    // Intermediate progress updates from runDiskGuard must report currentProject, step, and freedBytes
    expect(seenSnapshots).toEqual(expect.arrayContaining([
      expect.objectContaining({
        state: 'running',
        step: 'worktrees',
        currentProject: 'p',
        reclaimed: 1,
        freedBytes: 2 * GIB,
      }),
    ]));
    expect(seenSnapshots[seenSnapshots.length - 1]?.state).toBe('idle');

    // Error path: records plain error message in lastResult
    const failing = new DiskGuard({
      ...w.deps,
      thresholds: async () => { throw new Error('disk config unreadable'); },
    }, 60_000);
    await failing.reclaimNow();
    expect(failing.status().reclaim?.state).toBe('idle');
    expect(failing.status().reclaim?.lastResult?.error).toBe('disk config unreadable');
  });

  it('a failed manual reclaim does not reject the shared running promise for queued reclaimFor or tick', async () => {
    let releaseFail!: () => void;
    const failBlocked = new Promise<void>((resolve) => { releaseFail = resolve; });
    const w = world({
      runs: [run('a', 'done', '2026-11-10T00:00:00Z')],
      sizes: { a: 3 * GIB },
      freeBytes: 1 * GIB,
    });
    let thresholdCalls = 0;
    const guard = new DiskGuard(
      {
        ...w.deps,
        thresholds: async () => {
          thresholdCalls += 1;
          if (thresholdCalls === 1) {
            await failBlocked;
            throw new Error('simulated manual failure');
          }
          return { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 };
        },
      },
      60_000,
    );

    const manual = guard.startReclaim();
    expect(manual.started).toBe(true);

    // Queue both a low-disk reclaimFor() and a periodic runOnce() behind the failing manual pass.
    const queuedReclaimFor = guard.reclaimFor('/p/worktrees', 4 * GIB);
    const queuedTick = guard.runOnce();

    releaseFail();

    const [manualPass, forResult] = await Promise.all([manual.promise, queuedReclaimFor, queuedTick]);
    expect(manualPass.reclaimed).toEqual([]);
    expect(guard.status().reclaim?.state).toBe('idle');
    expect(guard.status().reclaim?.lastResult?.error).toBe('simulated manual failure');
    // reclaimFor still ran its own pass and reclaimed the candidate instead of aborting on the manual failure
    expect(forResult).toEqual({ removed: 1, freedBytes: 3 * GIB });
  });
});
