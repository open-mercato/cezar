/**
 * `cez heavy <test|typecheck> -- <command…>` — runs a whole-suite test run or a whole-repo type
 * check one at a time per repository, machine-wide. Parallel task worktrees each running full
 * `tsc` drove one machine to 250% kernel_task; the Lean work prompt block points agents here, and
 * the built-in Run tests check queues its full-suite fallback through it.
 *
 * The lock is a file under `~/.cezar/heavy-locks/`, keyed by the repository's git common dir so
 * every worktree of one repo shares it. It is written whole to a temporary file and hard-linked into
 * place, so a reader never sees it half-written. A holder whose pid is gone, or whose lock is older
 * than `staleAfterMs` (a reused pid), is stale: a waiter renames it aside first, so only one waiter
 * takes it over. A waiter gives up waiting after `maxWaitMs` and runs anyway: the guard may slow a
 * task down, never wedge it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { join, resolve } from 'node:path';

import { cezarHomeDir } from './paths.ts';

export const HEAVY_KINDS = ['test', 'typecheck'] as const;
export type HeavyKind = (typeof HEAVY_KINDS)[number];

const USAGE = `cez heavy — run a full test suite or type check one at a time per repository

  cez heavy test -- npm test
  cez heavy typecheck -- npm run typecheck

Waits while another task of this repository (any worktree) runs the same kind, then runs the
command and exits with its exit code. Scoped runs (a few test files, one package) need no wrapper.`;

export interface HeavyIo {
  error: (line: string) => void;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface HeavyOptions {
  cwd?: string;
  lockDir?: string;
  pollMs?: number;
  maxWaitMs?: number;
  staleAfterMs?: number;
  io?: HeavyIo;
}

/** Twice the default wait: a real full run finishes well inside it, and waiters stop waiting at 30 min anyway. */
const DEFAULT_STALE_AFTER_MS = 60 * 60_000;

interface LockBody {
  pid: number;
  kind: HeavyKind;
  cwd: string;
  startedAt: string;
}

type GitOut = (args: string[]) => string | undefined;
const runGit: GitOut = (args) => {
  const out = spawnSync('git', args, { encoding: 'utf8' });
  return out.status === 0 ? out.stdout.trim() : undefined;
};

/** The repository every worktree of `cwd` shares (its git common dir), else `cwd` itself. Git before
 *  2.31 has no `--path-format`, and prints the common dir relative to `cwd`: resolve it there. */
export function heavyLockKey(cwd: string, git: GitOut = (args) => runGit(['-C', cwd, ...args])): string {
  const absolute = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const plain = absolute ? undefined : git(['rev-parse', '--git-common-dir']);
  const common = absolute || (plain ? resolve(cwd, plain) : '');
  return createHash('sha1').update(common || resolve(cwd)).digest('hex').slice(0, 16);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the pid exists under another user, so the lock is held.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(path: string): LockBody | undefined {
  try {
    const body = JSON.parse(readFileSync(path, 'utf8')) as Partial<LockBody>;
    return typeof body.pid === 'number' ? (body as LockBody) : undefined;
  } catch {
    return undefined;
  }
}

const ours = (lock: LockBody | undefined, body: LockBody) => lock?.pid === body.pid && lock.startedAt === body.startedAt;

/** A holder that no longer counts: unreadable, its pid gone, or older than `staleAfterMs` (the pid may be reused). */
function stale(holder: LockBody | undefined, now: number, staleAfterMs: number): boolean {
  if (!holder || !alive(holder.pid)) return true;
  const started = Date.parse(holder.startedAt);
  return Number.isFinite(started) && now - started > staleAfterMs;
}

/** Create the lock with its whole body or not at all: write a temporary file, hard-link it into place. */
function createLock(path: string, body: LockBody): 'taken' | 'held' | 'unwritable' {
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
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return 'held';
    // No hard links on this filesystem: an exclusive create, still never empty once the write returns.
    try {
      writeFileSync(path, JSON.stringify(body), { flag: 'wx' });
      return 'taken';
    } catch (fallback) {
      return (fallback as NodeJS.ErrnoException).code === 'EEXIST' ? 'held' : 'unwritable';
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* gone */
    }
  }
}

/** Move a stale lock aside. Rename is atomic, so of two waiters only one takes it; a lock that turned
 *  live between the read and the rename is linked back. */
export function reclaimStale(path: string, now: number, staleAfterMs: number): void {
  const aside = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.stale`;
  try {
    renameSync(path, aside);
  } catch {
    return; // another waiter reclaimed it first
  }
  try {
    if (!stale(readLock(aside), now, staleAfterMs)) linkSync(aside, path);
  } catch {
    /* a new holder already took the path */
  }
  try {
    unlinkSync(aside);
  } catch {
    /* gone */
  }
}

/** Take the lock, waiting while a live holder has it. Returns a release function. */
export async function acquireHeavyLock(
  path: string,
  body: LockBody,
  opts: Required<Pick<HeavyOptions, 'pollMs' | 'maxWaitMs' | 'io'>> & Pick<HeavyOptions, 'staleAfterMs'>,
): Promise<() => void> {
  const staleAfterMs = opts.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const release = () => {
    if (ours(readLock(path), body)) {
      try {
        unlinkSync(path);
      } catch {
        /* already gone */
      }
    }
  };
  const started = opts.io.now();
  let announced = false;
  for (;;) {
    const created = createLock(path, body);
    if (created === 'taken') return release;
    if (created === 'unwritable') return () => {}; // unwritable home: run unguarded
    const holder = readLock(path);
    if (stale(holder, Date.now(), staleAfterMs)) {
      reclaimStale(path, Date.now(), staleAfterMs);
      continue;
    }
    if (!holder) continue;
    if (opts.io.now() - started >= opts.maxWaitMs) {
      opts.io.error(`cez heavy: waited ${Math.round(opts.maxWaitMs / 60_000)} min for pid ${holder.pid}; running anyway.`);
      return () => {};
    }
    if (!announced) {
      opts.io.error(`cez heavy: another full ${body.kind} run of this repository is in progress (pid ${holder.pid}, ${holder.cwd}); waiting…`);
      announced = true;
    }
    await opts.io.sleep(opts.pollMs);
  }
}

export async function runHeavyCommand(args: string[], options: HeavyOptions = {}): Promise<number> {
  const io: HeavyIo = options.io ?? {
    error: (line) => console.error(line),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
  // `cez heavy --probe`: exits 0 when this entrypoint loads, so a check can fall back to a plain run.
  if (args[0] === '--probe') return 0;
  const kind = args[0] as HeavyKind;
  const dash = args.indexOf('--');
  const command = dash >= 0 ? args.slice(dash + 1) : args.slice(1);
  if (!HEAVY_KINDS.includes(kind) || command.length === 0) {
    io.error(USAGE);
    return 2;
  }
  const cwd = options.cwd ?? process.cwd();
  const lockDir = options.lockDir ?? join(cezarHomeDir(), 'heavy-locks');
  let release: () => void = () => {};
  try {
    mkdirSync(lockDir, { recursive: true });
    release = await acquireHeavyLock(
      join(lockDir, `${heavyLockKey(cwd)}-${kind}.lock`),
      { pid: process.pid, kind, cwd, startedAt: new Date().toISOString() },
      { pollMs: options.pollMs ?? 2_000, maxWaitMs: options.maxWaitMs ?? 30 * 60_000, staleAfterMs: options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS, io },
    );
  } catch {
    /* a read-only home degrades to an unguarded run */
  }
  try {
    // One argument is a shell command line (`cez heavy test -- "npm test -- a.test.ts"`); several are argv.
    const child = command.length === 1
      ? spawn(command[0]!, { cwd, stdio: 'inherit', shell: true })
      : spawn(command[0]!, command.slice(1), { cwd, stdio: 'inherit' });
    const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
    const onInt = forward('SIGINT');
    const onTerm = forward('SIGTERM');
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    try {
      return await new Promise<number>((done) => {
        child.on('error', (error) => {
          io.error(`cez heavy: ${error.message}`);
          done(127);
        });
        child.on('exit', (code, signal) => done(code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1)));
      });
    } finally {
      process.off('SIGINT', onInt);
      process.off('SIGTERM', onTerm);
    }
  } finally {
    release();
  }
}
