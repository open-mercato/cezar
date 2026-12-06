/**
 * Machine-wide heavy-run slots (spec 2026-12-04-machine-resource-caps): at most `limit` heavy runs
 * — workflow check steps today — at once across every project and every cezar process sharing
 * `cezarHomeDir()`. Several worktrees each running a full suite or type check is what pinned the
 * host; the parallel-task cap alone never bounded it, because a check step runs inside a task
 * that already holds its slot.
 *
 * A slot is a file `slot-<i>.lock` under `<cezar home>/heavy-slots/`, created whole (temporary file
 * hard-linked into place) so taking one is atomic. A holder whose pid is gone, or whose file has not
 * been touched for `staleAfterMs` (the holder touches it every `heartbeatMs`), is stale and is
 * reclaimed. A waiter gives up after `maxWaitMs` and runs anyway, and an unwritable home runs
 * unguarded: the gate may slow a task down, never wedge it.
 */
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cezarHomeDir } from '../paths.ts';

export interface HeavySlotOptions {
  /** Concurrent heavy runs allowed machine-wide (`resources.maxHeavyRuns`). */
  limit: number;
  /** What holds the slot, written into the lock for a human reading the directory. */
  label: string;
  /** Lock directory; tests point it at a temp dir. */
  dir?: string;
  /** Aborts the wait (a cancelled task); the result then holds no slot. */
  signal?: AbortSignal;
  /** Called once, when the first attempt finds every slot taken. */
  onWait?: () => void;
  pollMs?: number;
  maxWaitMs?: number;
  staleAfterMs?: number;
  heartbeatMs?: number;
  /** The holder is a dedicated `cez heavy` process: its descendants count as holding the slot. */
  inheritable?: boolean;
  /** The task waiting (`CEZ_TASK_ID`): recorded while it waits so the stall watchdog skips that time. */
  waiterTaskId?: string;
}

export interface HeavySlot {
  /** `slot`: a slot is held; `timeout`/`unguarded`: running without one; `aborted`: do not run. */
  outcome: 'slot' | 'timeout' | 'unguarded' | 'aborted';
  /** True when the first attempt found no free slot. */
  waited: boolean;
  release(): void;
  /**
   * Lets `pid`'s process subtree count as holding this slot — a check step's own child, which an
   * agent never descends from — so a nested command whose env was scrubbed does not wait on it.
   */
  markInheritable(pid: number): Promise<void>;
}

/** `inherit`: the holder's own descendants share the slot; `inheritRoot`: that pid's descendants do. */
interface LockBody { pid: number; token: string; label: string; startedAt: string; inherit?: true; inheritRoot?: number }

const DEFAULT_POLL_MS = 1_000;
const DEFAULT_MAX_WAIT_MS = 30 * 60_000;
const DEFAULT_STALE_AFTER_MS = 10 * 60_000;
/** In-process wakeups, so a slot this process frees is taken without waiting out a poll. */
const released = new EventEmitter();
released.setMaxListeners(0);

export function heavySlotsDir(): string {
  return join(cezarHomeDir(), 'heavy-slots');
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readRaw(path: string): string | undefined {
  try { return readFileSync(path, 'utf8'); } catch { return undefined; }
}

function parse(raw: string | undefined): LockBody | undefined {
  try {
    const body = JSON.parse(raw ?? '') as Partial<LockBody>;
    return typeof body.pid === 'number' && typeof body.token === 'string' ? body as LockBody : undefined;
  } catch {
    return undefined;
  }
}

function create(path: string, body: LockBody): 'taken' | 'held' | 'unwritable' {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(body), { flag: 'wx' });
  } catch {
    return 'unwritable';
  }
  try {
    linkSync(tmp, path);
    return 'taken';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'held';
    try {
      writeFileSync(path, JSON.stringify(body), { flag: 'wx' });
      return 'taken';
    } catch (fallback) {
      return (fallback as NodeJS.ErrnoException).code === 'EEXIST' ? 'held' : 'unwritable';
    }
  } finally {
    try { unlinkSync(tmp); } catch { /* gone */ }
  }
}

function stale(path: string, raw: string | undefined, staleAfterMs: number, now: number): boolean {
  const holder = parse(raw);
  if (!holder) {
    // Unparseable: a writer mid-way never leaves one (create is atomic), so only an old file is junk.
    try { return now - statSync(path).mtimeMs > 5_000; } catch { return true; }
  }
  if (!alive(holder.pid)) return true;
  try { return now - statSync(path).mtimeMs > staleAfterMs; } catch { return true; }
}

/**
 * Reclaim and release both unlink a lock someone else may be replacing, so each runs under a
 * per-slot mutex (`slot-<i>.lock.mx`, created exclusively). Taking a slot never needs it: the
 * path only disappears through a mutex holder, so a holder that re-reads the lock and finds the
 * bytes it expects unlinks exactly that lock — never a fresh one another run just created.
 * The critical sections are synchronous and microseconds long; a mutex left by a crashed process
 * (dead pid, or older than MUTEX_STALE_MS) is cleared.
 */
const MUTEX_STALE_MS = 30_000;

function lockMutex(path: string): (() => void) | undefined {
  const mx = `${path}.mx`;
  const take = () => {
    try {
      writeFileSync(mx, String(process.pid), { flag: 'wx' });
      return true;
    } catch {
      return false;
    }
  };
  if (!take()) {
    const pid = Number(readRaw(mx));
    let age = 0;
    try { age = Date.now() - statSync(mx).mtimeMs; } catch { /* gone */ }
    if ((Number.isInteger(pid) && pid > 0 && !alive(pid)) || age > MUTEX_STALE_MS) {
      try { unlinkSync(mx); } catch { /* another waiter cleared it */ }
    }
    if (!take()) return undefined;
  }
  return () => { try { unlinkSync(mx); } catch { /* gone */ } };
}

/** Synchronous short sleep for the release path, which must stay synchronous (exit handlers). */
function sleepSync(ms: number): void {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* best-effort */ }
}

/**
 * Remove a stale lock iff it still carries `expected` and is still stale. Returns true when it was
 * removed. Exported for the race tests.
 */
export function reclaimStaleLock(path: string, expected: string | undefined, staleAfterMs: number): boolean {
  const unlock = lockMutex(path);
  if (!unlock) return false;
  try {
    const raw = readRaw(path);
    if (raw === undefined || raw !== expected || !stale(path, raw, staleAfterMs, Date.now())) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  } finally {
    unlock();
  }
}

/** Unlink the lock only while it still carries `token`. Exported for the race tests. */
export function releaseLock(path: string, token: string): boolean {
  let unlock = lockMutex(path);
  for (let i = 0; !unlock && i < 50; i += 1) {
    sleepSync(10);
    unlock = lockMutex(path);
  }
  try {
    // Without the mutex (a wedged peer) the owner check still keeps us off a lock we never held.
    if (parse(readRaw(path))?.token !== token) return false;
    unlinkSync(path);
    return true;
  } catch {
    return false;
  } finally {
    unlock?.();
  }
}

/** Live holders right now, for a status line. Never throws. */
export function heavySlotsInUse(limit: number, dir = heavySlotsDir(), staleAfterMs = DEFAULT_STALE_AFTER_MS): number {
  let count = 0;
  const now = Date.now();
  for (let i = 0; i < limit; i += 1) {
    const path = join(dir, `slot-${i}.lock`);
    const raw = readRaw(path);
    if (raw !== undefined && !stale(path, raw, staleAfterMs, now)) count += 1;
  }
  return count;
}

/**
 * Rewrite our own lock in place (same token) with `inheritRoot`; false when it is no longer ours.
 * Runs on the server: an uncontended mutex finishes synchronously, a contended one is retried with
 * timers, never a blocking sleep (PR #2657 re-review).
 */
async function setInheritRoot(path: string, body: LockBody, pid: number, stillHeld: () => boolean): Promise<boolean> {
  let unlock = lockMutex(path);
  for (let i = 0; !unlock && i < 50; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    if (!stillHeld()) return false;
    unlock = lockMutex(path);
  }
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    if (parse(readRaw(path))?.token !== body.token) return false;
    writeFileSync(tmp, JSON.stringify({ ...body, inheritRoot: pid }), { flag: 'wx' });
    renameSync(tmp, path);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* never written */ }
    return false;
  } finally {
    unlock?.();
  }
}

/** Pids whose descendants share a live holder's slot. Never throws. */
export function inheritableHolderPids(limit: number, dir = heavySlotsDir(), staleAfterMs = DEFAULT_STALE_AFTER_MS): number[] {
  const pids: number[] = [];
  const now = Date.now();
  for (let i = 0; i < limit; i += 1) {
    const path = join(dir, `slot-${i}.lock`);
    const raw = readRaw(path);
    const body = parse(raw);
    const root = typeof body?.inheritRoot === 'number' ? body.inheritRoot : body?.inherit ? body.pid : undefined;
    if (root !== undefined && !stale(path, raw, staleAfterMs, now)) pids.push(root);
  }
  return pids;
}

/** A waiter's marker older than this is a crashed waiter (it is touched every poll). */
const WAITER_STALE_MS = 2 * 60_000;

/** Mark `taskId` as waiting; returns a touch (each poll) and a clear, or undefined when unwritable. */
function writeWaiter(dir: string, taskId: string): { touch(): void; clear(): void } | undefined {
  const path = join(dir, `wait-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  try {
    writeFileSync(path, JSON.stringify({ pid: process.pid, taskId }), { flag: 'wx' });
  } catch {
    return undefined;
  }
  return {
    touch: () => { const now = new Date(); try { utimesSync(path, now, now); } catch { /* gone */ } },
    clear: () => { try { unlinkSync(path); } catch { /* gone */ } },
  };
}

/**
 * Task ids with a live process waiting for a heavy slot right now. A marker left by a waiter that
 * died (SIGKILL skips its cleanup) is removed here. Never throws.
 */
export function heavySlotWaiterTaskIds(dir = heavySlotsDir(), now = Date.now()): Set<string> {
  const ids = new Set<string>();
  let names: string[];
  try { names = readdirSync(dir); } catch { return ids; }
  for (const name of names) {
    if (!name.startsWith('wait-') || !name.endsWith('.json')) continue;
    const path = join(dir, name);
    // One descriptor for both the age and the body, so they describe the same file (CodeQL js/file-system-race).
    let fd: number;
    try { fd = openSync(path, 'r'); } catch { continue; }
    let age: number;
    let body: { pid?: unknown; taskId?: unknown } | undefined;
    try {
      try { age = now - fstatSync(fd).mtimeMs; } catch { continue; }
      try { body = JSON.parse(readFileSync(fd, 'utf8')) as typeof body; } catch { body = undefined; }
    } finally {
      try { closeSync(fd); } catch { /* already closed */ }
    }
    const live = age <= WAITER_STALE_MS && typeof body?.pid === 'number' && alive(body.pid);
    if (live && typeof body?.taskId === 'string') ids.add(body.taskId);
    // Unparseable only counts as junk once it is old: `writeWaiter` may be mid-write.
    else if (!live && (body !== undefined || age > 5_000)) try { unlinkSync(path); } catch { /* gone */ }
  }
  return ids;
}

const free = (outcome: HeavySlot['outcome'], waited: boolean): HeavySlot => ({ outcome, waited, release: () => undefined, markInheritable: async () => undefined });

export async function acquireHeavySlot(options: HeavySlotOptions): Promise<HeavySlot> {
  let waiter: ReturnType<typeof writeWaiter>;
  try {
    return await acquire(options, (dir) => {
      if (waiter) waiter.touch();
      else if (options.waiterTaskId) waiter = writeWaiter(dir, options.waiterTaskId);
    });
  } finally {
    waiter?.clear();
  }
}

async function acquire(options: HeavySlotOptions, waiting: (dir: string) => void): Promise<HeavySlot> {
  const dir = options.dir ?? heavySlotsDir();
  const limit = Math.max(1, Math.floor(options.limit));
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const heartbeatMs = options.heartbeatMs ?? Math.max(1_000, Math.floor(staleAfterMs / 4));
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return free('unguarded', false);
  }
  const body: LockBody = { pid: process.pid, token: randomBytes(8).toString('hex'), label: options.label, startedAt: new Date().toISOString(), ...(options.inheritable ? { inherit: true as const } : {}) };
  const started = Date.now();
  let waited = false;
  for (;;) {
    if (options.signal?.aborted) return free('aborted', waited);
    for (let i = 0; i < limit; i += 1) {
      const path = join(dir, `slot-${i}.lock`);
      let created = create(path, body);
      if (created === 'held') {
        const raw = readRaw(path);
        if (stale(path, raw, staleAfterMs, Date.now()) && reclaimStaleLock(path, raw, staleAfterMs)) {
          created = create(path, body);
        }
      }
      if (created === 'unwritable') return free('unguarded', waited);
      if (created !== 'taken') continue;
      const timer = setInterval(() => {
        if (parse(readRaw(path))?.token !== body.token) return;
        const now = new Date();
        try { utimesSync(path, now, now); } catch { /* gone */ }
      }, heartbeatMs);
      timer.unref?.();
      let done = false;
      return {
        outcome: 'slot',
        waited,
        release: () => {
          if (done) return;
          done = true;
          clearInterval(timer);
          releaseLock(path, body.token);
          released.emit('release');
        },
        markInheritable: async (pid: number) => {
          if (!done && Number.isInteger(pid) && pid > 1) await setInheritRoot(path, body, pid, () => !done);
        },
      };
    }
    if (!waited) {
      waited = true;
      options.onWait?.();
    }
    if (Date.now() - started >= maxWaitMs) return free('timeout', waited);
    waiting(dir);
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        released.off('release', finish);
        options.signal?.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, pollMs);
      released.on('release', finish);
      options.signal?.addEventListener('abort', finish, { once: true });
    });
  }
}
