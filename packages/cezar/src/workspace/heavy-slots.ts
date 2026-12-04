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
import { linkSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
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
}

export interface HeavySlot {
  /** `slot`: a slot is held; `timeout`/`unguarded`: running without one; `aborted`: do not run. */
  outcome: 'slot' | 'timeout' | 'unguarded' | 'aborted';
  /** True when the first attempt found no free slot. */
  waited: boolean;
  release(): void;
}

interface LockBody { pid: number; token: string; label: string; startedAt: string }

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

/** Move a stale lock aside; restore it if another waiter replaced it between the read and the rename. */
function reclaim(path: string, expected: string | undefined): void {
  const aside = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.stale`;
  try { renameSync(path, aside); } catch { return; }
  if (readRaw(aside) !== expected) {
    try { linkSync(aside, path); } catch { /* a third waiter took the path; it keeps it */ }
  }
  try { unlinkSync(aside); } catch { /* gone */ }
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

const free = (outcome: HeavySlot['outcome'], waited: boolean): HeavySlot => ({ outcome, waited, release: () => undefined });

export async function acquireHeavySlot(options: HeavySlotOptions): Promise<HeavySlot> {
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
  const body: LockBody = { pid: process.pid, token: randomBytes(8).toString('hex'), label: options.label, startedAt: new Date().toISOString() };
  const started = Date.now();
  let waited = false;
  for (;;) {
    if (options.signal?.aborted) return free('aborted', waited);
    for (let i = 0; i < limit; i += 1) {
      const path = join(dir, `slot-${i}.lock`);
      let created = create(path, body);
      if (created === 'held') {
        const raw = readRaw(path);
        if (stale(path, raw, staleAfterMs, Date.now())) {
          reclaim(path, raw);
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
          if (parse(readRaw(path))?.token === body.token) {
            try { unlinkSync(path); } catch { /* gone */ }
          }
          released.emit('release');
        },
      };
    }
    if (!waited) {
      waited = true;
      options.onWait?.();
    }
    if (Date.now() - started >= maxWaitMs) return free('timeout', waited);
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
