// Give a fresh task worktree its dependencies by copy-on-write cloning `node_modules` from the main
// checkout (or a sibling worktree) whose lockfile is byte-identical, instead of a full install per
// worktree (resource caution goal, item 4). Clones only: APFS clonefile (`cp -c`) on macOS,
// `cp --reflink=always` on Linux; no symlinks (one task's install would mutate another's) and no
// plain copies (a second full tree on disk). Best-effort and time-bounded: any miss or failure
// leaves the worktree exactly as a plain checkout, and the agent installs as before.
import { execFile } from './core/process-launch.ts';
import { chmodSync, type Dirent, lstatSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { basename, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { diskLevel, probeDiskSpace, type DiskSpace } from './disk-space.ts';

const execFileAsync = promisify(execFile);

/** Lockfile → the file a COMPLETED install leaves in `node_modules` (`null`: none we can trust). */
const LOCKFILES: ReadonlyArray<readonly [lockfile: string, installMarker: string | null]> = [
  ['pnpm-lock.yaml', '.modules.yaml'],
  ['package-lock.json', '.package-lock.json'],
  ['npm-shrinkwrap.json', '.package-lock.json'],
  ['yarn.lock', null],
  ['bun.lock', null],
  ['bun.lockb', null],
];
const DEFAULT_BUDGET_MS = 120_000;
/** Workspace packages sit a few levels down (`packages/x`, `apps/web/y`); deeper is not worth a walk. */
const MAX_PACKAGE_DEPTH = 3;
const MAX_SIBLINGS = 32;

export type DepsCloneOutcome =
  | { status: 'cloned'; source: string; fromMainCheckout: boolean; dirs: string[]; method: 'clonefile' | 'reflink'; ms: number }
  | { status: 'skipped'; reason: string };

export interface CloneDepsOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  budgetMs?: number;
  probe?: (path: string) => DiskSpace | undefined;
  /** Test seam: the copy-on-write clone of one directory. */
  clone?: (src: string, dest: string, timeoutMs: number) => Promise<void>;
}

function isDir(path: string): boolean {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

function readBytes(path: string): Buffer | undefined {
  try { return readFileSync(path); } catch { return undefined; }
}

function exists(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}

/** Remove a staged clone. `cp -a` keeps source modes, so an unreadable dir is made writable first. Never throws. */
function removeStaged(temp: string): void {
  try {
    rmSync(temp, { recursive: true, force: true });
  } catch {
    const open = (dir: string) => {
      try { chmodSync(dir, 0o700); } catch { return; }
      let entries: Dirent[] = [];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) if (entry.isDirectory()) open(join(dir, entry.name));
    };
    open(temp);
    try { rmSync(temp, { recursive: true, force: true }); } catch { /* left beside the worktree, never in it */ }
  }
}

/** Is `name` a crashed `.cez-deps-<worktree>-<pid>-<hex>` clone stage whose owner is gone? */
export function isStaleDepsStage(name: string, alive: (pid: number) => boolean = pidAlive): boolean {
  const match = /^\.cez-deps-.+-(\d+)-[0-9a-f]{8}$/.exec(name);
  return !!match && !alive(Number(match[1]));
}

/** Remove a stale clone stage beside the worktrees (`pruneOrphans`). Never throws. */
export function removeStaleDepsStage(path: string): void {
  removeStaged(path);
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** The worktree's lockfile and the marker that proves a source finished installing. */
function detectLockfile(worktree: string): { lockfile: string; bytes: Buffer; marker: string | null } | undefined {
  for (const [lockfile, marker] of LOCKFILES) {
    const bytes = readBytes(join(worktree, lockfile));
    if (bytes) return { lockfile, bytes, marker };
  }
  return undefined;
}

/** A source qualifies when its lockfile is byte-identical and its root install completed. */
function sourceMatches(source: string, lock: { lockfile: string; bytes: Buffer; marker: string | null }): boolean {
  const bytes = readBytes(join(source, lock.lockfile));
  if (!bytes || !bytes.equals(lock.bytes) || !isDir(join(source, 'node_modules'))) return false;
  return lock.marker === null || exists(join(source, 'node_modules', lock.marker));
}

/** Main checkout first, then sibling task worktrees (a fork of a fork has the same lockfile). */
function findSource(worktree: string, repoRoot: string, worktreesParent: string, lock: Parameters<typeof sourceMatches>[1]): string | undefined {
  if (sourceMatches(repoRoot, lock)) return repoRoot;
  let siblings: string[] = [];
  try { siblings = readdirSync(worktreesParent).slice(0, MAX_SIBLINGS); } catch { /* no siblings */ }
  for (const name of siblings) {
    const dir = join(worktreesParent, name);
    if (dir !== worktree && isDir(dir) && sourceMatches(dir, lock)) return dir;
  }
  return undefined;
}

/** Repo-relative package dirs of the NEW worktree (root + workspace packages) whose counterpart in
 *  the source has a real `node_modules` and which have none yet. */
function packageDirs(worktree: string, source: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    const rel = relative(worktree, dir);
    if (exists(join(dir, 'package.json')) && isDir(join(source, rel, 'node_modules')) && !exists(join(dir, 'node_modules'))) {
      found.push(rel);
    }
    if (depth >= MAX_PACKAGE_DEPTH) return;
    let entries: string[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return; }
    for (const name of entries) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      walk(join(dir, name), depth + 1);
    }
  };
  walk(worktree, 0);
  return found;
}

/** `node_modules` must be gitignored, or autosave would commit the clone. */
async function nodeModulesIgnored(worktree: string, rels: string[]): Promise<boolean> {
  try {
    // Trailing slash: the dir does not exist yet, and `node_modules/` patterns match dirs only.
    // Exits 0 when ANY path is ignored and prints each ignored one; require all of them.
    const { stdout } = await execFileAsync('git', ['check-ignore', ...rels.map((rel) => `${join(rel, 'node_modules')}/`)], { cwd: worktree });
    return stdout.split('\n').filter(Boolean).length === rels.length;
  } catch {
    return false;
  }
}

function cloneCommand(platform: NodeJS.Platform): { method: 'clonefile' | 'reflink'; args: (src: string, dest: string) => string[] } | undefined {
  // macOS `cp -c` clones every file with clonefile(2) and fails (rather than copying) off APFS.
  if (platform === 'darwin') return { method: 'clonefile', args: (src, dest) => ['-c', '-R', src, dest] };
  // `--reflink=always` fails on a filesystem without reflinks (ext4) instead of a full copy.
  if (platform === 'linux') return { method: 'reflink', args: (src, dest) => ['-a', '--reflink=always', src, dest] };
  return undefined;
}

/**
 * Clone dependencies into a freshly materialized worktree. Never throws, never overwrites: a
 * `node_modules` already in the worktree is left alone, and each clone lands under a temp name
 * that is renamed in only once complete (a timeout or a half-copied tree is removed).
 */
export async function cloneWorktreeDeps(
  worktree: string,
  repoRoot: string,
  worktreesParent: string,
  opts: CloneDepsOptions = {},
): Promise<DepsCloneOutcome> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0') return { status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' };
  const tool = cloneCommand(opts.platform ?? process.platform);
  if (!tool && !opts.clone) return { status: 'skipped', reason: 'no copy-on-write clone on this platform' };
  try {
    const lock = detectLockfile(worktree);
    if (!lock) return { status: 'skipped', reason: 'no lockfile' };
    const source = findSource(worktree, repoRoot, worktreesParent, lock);
    if (!source) return { status: 'skipped', reason: `no installed checkout with the same ${lock.lockfile}` };
    const rels = packageDirs(worktree, source);
    if (!rels.length) return { status: 'skipped', reason: 'nothing to clone' };
    const space = (opts.probe ?? probeDiskSpace)(worktree);
    if (space && diskLevel(space) !== 'ok') return { status: 'skipped', reason: 'low disk space' };
    if (!(await nodeModulesIgnored(worktree, rels))) return { status: 'skipped', reason: 'node_modules is not gitignored' };

    const clone = opts.clone ?? (async (src: string, dest: string, timeoutMs: number) => {
      await execFileAsync('cp', tool!.args(src, dest), { timeout: timeoutMs, killSignal: 'SIGKILL' });
    });
    const budget = opts.budgetMs ?? DEFAULT_BUDGET_MS;
    const started = Date.now();
    const cloned: string[] = [];
    for (const rel of rels) {
      const left = budget - (Date.now() - started);
      if (left <= 0) break;
      const dest = join(worktree, rel, 'node_modules');
      // Staged beside the worktree, not in it: a crash or a failed cleanup must never leave a
      // half-cloned, non-ignored tree for autosave to commit.
      const temp = join(worktreesParent, `.cez-deps-${basename(worktree)}-${process.pid}-${randomBytes(4).toString('hex')}`);
      try {
        await clone(join(source, rel, 'node_modules'), temp, left);
        if (exists(dest)) throw new Error('appeared meanwhile');
        renameSync(temp, dest);
        cloned.push(rel || '.');
      } catch {
        removeStaged(temp);
        if (!cloned.length) return { status: 'skipped', reason: `clone failed for ${join(rel, 'node_modules')}` };
        break;
      }
    }
    if (!cloned.length) return { status: 'skipped', reason: 'time budget exhausted' };
    return { status: 'cloned', source, fromMainCheckout: source === repoRoot, dirs: cloned, method: tool?.method ?? 'clonefile', ms: Date.now() - started };
  } catch (error) {
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** One line for the run's lifecycle notes. */
export function depsCloneNote(outcome: Extract<DepsCloneOutcome, { status: 'cloned' }>): string {
  const from = outcome.fromMainCheckout ? 'the main checkout' : `worktree ${basename(outcome.source)}`;
  const dirs = outcome.dirs.map((d) => (d === '.' ? 'node_modules' : `${d}/node_modules`)).join(', ');
  return `dependencies cloned from ${from} (${dirs}; ${outcome.method}, ${(outcome.ms / 1000).toFixed(1)}s) — the lockfile matches, so no install is needed`;
}
