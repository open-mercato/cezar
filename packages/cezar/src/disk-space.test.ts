import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DU_TIMEOUT_MS } from './git-worktree.ts';
import {
  cachedChildSizes,
  cachedDirSize,
  DISK_SOFT_BYTES,
  diskFloorBytes,
  diskFloorRefusal,
  diskFullAgentErrorText,
  diskLevel,
  diskReclaimNote,
  dirSizeForBackground,
  ensureDiskRoom,
  isLowDiskRefusal,
  setLowDiskReclaimer,
  isDirSizePending,
  DIR_SIZE_SLOT_DEADLINE_MS,
  knownDirSize,
  isDiskFullError,
  lowDiskSpaceMessage,
  probeDiskSpace,
  resetDirSizeCacheForTests,
} from './disk-space.ts';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

describe('probeDiskSpace (9cdcedc3)', () => {
  it('answers for a path that does not exist yet, from its nearest existing ancestor', () => {
    const space = probeDiskSpace(join(tmpdir(), 'cez-disk-probe-never-created', 'worktrees'));
    expect(space).toBeDefined();
    expect(space!.totalBytes).toBeGreaterThan(0);
    expect(space!.freeBytes).toBeGreaterThanOrEqual(0);
  });
});

describe('diskFloorBytes / diskLevel', () => {
  it('is 1 GiB on a large volume and 2% on a small one', () => {
    expect(diskFloorBytes(1000 * GIB)).toBe(GIB);
    expect(diskFloorBytes(10 * GIB)).toBe(Math.floor(10 * GIB * 0.02));
  });

  it('is critical under the floor, low under the soft threshold, ok above it', () => {
    expect(diskLevel({ freeBytes: 500 * MIB, totalBytes: 500 * GIB })).toBe('critical');
    expect(diskLevel({ freeBytes: 2 * GIB, totalBytes: 500 * GIB })).toBe('low');
    expect(diskLevel({ freeBytes: DISK_SOFT_BYTES, totalBytes: 500 * GIB })).toBe('ok');
  });
});

describe('diskFloorRefusal', () => {
  it('refuses below the floor with the actionable message', () => {
    const probe = () => ({ freeBytes: 300 * MIB, totalBytes: 500 * GIB });
    expect(diskFloorRefusal('codex', '/w/t', probe)).toBe(lowDiskSpaceMessage('codex', '/w/t', 300 * MIB));
    expect(lowDiskSpaceMessage('codex', '/w/t', 300 * MIB)).toMatch(
      /^codex: cannot start — only 300 MB free on the disk holding \/w\/t\. .*Settings → Worktrees → Reclaim now.*then Continue\.$/,
    );
  });

  it('never blocks above the floor, nor when the probe cannot answer', () => {
    expect(diskFloorRefusal('codex', '/w', () => ({ freeBytes: 2 * GIB, totalBytes: 500 * GIB }))).toBeNull();
    expect(diskFloorRefusal('codex', '/w', () => undefined)).toBeNull();
  });
});

describe('ENOSPC agent error helper', () => {
  it('recognizes Node’s wording and the bare code', () => {
    expect(isDiskFullError('ENOSPC: no space left on device, write')).toBe(true);
    expect(isDiskFullError('write failed: No space left on device')).toBe(true);
    expect(isDiskFullError('rate limited')).toBe(false);
  });

  it('keeps the original text and adds free space plus the existing cleanup', () => {
    const text = diskFullAgentErrorText('ENOSPC: no space left on device, write', '/w', () => ({ freeBytes: 12 * MIB, totalBytes: GIB }));
    expect(text).toMatch(/^ENOSPC: no space left on device, write — the disk is full \(12 MB free now on the disk holding \/w\)\. Please free space — Settings → Worktrees/);
    expect(diskFullAgentErrorText('ENOSPC', undefined)).toMatch(/^ENOSPC — the disk is full\. Please/);
    expect(diskFullAgentErrorText('timeout', '/w')).toBeNull();
  });
});

describe('cachedDirSize', () => {
  afterEach(() => resetDirSizeCacheForTests());

  it('never awaits the sizer: undefined first, the cached value after, one sizer call per TTL', async () => {
    const sizer = vi.fn(async () => 42);
    expect(cachedDirSize('/w', sizer, 0)).toBeUndefined();
    await vi.waitFor(() => expect(cachedDirSize('/w', sizer)).toBe(42));
    expect(sizer).toHaveBeenCalledTimes(1);
  });

  it('treats an unmeasurable size (null, Windows) as unknown', async () => {
    const sizer = vi.fn(async () => null);
    cachedDirSize('/x', sizer);
    await vi.waitFor(() => expect(sizer).toHaveBeenCalled());
    await Promise.resolve();
    expect(cachedDirSize('/x', sizer)).toBeUndefined();
  });
});

describe('dirSizeForBackground', () => {
  afterEach(() => resetDirSizeCacheForTests());

  it('answers 0 for a worktrees directory that does not exist yet, without running du', async () => {
    const sizer = vi.fn(async () => null);
    expect(await dirSizeForBackground(join(tmpdir(), 'cez-no-such-worktrees-dir'), sizer)).toBe(0);
    expect(sizer).not.toHaveBeenCalled();
  });

  it('measures a never-measured dir now, but does not restart a failed du before its TTL', async () => {
    const dir = tmpdir();
    const sizer = vi.fn<(path: string) => Promise<number | null>>().mockResolvedValue(null);
    expect(await dirSizeForBackground(dir, sizer)).toBeUndefined();
    expect(await dirSizeForBackground(dir, sizer)).toBeUndefined();
    expect(sizer).toHaveBeenCalledTimes(1);
  });

  it('starts exactly one guard du while the panel\'s run is in flight and nothing is cached', async () => {
    const dir = tmpdir();
    cachedDirSize(dir, () => new Promise<number | null>(() => {}));
    const guard = vi.fn(async () => 4096);
    expect(await dirSizeForBackground(dir, guard)).toBe(4096);
    expect(guard).toHaveBeenCalledTimes(1);
  });

  it('never waits behind another sizer\'s queued du, nor trusts its failure', async () => {
    const dir = tmpdir();
    const panel = vi.fn<(path: string) => Promise<number | null>>(() => new Promise(() => {}));
    const guard = vi.fn(async () => 4096);
    cachedDirSize(dir, panel);
    expect(isDirSizePending(dir)).toBe(true);
    expect(await dirSizeForBackground(dir, guard)).toBe(4096);

    resetDirSizeCacheForTests();
    const failedPanel = vi.fn(async () => null);
    cachedDirSize(dir, failedPanel);
    await vi.waitFor(() => expect(isDirSizePending(dir)).toBe(false));
    expect(await dirSizeForBackground(dir, guard)).toBe(4096);
  });

  it('never waits behind other projects\' queued scans: the guard\'s own scan starts at once', async () => {
    const dir = tmpdir();
    const other = vi.fn<(path: string) => Promise<number | null>>(() => new Promise(() => {}));
    cachedDirSize('/proj-a/wts', other);
    cachedDirSize('/proj-b/wts', other);
    expect(other).toHaveBeenCalledTimes(1);
    const guard = vi.fn(async () => 4096);
    expect(await dirSizeForBackground(dir, guard)).toBe(4096);
    expect(other).toHaveBeenCalledTimes(1); // the queue itself is untouched
  });

  it('promotes its own scan when the same sizer already queued it behind another project', async () => {
    const dir = tmpdir();
    const sizer = vi.fn((path: string) => (path === dir ? Promise.resolve(2048) : new Promise<number | null>(() => {})));
    cachedDirSize('/proj-a/wts', sizer);
    cachedDirSize(dir, sizer); // queued behind /proj-a
    expect(sizer).toHaveBeenCalledTimes(1);
    expect(await dirSizeForBackground(dir, sizer)).toBe(2048);
    expect(sizer).toHaveBeenCalledTimes(2);
  });

  it('frees the slot and answers null when a sizer never settles (a du stuck in I/O)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const stuck = vi.fn(() => new Promise<number | null>(() => {}));
      const next = vi.fn(async () => 512);
      cachedDirSize('/stuck', stuck);
      cachedDirSize('/after', next);
      expect(next).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(DIR_SIZE_SLOT_DEADLINE_MS - 1);
      expect(next).not.toHaveBeenCalled();
      expect(isDirSizePending('/stuck')).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(isDirSizePending('/stuck')).toBe(false);
      expect(next).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(cachedDirSize('/after', next)).toBe(512));
      expect(knownDirSize('/stuck')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the slot free when a sizer throws synchronously', async () => {
    const throws = vi.fn(() => {
      throw new Error('spawn failed');
    });
    const next = vi.fn(async () => 256);
    cachedDirSize('/throws', throws as unknown as (path: string) => Promise<number | null>);
    cachedDirSize('/after-throw', next);
    await vi.waitFor(() => expect(cachedDirSize('/after-throw', next)).toBe(256));
    expect(isDirSizePending('/throws')).toBe(false);
    const later = vi.fn(async () => 128);
    cachedDirSize('/later', later);
    expect(later).toHaveBeenCalledTimes(1); // nothing active: starts at once
  });

  it('lets a slot deadline exceed du\'s own kill timeout', () => {
    expect(DIR_SIZE_SLOT_DEADLINE_MS).toBeGreaterThan(DU_TIMEOUT_MS);
  });

  it('runs at most one du at a time across different directories and deduplicates queued scans', async () => {
    let active = 0;
    let maxActive = 0;
    const resolvers = new Map<string, (bytes: number | null) => void>();
    const sizer = vi.fn((dir: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<number | null>((resolve) => {
        resolvers.set(dir, (bytes) => {
          active -= 1;
          resolve(bytes);
        });
      });
    });

    cachedDirSize('/proj-a/wts', sizer);
    cachedDirSize('/proj-b/wts', sizer);
    cachedDirSize('/proj-b/wts', sizer); // duplicate while queued
    cachedDirSize('/proj-c/wts', sizer);

    expect(sizer).toHaveBeenCalledTimes(1);
    expect(maxActive).toBe(1);
    expect(isDirSizePending('/proj-a/wts')).toBe(true);
    expect(isDirSizePending('/proj-b/wts')).toBe(true);
    expect(isDirSizePending('/proj-c/wts')).toBe(true);

    resolvers.get('/proj-a/wts')!(100);
    await vi.waitFor(() => expect(sizer).toHaveBeenCalledTimes(2));
    expect(maxActive).toBe(1);
    expect(cachedDirSize('/proj-a/wts', sizer)).toBe(100);

    resolvers.get('/proj-b/wts')!(200);
    await vi.waitFor(() => expect(sizer).toHaveBeenCalledTimes(3));
    expect(maxActive).toBe(1);
    expect(cachedDirSize('/proj-b/wts', sizer)).toBe(200);

    resolvers.get('/proj-c/wts')!(300);
    await vi.waitFor(() => expect(isDirSizePending('/proj-c/wts')).toBe(false));
    expect(maxActive).toBe(1);
    expect(sizer).toHaveBeenCalledTimes(3);
    expect(cachedDirSize('/proj-c/wts', sizer)).toBe(300);
  });

  it('resetDirSizeCacheForTests clears a stuck queue so subsequent scans proceed', async () => {
    cachedDirSize('/stuck', () => new Promise<number | null>(() => {}));
    resetDirSizeCacheForTests();
    const fresh = vi.fn(async () => 512);
    cachedDirSize('/fresh', fresh);
    await vi.waitFor(() => expect(cachedDirSize('/fresh', fresh)).toBe(512));
    expect(fresh).toHaveBeenCalledTimes(1);
  });
});

describe('cachedChildSizes rescan rule', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetDirSizeCacheForTests();
  });
  const folder = '/fixture/wts';
  const a = `${folder}/run-a`;
  const b = `${folder}/run-b`;

  it('rescans for a new worktree 60s after a successful scan, never on every request', async () => {
    const sizer = vi.fn(async (dir: string, onChild?: (child: string, bytes: number) => void) => {
      onChild?.(`${dir}/run-a`, 1024);
      return 1024;
    });
    const t0 = Date.now();
    cachedChildSizes(folder, [a], sizer, t0);
    await vi.waitFor(() => expect(isDirSizePending(folder)).toBe(false));
    expect(cachedChildSizes(folder, [a], sizer, t0).sizes).toEqual([1024]);

    cachedChildSizes(folder, [a, b], sizer, t0 + 1_000);
    cachedChildSizes(folder, [a, b], sizer, t0 + 30_000);
    expect(sizer).toHaveBeenCalledTimes(1);
    cachedChildSizes(folder, [a, b], sizer, t0 + 61_000);
    expect(sizer).toHaveBeenCalledTimes(2);
  });

  it('waits the full TTL after a failed scan', async () => {
    const sizer = vi.fn(async () => null);
    const t0 = Date.now();
    cachedChildSizes(folder, [a], sizer, t0);
    await vi.waitFor(() => expect(isDirSizePending(folder)).toBe(false));

    cachedChildSizes(folder, [a], sizer, t0 + 61_000);
    cachedChildSizes(folder, [a], sizer, t0 + 9 * 60_000);
    expect(sizer).toHaveBeenCalledTimes(1);
    cachedChildSizes(folder, [a], sizer, t0 + 10 * 60_000 + 1_000);
    expect(sizer).toHaveBeenCalledTimes(2);
  });

  it('reuses a slow scan for ten times its duration, even for a new worktree', async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const sizer = vi.fn(async (dir: string, onChild?: (child: string, bytes: number) => void) => {
      clock += 5 * 60_000; // a five-minute du
      onChild?.(`${dir}/run-a`, 1024);
      return 1024;
    });
    cachedChildSizes(folder, [a], sizer, clock);
    await vi.waitFor(() => expect(isDirSizePending(folder)).toBe(false));
    const done = clock;

    cachedChildSizes(folder, [a, b], sizer, done + 2 * 60_000);
    cachedChildSizes(folder, [a], sizer, done + 49 * 60_000);
    expect(sizer).toHaveBeenCalledTimes(1);
    cachedChildSizes(folder, [a], sizer, done + 51 * 60_000);
    expect(sizer).toHaveBeenCalledTimes(2);
  });

  it('backs off a slow scan that timed out or failed by ten times its duration', async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const sizer = vi.fn(async () => {
      clock += 2 * 60_000; // a du that ran into its 2-minute timeout
      return null;
    });
    cachedChildSizes(folder, [a], sizer, clock);
    await vi.waitFor(() => expect(isDirSizePending(folder)).toBe(false));
    const done = clock;

    cachedChildSizes(folder, [a], sizer, done + 10 * 60_000 + 1_000);
    cachedChildSizes(folder, [a], sizer, done + 19 * 60_000);
    expect(sizer).toHaveBeenCalledTimes(1);
    cachedChildSizes(folder, [a], sizer, done + 20 * 60_000 + 1_000);
    expect(sizer).toHaveBeenCalledTimes(2);
  });

  it('propagates parent scan duration to child cache entries so they honor idle backoff', async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const sizer = vi.fn(async (dir: string, onChild?: (child: string, bytes: number) => void) => {
      onChild?.(`${dir}/run-a`, 1024);
      clock += 5 * 60_000; // a five-minute scan
      return 1024;
    });
    cachedChildSizes(folder, [a], sizer, clock);
    await vi.waitFor(() => expect(isDirSizePending(folder)).toBe(false));
    const done = clock;

    expect(cachedDirSize(a, sizer, done + 20 * 60_000)).toBe(1024);
    expect(cachedDirSize(a, sizer, done + 49 * 60_000)).toBe(1024);
    expect(sizer).toHaveBeenCalledTimes(1);
    expect(cachedDirSize(a, sizer, done + 51 * 60_000)).toBe(1024);
    expect(sizer).toHaveBeenCalledTimes(2);
  });

  it('measures tookMs from when a queued scan actually starts, not queue wait time', async () => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let finishSlow!: (bytes: number | null) => void;
    const slowSizer = vi.fn(() => new Promise<number | null>((resolve) => { finishSlow = resolve; }));
    const fastSizer = vi.fn(async () => {
      clock += 100; // fast scan
      return 2048;
    });

    cachedDirSize('/slow-dir', slowSizer, clock);
    cachedDirSize('/fast-dir', fastSizer, clock);
    clock += 5 * 60_000; // slow scan holds the queue for 5 minutes
    finishSlow(4096);
    await vi.waitFor(() => expect(isDirSizePending('/fast-dir')).toBe(false));
    const doneFast = clock;

    // Fast scan should use the plain 10-minute TTL, not 50 minutes from the slow scan's queue wait.
    expect(cachedDirSize('/fast-dir', fastSizer, doneFast + 10 * 60_000 + 1_000)).toBe(2048);
    expect(fastSizer).toHaveBeenCalledTimes(2);
  });
});

describe('ensureDiskRoom (automatic low-disk reclaim)', () => {
  const total = 100 * GIB;
  afterEach(() => resetDirSizeCacheForTests());

  it('does nothing above the floor, and nothing without a registered reclaimer', async () => {
    const reclaimer = vi.fn(async () => ({ removed: 1, freedBytes: GIB }));
    const off = setLowDiskReclaimer(reclaimer);
    expect(await ensureDiskRoom('/repo', { probe: () => ({ freeBytes: 2 * GIB, totalBytes: total }) })).toBeUndefined();
    expect(reclaimer).not.toHaveBeenCalled();
    off();
    expect(await ensureDiskRoom('/repo', { probe: () => ({ freeBytes: 0, totalBytes: total }) })).toBeUndefined();
  });

  it('below the floor reclaims up to the floor plus the margin, notes it, and the refusal is lifted', async () => {
    let free = 700 * MIB;
    const probe = () => ({ freeBytes: free, totalBytes: total });
    const reclaimer = vi.fn(async (_path: string, _target: number) => { free += 4.2 * GIB; return { removed: 12, freedBytes: 4.2 * GIB }; });
    const off = setLowDiskReclaimer(reclaimer);
    const notes: string[] = [];
    await ensureDiskRoom('/repo', { probe, onReclaimed: (r) => notes.push(diskReclaimNote(r)) });
    off();
    expect(reclaimer).toHaveBeenCalledWith('/repo', 5 * GIB);
    expect(notes).toEqual(['Freed 4.2 GB by removing 12 finished worktrees (branches kept) — the disk was almost full']);
    expect(diskFloorRefusal('claude', '/repo', probe)).toBeNull();
  });

  it('still short after reclaiming: the refusal says what was reclaimed and that nothing more could go', async () => {
    let free = 100 * MIB;
    const probe = () => ({ freeBytes: free, totalBytes: total });
    const off = setLowDiskReclaimer(async () => { free += 300 * MIB; return { removed: 2, freedBytes: 300 * MIB }; });
    await ensureDiskRoom('/repo', { probe });
    off();
    const refusal = diskFloorRefusal('worktree', '/repo', probe)!;
    expect(refusal).toContain('only 400 MB free');
    expect(refusal).toContain('cezar removed 2 finished worktrees (freed 300 MB, branches kept) and nothing more could be freed safely');
    expect(isLowDiskRefusal(`step "task" failed: ${refusal}`)).toBe(true);
    expect(isLowDiskRefusal('ENOSPC: no space left on device')).toBe(false);
  });
});

describe('ensureDiskRoom backoff and per-volume memory', () => {
  const total = 100 * GIB;
  afterEach(() => resetDirSizeCacheForTests());

  it('does not repeat a pass that just fell short on the same volume, but still reports it short', async () => {
    let at = 0;
    const probe = () => ({ freeBytes: 100 * MIB, totalBytes: total });
    const reclaimer = vi.fn(async () => ({ removed: 0, freedBytes: 0 }));
    const off = setLowDiskReclaimer(reclaimer);
    const short = vi.fn();
    await ensureDiskRoom(tmpdir(), { probe, now: () => at, onStillShort: short });
    at = 30_000;
    await ensureDiskRoom(tmpdir(), { probe, now: () => at, onStillShort: short });
    expect(reclaimer).toHaveBeenCalledTimes(1);
    expect(short).toHaveBeenCalledTimes(2);
    at = 61_000;
    await ensureDiskRoom(tmpdir(), { probe, now: () => at, onStillShort: short });
    off();
    expect(reclaimer).toHaveBeenCalledTimes(2);
  });

  it('names a short reclaim in the refusal on its volume, without promising a retry', async () => {
    const probe = () => ({ freeBytes: 100 * MIB, totalBytes: total });
    const off = setLowDiskReclaimer(async () => ({ removed: 1, freedBytes: 10 * MIB }));
    await ensureDiskRoom(tmpdir(), { probe });
    off();
    expect(diskFloorRefusal('worktree', tmpdir(), probe)).toContain('Automatic reclaim:');
    expect(diskFloorRefusal('worktree', tmpdir(), probe)).not.toContain('retries itself');
  });
});

describe('ensureDiskRoom backoff after automatic reclaim was switched off', () => {
  afterEach(() => resetDirSizeCacheForTests());

  it('promises nothing once the setting reads off', async () => {
    let at = 0;
    let enabled = true;
    const probe = () => ({ freeBytes: 100 * MIB, totalBytes: 100 * GIB });
    const off = setLowDiskReclaimer(async () => ({ removed: 0, freedBytes: 0 }), async () => enabled);
    const short = vi.fn();
    await ensureDiskRoom(tmpdir(), { probe, now: () => at, onStillShort: short });
    expect(short).toHaveBeenCalledTimes(1);
    enabled = false;
    at = 10_000;
    expect(await ensureDiskRoom(tmpdir(), { probe, now: () => at, onStillShort: short })).toBeUndefined();
    off();
    expect(short).toHaveBeenCalledTimes(1);
  });
});
