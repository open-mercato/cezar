import { openSync, promises as fsp, renameSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

/**
 * `renameSync` that survives Windows' transient sharing violations (telemetry 4a7c9f6c).
 *
 * Replacing a file on Windows fails with `EPERM`/`EACCES`/`EBUSY` while ANY process holds the
 * target open without `FILE_SHARE_DELETE` — Defender scanning the file we just wrote, the search
 * indexer, a backup agent, an editor. Those handles live for milliseconds, so the same rename
 * succeeds a moment later; graceful-fs retries for the same reason. Bounded (~1 s total), and
 * only on win32: on POSIX those codes are real permission errors and retrying would only delay
 * the failure.
 */
const TRANSIENT_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 250, 450];

export interface RenameRetryOptions {
  platform?: NodeJS.Platform;
  rename?: (from: string, to: string) => void;
  sleep?: (ms: number) => void;
}

export interface AsyncRenameRetryOptions {
  platform?: NodeJS.Platform;
  rename?: (from: string, to: string) => Promise<void>;
  sleep?: (ms: number) => Promise<unknown>;
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The retry delay for this failure, or undefined when it must be rethrown. */
function retryDelay(error: unknown, attempt: number): number | undefined {
  const code = (error as NodeJS.ErrnoException).code;
  if (!code || !TRANSIENT_CODES.has(code)) return undefined;
  return RETRY_DELAYS_MS[attempt];
}

export function renameSyncWithRetry(from: string, to: string, options: RenameRetryOptions = {}): void {
  const rename = options.rename ?? renameSync;
  if ((options.platform ?? process.platform) !== 'win32') {
    rename(from, to);
    return;
  }
  const sleep = options.sleep ?? sleepSync;
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const ms = retryDelay(error, attempt);
      if (ms === undefined) throw error;
      sleep(ms);
    }
  }
}

export interface ReadRetryOptions {
  platform?: NodeJS.Platform;
  readFile?: (path: string) => Promise<string>;
  sleep?: (ms: number) => Promise<unknown>;
}

/** UTF-8 `readFile` under the same policy: the scanner handle that blocks a rename blocks an
 *  open too, and a caller that reads "unreadable" as "absent" then overwrites real state. */
export async function readFileWithRetry(path: string, options: ReadRetryOptions = {}): Promise<string> {
  const read = options.readFile ?? ((p: string) => fsp.readFile(p, 'utf8'));
  if ((options.platform ?? process.platform) !== 'win32') return read(path);
  const sleep = options.sleep ?? delay;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read(path);
    } catch (error) {
      const ms = retryDelay(error, attempt);
      if (ms === undefined) throw error;
      await sleep(ms);
    }
  }
}

/** Async twin of `renameSyncWithRetry`: same policy, but it awaits a timer instead of blocking the event loop. */
export async function renameWithRetry(from: string, to: string, options: AsyncRenameRetryOptions = {}): Promise<void> {
  // Looked up per call so a test's spy on `fs.promises.rename` still sees the write.
  const rename = options.rename ?? ((a: string, b: string) => fsp.rename(a, b));
  if ((options.platform ?? process.platform) !== 'win32') {
    await rename(from, to);
    return;
  }
  const sleep = options.sleep ?? delay;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const ms = retryDelay(error, attempt);
      if (ms === undefined) throw error;
      await sleep(ms);
    }
  }
}

/** `openSync` under the same win32 retry policy: a scanner or indexer can refuse even the
 *  creation of a fresh tmp file with EPERM (telemetry 73c6e796). */
export function openSyncWithRetry(path: string, flags: string, mode: number, options: { platform?: NodeJS.Platform; open?: typeof openSync; sleep?: (ms: number) => void } = {}): number {
  const open = options.open ?? openSync;
  if ((options.platform ?? process.platform) !== 'win32') return open(path, flags, mode);
  const sleep = options.sleep ?? sleepSync;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return open(path, flags, mode);
    } catch (error) {
      const ms = retryDelay(error, attempt);
      if (ms === undefined) throw error;
      sleep(ms);
    }
  }
}

/** Async twin of {@link openSyncWithRetry}; resolves the handle `fsp.open` returns. */
export async function openWithRetry(path: string, flags: string, mode: number, options: { platform?: NodeJS.Platform; open?: (p: string, f: string, m: number) => Promise<fsp.FileHandle>; sleep?: (ms: number) => Promise<unknown> } = {}): Promise<fsp.FileHandle> {
  const open = options.open ?? ((p: string, f: string, m: number) => fsp.open(p, f, m));
  if ((options.platform ?? process.platform) !== 'win32') return open(path, flags, mode);
  const sleep = options.sleep ?? delay;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await open(path, flags, mode);
    } catch (error) {
      const ms = retryDelay(error, attempt);
      if (ms === undefined) throw error;
      await sleep(ms);
    }
  }
}
