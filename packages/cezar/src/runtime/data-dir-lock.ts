import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireOwnership, readOwnershipIdentity, type WebhookOwnership } from '../webhooks/ownership.ts';
import { assertNoSymlink } from '../webhooks/storage.ts';
import { PROCESS_IDENTITY_UNSUPPORTED_PLATFORM_MESSAGE, processIdentityPlatformSupported } from './process-identity.ts';

/**
 * One server process per project data dir (PR #2430). The single-cockpit slot lives in CEZ_HOME,
 * so a second server with another home (the dry-run test env) used to adopt a live cockpit's
 * tasks. This fence sits on `<repo>/.ai/cezar` itself, with the slot's ownership primitive.
 * Clients — tabs, phones, other devices — never touch it; only `serve` claims it.
 */
export const DATA_DIR_LOCK_DIRNAME = 'server-lock';

export type DataDirLockClaim =
  | { kind: 'owned'; release: () => Promise<void> }
  | { kind: 'held'; pid?: number; reason?: string }
  | { kind: 'degraded'; reason: string };

export function dataDirLockDirectory(dataDir: string): string {
  return join(dataDir, DATA_DIR_LOCK_DIRNAME);
}

/** In-process claims that yield to the next claimant (the disk guard's closed-project pass, #3208). */
const yielding = new Map<string, { yieldTo: () => () => Promise<void> }>();

/**
 * Never throws. `held` means another live (or unverifiable) server owns `dataDir`. With
 * `onPreempt`, a later claim in THIS process takes the ownership over instead of seeing `held`:
 * `onPreempt` runs first and this claim's `release` becomes a no-op.
 */
export async function claimDataDirLock(dataDir: string, opts: { onPreempt?: () => void } = {}): Promise<DataDirLockClaim> {
  const directory = dataDirLockDirectory(dataDir);
  const yielder = yielding.get(directory);
  if (yielder) {
    yielding.delete(directory);
    return { kind: 'owned', release: yielder.yieldTo() };
  }
  if (!processIdentityPlatformSupported()) return { kind: 'degraded', reason: PROCESS_IDENTITY_UNSUPPORTED_PLATFORM_MESSAGE };
  try {
    assertNoSymlink(directory);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
  } catch (error) {
    return { kind: 'degraded', reason: message(error) };
  }
  let ownership: WebhookOwnership | undefined;
  try {
    // copiedRoot: a `cp -r` of the repo carries owner.lock along; its recorded directory differs.
    ownership = await acquireOwnership(directory, true);
  } catch (error) {
    // An owner we cannot verify (another host, a foreign pid namespace) is never declared dead.
    const pid = ownerPid(directory);
    return pid !== undefined ? { kind: 'held', pid, reason: message(error) } : { kind: 'degraded', reason: message(error) };
  }
  if (!ownership) {
    const pid = ownerPid(directory);
    return pid === undefined ? { kind: 'held' } : { kind: 'held', pid };
  }
  const held = ownership;
  let released = false;
  const releaseHeld = async () => {
    if (released) return;
    released = true;
    try { await held.release(); } catch { /* a dead pid is reclaimed by the next claim */ }
  };
  if (!opts.onPreempt) return { kind: 'owned', release: releaseHeld };
  const onPreempt = opts.onPreempt;
  let preempted = false;
  const entry = {
    yieldTo: () => {
      preempted = true;
      try { onPreempt(); } catch { /* the hand-off still happens */ }
      return releaseHeld;
    },
  };
  yielding.set(directory, entry);
  return {
    kind: 'owned',
    release: async () => {
      if (yielding.get(directory) === entry) yielding.delete(directory);
      if (!preempted) await releaseHeld();
    },
  };
}

/**
 * The refusal line. Only the local boot error names the absolute path; a 409 reaches phones and
 * hosted clients. An unverifiable owner (`reason`) names the lock file to remove once it is gone.
 */
export function dataDirInUseMessage(claim: { pid?: number; reason?: string }, dataDir?: string): string {
  const who = claim.pid === undefined ? 'another cezar' : `another cezar (pid ${claim.pid})`;
  const line = dataDir === undefined ? `${who} already serves this project's tasks` : `${who} already serves the tasks in ${dataDir}`;
  if (claim.reason === undefined) return line;
  const lockFile = join(dataDir ?? '.ai/cezar', DATA_DIR_LOCK_DIRNAME, 'owner.lock');
  return `${line} (${claim.reason}); if that process is gone, remove ${lockFile}`;
}

function ownerPid(directory: string): number | undefined {
  try { return readOwnershipIdentity(directory)?.pid; } catch { return undefined; }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
