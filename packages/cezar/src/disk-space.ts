// Free-space awareness (telemetry 9cdcedc3: `codex: ENOSPC: no space left on device, write`).
// Every task owns a full worktree, so cezar is a likely contributor to a full disk. This module
// probes the volume cheaply (one `statfs`), names the floor below which an agent must not start,
// and words the one actionable message the spawn guard, health and the ENOSPC error share.
// Cleanup is NOT invented here: worktree retention (#483, runs/retention.ts) already reclaims
// finished tasks' worktrees, so every message points at it.
import * as fs from 'node:fs';
import { dirname, resolve } from 'node:path';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** Below this an agent is refused: 1 GiB, or 2% of the volume when that is smaller (a small
 *  disk must not be blocked forever by a floor sized for a large one). */
export function diskFloorBytes(totalBytes: number): number {
  return Math.min(GIB, Math.floor(totalBytes * 0.02));
}

/** Below this health warns, without blocking anything. */
export const DISK_SOFT_BYTES = 5 * GIB;

export interface DiskSpace {
  freeBytes: number;
  totalBytes: number;
}

export type DiskLevel = 'ok' | 'low' | 'critical';

export function diskLevel(space: DiskSpace): DiskLevel {
  if (space.freeBytes < diskFloorBytes(space.totalBytes)) return 'critical';
  return space.freeBytes < DISK_SOFT_BYTES ? 'low' : 'ok';
}

/** The nearest existing ancestor of `path` — the worktrees dir may not exist yet, but the
 *  volume it will live on does. */
function existingAncestor(path: string): string {
  let current = resolve(path);
  while (!fs.existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

/**
 * Free and total bytes on the volume holding `path`, or `undefined` where `statfs` is missing
 * (Node < 18.15) or fails. One syscall; never throws — a probe that cannot answer never blocks.
 */
export function probeDiskSpace(path: string): DiskSpace | undefined {
  const statfsSync = (fs as { statfsSync?: typeof fs.statfsSync }).statfsSync;
  if (typeof statfsSync !== 'function') return undefined;
  try {
    const stats = statfsSync(existingAncestor(path));
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) return undefined;
    return { freeBytes, totalBytes };
  } catch {
    return undefined;
  }
}

export function formatBytes(bytes: number): string {
  return bytes >= GIB ? `${(bytes / GIB).toFixed(1)} GB` : `${Math.max(0, Math.round(bytes / MIB))} MB`;
}

/** Where the existing cleanup lives (#483). */
const RECLAIM_HINT =
  "free space — Settings → Worktrees → Reclaim now removes finished tasks' worktrees (their branches are kept), and deleting old tasks removes theirs — then Continue";

/** What a run refused at spawn reports. */
export function lowDiskSpaceMessage(backend: string, path: string, freeBytes: number): string {
  return `${backend}: cannot start — only ${formatBytes(freeBytes)} free on the disk holding ${path}. Please ${RECLAIM_HINT}.`;
}

/** The pre-spawn verdict: an error message below the floor, else `null` (also when the probe
 *  cannot answer — never block on an unknown). */
export function diskFloorRefusal(backend: string, path: string, probe = probeDiskSpace): string | null {
  const space = probe(path);
  if (!space || space.freeBytes >= diskFloorBytes(space.totalBytes)) return null;
  return lowDiskSpaceMessage(backend, path, space.freeBytes);
}

/** An agent error that is the disk running out (Node's `ENOSPC` wording or the code itself). */
export function isDiskFullError(text: string): boolean {
  return /\bENOSPC\b|no space left on device/i.test(text);
}

/**
 * The actionable text for an ENOSPC agent error, or `null` when `text` is not one. For the
 * agent-error classifier (runs/failure-kind.ts, owned elsewhere) to adopt: it keeps the original
 * error and adds the free space now (when `path` is given and probe-able) and the cleanup hint.
 */
export function diskFullAgentErrorText(text: string, path?: string, probe = probeDiskSpace): string | null {
  if (!isDiskFullError(text)) return null;
  const space = path ? probe(path) : undefined;
  const where = space ? ` (${formatBytes(space.freeBytes)} free now on the disk holding ${path})` : '';
  return `${text.trim()} — the disk is full${where}. Please ${RECLAIM_HINT}.`;
}

/** How long a size is reused, a failed one (`null`) included: `du` over many checkouts is seconds
 *  of I/O, and a `du` that failed or timed out would fail again on the very next pass. */
const SIZE_TTL_MS = 10 * 60_000;
/** A size is also reused for this many times its own scan's duration: a `du` taking minutes over
 *  dozens of worktrees would otherwise run most of the time on a 10-minute TTL. */
const SCAN_IDLE_FACTOR = 10;
/** `onChild` receives each direct child's size from the same scan (`folderSizeBytes`). */
type Sizer = (path: string, onChild?: (child: string, bytes: number) => void) => Promise<number | null>;
const sizeCache = new Map<string, { at: number; bytes: number | null; sizer?: Sizer; tookMs?: number }>();
/** In-flight `du` per dir and per sizer: one scan per dir at a time. */
const sizeInFlight = new Map<string, Map<Sizer, Promise<number | null>>>();

function refreshDirSize(dir: string, sizer: Sizer): Promise<number | null> {
  dir = resolve(dir);
  const runs = sizeInFlight.get(dir) ?? new Map<Sizer, Promise<number | null>>();
  const running = runs.get(sizer);
  if (running) return running;
  const started = Date.now();
  const next = sizer(dir, (child, bytes) => sizeCache.set(resolve(child), { at: Date.now(), bytes, sizer }))
    .catch(() => null)
    .then((bytes) => {
      const at = Date.now();
      // A failed or timed-out scan keeps the plain TTL: its duration says nothing about a retry.
      sizeCache.set(dir, { at, bytes, sizer, ...(bytes !== null ? { tookMs: Math.max(0, at - started) } : {}) });
      return bytes;
    })
    .finally(() => {
      runs.delete(sizer);
      if (runs.size === 0 && sizeInFlight.get(dir) === runs) sizeInFlight.delete(dir);
    });
  runs.set(sizer, next);
  sizeInFlight.set(dir, runs);
  return next;
}

/**
 * The cached size of `dir`, refreshed in the BACKGROUND when older than `maxAgeMs` — never
 * awaited, so a request path pays nothing; the first call answers `undefined`. `sizer` is
 * `folderSizeBytes` (POSIX `du`, `null` on Windows), passed in so this module stays free of git.
 */
export function cachedDirSize(dir: string, sizer: Sizer, now = Date.now(), maxAgeMs = SIZE_TTL_MS): number | undefined {
  dir = resolve(dir);
  const hit = sizeCache.get(dir);
  if (!hit || now - hit.at > Math.max(maxAgeMs, (hit.tookMs ?? 0) * SCAN_IDLE_FACTOR)) void refreshDirSize(dir, sizer);
  return hit?.bytes ?? undefined;
}

/** A size already known for `path` — its own scan or its parent folder's — never starting a `du`. */
export function knownDirSize(path: string): number | undefined {
  return sizeCache.get(resolve(path))?.bytes ?? undefined;
}

/** A worktree created after the last scan: rescan sooner than the TTL, but not on every request. */
const NEW_CHILD_RESCAN_MS = 60_000;

/**
 * Sizes of `paths` (worktrees) from ONE cached scan of their parent `folder`, refreshed in the
 * background; `pending` while that scan runs and some size is still unknown. Never awaits.
 */
export function cachedChildSizes(
  folder: string,
  paths: readonly string[],
  sizer: Sizer,
  now = Date.now(),
): { sizes: (number | null)[]; pending: boolean } {
  folder = resolve(folder);
  const scanned = sizeCache.get(folder)?.bytes != null;
  const newChild = paths.some((p) => dirname(resolve(p)) === folder && knownDirSize(p) === undefined);
  cachedDirSize(folder, sizer, now, scanned && newChild ? NEW_CHILD_RESCAN_MS : SIZE_TTL_MS);
  const sizes = paths.map((p) => knownDirSize(p) ?? null);
  return { sizes, pending: sizeInFlight.has(folder) && sizes.some((size) => size === null) };
}

/** A `du` for `dir` is running or queued: an unknown size there is "measuring", not "unavailable". */
export function isDirSizePending(dir: string): boolean {
  return sizeInFlight.has(resolve(dir));
}

/**
 * For background passes only (the disk guard): the cached size, even stale (refreshed behind),
 * else one awaited, deduped `du` when never measured. A failed `du` stays unknown until its TTL,
 * so a `du` that times out is not restarted on every pass. Never use on a request path.
 */
export async function dirSizeForBackground(dir: string, sizer: Sizer): Promise<number | undefined> {
  // No worktrees directory yet is a known size: nothing (the boot pass runs before the first task).
  if (!fs.existsSync(dir)) return 0;
  dir = resolve(dir);
  // A null from another sizer says nothing about this one.
  const hit = sizeCache.get(dir);
  const measured = hit !== undefined && (hit.bytes !== null || hit.sizer === sizer);
  const cached = cachedDirSize(dir, sizer);
  if (cached !== undefined || measured) return cached;
  return (await refreshDirSize(dir, sizer)) ?? undefined;
}

/** Correct a cached size after cezar itself removed `bytes` under `dir` — so health and the guard
 *  see the reclaim now, not after the next `du`. No-op when nothing is cached. */
export function adjustCachedDirSize(dir: string, deltaBytes: number): void {
  dir = resolve(dir);
  const hit = sizeCache.get(dir);
  if (hit?.bytes == null) return;
  sizeCache.set(dir, { ...hit, bytes: Math.max(0, hit.bytes + deltaBytes) });
}

/** Drop one cached size (a reclaimed worktree no longer exists). */
export function forgetDirSize(dir: string): void {
  sizeCache.delete(resolve(dir));
}

/** Which volume `path` lives on (its device id), so trees on one disk share one free-space budget. */
export function volumeOf(path: string): string | undefined {
  try {
    return String(fs.statSync(existingAncestor(path)).dev);
  } catch {
    return undefined;
  }
}

/** Test seam: forget cached sizes. */
export function resetDirSizeCacheForTests(): void {
  sizeCache.clear();
  sizeInFlight.clear();
}
