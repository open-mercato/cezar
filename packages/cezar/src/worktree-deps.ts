// Give a fresh task worktree its dependencies by copy-on-write cloning `node_modules` from cezar's
// lockfile-keyed cache, else the main checkout (or a sibling worktree) whose lockfile is
// byte-identical, instead of a full install per worktree (resource caution goal, item 4). A task's
// own completed install fills the cache when it settles (`populateDepsCache`), so the NEXT worktree
// with that lockfile hits even when the main checkout's lockfile differs. Clones only: APFS clonefile (`cp -c`) on macOS,
// `cp --reflink=always` on Linux; no symlinks (one task's install would mutate another's) and no
// plain copies (a second full tree on disk). Best-effort and time-bounded: any miss or failure
// leaves the worktree exactly as a plain checkout, and the agent installs as before.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { diskLevel, probeDiskSpace, type DiskSpace } from './disk-space.ts';
import { cezarHomeDir } from './paths.ts';
import { SPOTLIGHT_MARKER } from './spotlight-exclusion.ts';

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
/** Cache entries kept per project; the least recently used beyond this are evicted. */
export const DEPS_CACHE_KEEP_PER_PROJECT = 3;
/** A populate temp dir older than this belongs to a dead process and is swept. */
const STALE_TEMP_MS = 30 * 60_000;
const ENTRY_META = 'meta.json';
const ENTRY_TREE = 'tree';

export type DepsCloneOutcome =
  | { status: 'cloned'; source: string; fromMainCheckout: boolean; fromCache?: boolean; dirs: string[]; method: 'clonefile' | 'reflink'; ms: number }
  | { status: 'skipped'; reason: string };

export type DepsCachePopulateOutcome =
  | { status: 'populated'; key: string; dirs: string[]; ms: number; evicted: number }
  | { status: 'present'; key: string }
  | { status: 'skipped'; reason: string };

export interface CloneDepsOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  budgetMs?: number;
  probe?: (path: string) => DiskSpace | undefined;
  /** Test seam: the copy-on-write clone of one directory. */
  clone?: (src: string, dest: string, timeoutMs: number) => Promise<void>;
  /** Defaults to `<cezar home>/cache/node-modules`. */
  cacheDir?: string;
  /** Test seam for the cache key (the Node major is part of it). */
  nodeVersion?: string;
  arch?: string;
}

export function depsCacheDir(): string {
  return join(cezarHomeDir(), 'cache', 'node-modules');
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

/** Repo-relative package dirs (root + workspace packages, a few levels down) matching `keep`. */
function walkPackageDirs(worktree: string, keep: (dir: string, rel: string) => boolean): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    const rel = relative(worktree, dir);
    if (exists(join(dir, 'package.json')) && keep(dir, rel)) found.push(rel);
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

/** Package dirs of the NEW worktree whose counterpart in the source has a real `node_modules` and
 *  which have none yet. */
function packageDirs(worktree: string, source: string): string[] {
  return walkPackageDirs(worktree, (dir, rel) => isDir(join(source, rel, 'node_modules')) && !exists(join(dir, 'node_modules')));
}

/** Package dirs that hold an installed (real, not symlinked) `node_modules`. */
function installedDirs(worktree: string): string[] {
  return walkPackageDirs(worktree, (dir) => isDir(join(dir, 'node_modules')));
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

type CloneFn = (src: string, dest: string, timeoutMs: number) => Promise<void>;

function cloneFn(opts: CloneDepsOptions): { clone: CloneFn; method: 'clonefile' | 'reflink' } | undefined {
  const tool = cloneCommand(opts.platform ?? process.platform);
  if (opts.clone) return { clone: opts.clone, method: tool?.method ?? 'clonefile' };
  if (!tool) return undefined;
  return {
    method: tool.method,
    clone: async (src, dest, timeoutMs) => {
      await execFileAsync('cp', tool.args(src, dest), { timeout: timeoutMs, killSignal: 'SIGKILL' });
    },
  };
}

function canonical(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

/** The main checkout a worktree belongs to (the cache is bounded per project). */
async function projectRootOf(worktree: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--git-common-dir'], { cwd: worktree });
    const common = stdout.trim();
    return canonical(dirname(isAbsolute(common) ? common : join(worktree, common)));
  } catch {
    return undefined;
  }
}

/** Lockfile bytes (the package manager is implied by its name) + platform, arch, Node major and
 *  project: a tree built for another of these is not safe to reuse. */
function cacheKey(project: string, lock: { lockfile: string; bytes: Buffer }, opts: CloneDepsOptions): string {
  const major = (opts.nodeVersion ?? process.versions.node).split('.')[0];
  const hash = createHash('sha256');
  for (const part of [lock.lockfile, opts.platform ?? process.platform, opts.arch ?? process.arch, `node${major}`, project]) {
    hash.update(part).update('\0');
  }
  return hash.update(lock.bytes).digest('hex').slice(0, 32);
}

interface EntryMeta { project: string; lockfile: string; dirs: string[]; createdAt: string }

/** A complete entry: renamed into place only after every clone and its meta were written. */
function readEntry(entry: string): EntryMeta | undefined {
  try {
    const meta = JSON.parse(readFileSync(join(entry, ENTRY_META), 'utf8')) as EntryMeta;
    return typeof meta.project === 'string' && Array.isArray(meta.dirs) ? meta : undefined;
  } catch {
    return undefined;
  }
}

/** Mark the entry most recently used (its meta mtime is the LRU clock). */
function touchEntry(entry: string): void {
  try { const now = new Date(); utimesSync(join(entry, ENTRY_META), now, now); } catch { /* best effort */ }
}

function ensureCacheDir(cacheDir: string): void {
  mkdirSync(cacheDir, { recursive: true });
  const marker = join(cacheDir, SPOTLIGHT_MARKER);
  if (!exists(marker)) writeFileSync(marker, '');
}

/** Clone `<sourceBase>/<rel>/node_modules` for each rel into the worktree, under a temp name renamed
 *  in only once complete. Stops at the first failure; what landed before it stays. */
async function cloneDirsInto(worktree: string, sourceBase: string, rels: string[], clone: CloneFn, deadline: number): Promise<{ cloned: string[]; failed?: string }> {
  const cloned: string[] = [];
  for (const rel of rels) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    const dest = join(worktree, rel, 'node_modules');
    const temp = `${dest}.cez-clone-${process.pid}`;
    try {
      await clone(join(sourceBase, rel, 'node_modules'), temp, left);
      if (exists(dest)) throw new Error('appeared meanwhile');
      renameSync(temp, dest);
      cloned.push(rel || '.');
    } catch {
      // Only the temp dir this call created is removed; the worktree is otherwise untouched.
      rmSync(temp, { recursive: true, force: true });
      return { cloned, failed: rel };
    }
  }
  return { cloned };
}

/**
 * Clone dependencies into a freshly materialized worktree: from the lockfile-keyed cache first,
 * else the main checkout or a sibling. Never throws, never overwrites: a `node_modules` already in
 * the worktree is left alone, and each clone lands under a temp name that is renamed in only once
 * complete (a timeout or a half-copied tree is removed).
 */
export async function cloneWorktreeDeps(
  worktree: string,
  repoRoot: string,
  worktreesParent: string,
  opts: CloneDepsOptions = {},
): Promise<DepsCloneOutcome> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0') return { status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' };
  const tool = cloneFn(opts);
  if (!tool) return { status: 'skipped', reason: 'no copy-on-write clone on this platform' };
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  try {
    const lock = detectLockfile(worktree);
    if (!lock) return { status: 'skipped', reason: 'no lockfile' };
    let checkedGuards = false;
    const guards = async (rels: string[]): Promise<string | undefined> => {
      if (checkedGuards) return undefined;
      const space = (opts.probe ?? probeDiskSpace)(worktree);
      if (space && diskLevel(space) !== 'ok') return 'low disk space';
      if (!(await nodeModulesIgnored(worktree, rels))) return 'node_modules is not gitignored';
      checkedGuards = true;
      return undefined;
    };

    // 1. The cache: a hit whose clone fails (an eviction raced it) falls through to the checkouts.
    const entry = join(opts.cacheDir ?? depsCacheDir(), cacheKey(canonical(repoRoot), lock, opts));
    if (readEntry(entry)) {
      const tree = join(entry, ENTRY_TREE);
      const rels = packageDirs(worktree, tree);
      if (rels.length) {
        const refused = await guards(rels);
        if (refused) return { status: 'skipped', reason: refused };
        const { cloned } = await cloneDirsInto(worktree, tree, rels, tool.clone, deadline);
        if (cloned.length) {
          touchEntry(entry);
          return { status: 'cloned', source: entry, fromMainCheckout: false, fromCache: true, dirs: cloned, method: tool.method, ms: Date.now() - started };
        }
      }
    }

    // 2. The main checkout or a sibling worktree with the same lockfile.
    const source = findSource(worktree, repoRoot, worktreesParent, lock);
    if (!source) return { status: 'skipped', reason: `no installed checkout with the same ${lock.lockfile}` };
    const rels = packageDirs(worktree, source);
    if (!rels.length) return { status: 'skipped', reason: 'nothing to clone' };
    const refused = await guards(rels);
    if (refused) return { status: 'skipped', reason: refused };
    const { cloned, failed } = await cloneDirsInto(worktree, source, rels, tool.clone, deadline);
    if (!cloned.length) {
      return { status: 'skipped', reason: failed !== undefined ? `clone failed for ${join(failed, 'node_modules')}` : 'time budget exhausted' };
    }
    return { status: 'cloned', source, fromMainCheckout: source === repoRoot, dirs: cloned, method: tool.method, ms: Date.now() - started };
  } catch (error) {
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** A completed install whose lockfile has not changed since: npm/pnpm write their marker last. */
function completedInstall(worktree: string, lock: { lockfile: string; marker: string | null }): { markerMtime: number } | string {
  if (!lock.marker) return `no install marker for ${lock.lockfile}`;
  try {
    const marker = statSync(join(worktree, 'node_modules', lock.marker)).mtimeMs;
    if (marker < statSync(join(worktree, lock.lockfile)).mtimeMs) return 'lockfile changed after the install';
    return { markerMtime: marker };
  } catch {
    return 'no completed install';
  }
}

/**
 * Copy-on-write clone a settled task's completed install INTO the cache, so the next worktree with
 * the same lockfile starts installed. All or nothing (temp dir + atomic rename), time-bounded,
 * bounded to `DEPS_CACHE_KEEP_PER_PROJECT` entries per project. Never throws.
 */
export async function populateDepsCache(
  worktree: string,
  opts: CloneDepsOptions & { repoRoot?: string } = {},
): Promise<DepsCachePopulateOutcome> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0') return { status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' };
  const tool = cloneFn(opts);
  if (!tool) return { status: 'skipped', reason: 'no copy-on-write clone on this platform' };
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  let temp: string | undefined;
  try {
    const lock = detectLockfile(worktree);
    if (!lock) return { status: 'skipped', reason: 'no lockfile' };
    const install = completedInstall(worktree, lock);
    if (typeof install === 'string') return { status: 'skipped', reason: install };
    const project = opts.repoRoot ? canonical(opts.repoRoot) : await projectRootOf(worktree);
    if (!project) return { status: 'skipped', reason: 'not a git worktree' };
    const cacheDir = opts.cacheDir ?? depsCacheDir();
    const key = cacheKey(project, lock, opts);
    const entry = join(cacheDir, key);
    if (readEntry(entry)) {
      touchEntry(entry);
      return { status: 'present', key };
    }
    ensureCacheDir(cacheDir);
    sweepStale(cacheDir);
    if (readdirSync(cacheDir).some((name) => name.startsWith(`${key}.tmp-`))) return { status: 'skipped', reason: 'already being populated' };
    const rels = installedDirs(worktree);
    if (!rels.length) return { status: 'skipped', reason: 'nothing to cache' };
    const space = (opts.probe ?? probeDiskSpace)(cacheDir);
    if (space && diskLevel(space) !== 'ok') return { status: 'skipped', reason: 'low disk space' };

    temp = join(cacheDir, `${key}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`);
    for (const rel of rels) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('time budget exhausted');
      const parent = join(temp, ENTRY_TREE, rel);
      mkdirSync(parent, { recursive: true });
      await tool.clone(join(worktree, rel, 'node_modules'), join(parent, 'node_modules'), left);
    }
    // An install that ran while we cloned leaves a mixed tree: discard it.
    if (statSync(join(worktree, 'node_modules', lock.marker!)).mtimeMs !== install.markerMtime) throw new Error('install changed during caching');
    const meta: EntryMeta = { project, lockfile: lock.lockfile, dirs: rels, createdAt: new Date().toISOString() };
    writeFileSync(join(temp, ENTRY_META), JSON.stringify(meta));
    try {
      renameSync(temp, entry);
    } catch (error) {
      if (readEntry(entry)) { await rm(temp, { recursive: true, force: true }); return { status: 'present', key }; }
      throw error;
    }
    temp = undefined;
    const evicted = await evictDepsCache(cacheDir, project);
    return { status: 'populated', key, dirs: rels.map((r) => r || '.'), ms: Date.now() - started, evicted };
  } catch (error) {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Drop the temp/trash dirs a dead process left (a live populate's temp is younger than this). */
function sweepStale(cacheDir: string): void {
  for (const name of readdirSync(cacheDir)) {
    if (!name.includes('.tmp-') && !name.includes('.trash-')) continue;
    const path = join(cacheDir, name);
    try {
      if (name.includes('.trash-') || Date.now() - lstatSync(path).mtimeMs > STALE_TEMP_MS) void rm(path, { recursive: true, force: true }).catch(() => undefined);
    } catch { /* raced */ }
  }
}

/** Keep the `keep` most recently used entries of this project; rename the rest aside, then remove. */
export async function evictDepsCache(cacheDir: string, project: string, keep = DEPS_CACHE_KEEP_PER_PROJECT): Promise<number> {
  const mine: Array<{ path: string; used: number }> = [];
  for (const name of readdirSync(cacheDir)) {
    if (name.includes('.')) continue;
    const path = join(cacheDir, name);
    const meta = readEntry(path);
    if (meta?.project !== project) continue;
    try { mine.push({ path, used: statSync(join(path, ENTRY_META)).mtimeMs }); } catch { /* raced */ }
  }
  mine.sort((a, b) => b.used - a.used);
  let evicted = 0;
  for (const { path } of mine.slice(keep)) {
    const trash = `${path}.trash-${randomBytes(4).toString('hex')}`;
    try {
      renameSync(path, trash);
      evicted += 1;
      await rm(trash, { recursive: true, force: true });
    } catch { /* another process evicted it first */ }
  }
  return evicted;
}

/**
 * Would `cloneWorktreeDeps` restore this worktree's `node_modules` from the cache? True when a
 * complete entry for its current lockfile covers every `node_modules` it has now — so a kept tree's
 * `node_modules` can be deleted and re-cloned later. Never throws.
 */
export async function hasCachedDeps(worktreePath: string, opts: CloneDepsOptions = {}): Promise<boolean> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0' || !cloneFn(opts)) return false;
  try {
    const lock = detectLockfile(worktreePath);
    if (!lock) return false;
    const project = await projectRootOf(worktreePath);
    if (!project) return false;
    const meta = readEntry(join(opts.cacheDir ?? depsCacheDir(), cacheKey(project, lock, opts)));
    if (!meta) return false;
    const cached = new Set(meta.dirs);
    return installedDirs(worktreePath).every((rel) => cached.has(rel));
  } catch {
    return false;
  }
}

/** One line for the run's lifecycle notes. */
export function depsCloneNote(outcome: Extract<DepsCloneOutcome, { status: 'cloned' }>): string {
  const from = outcome.fromCache ? 'cezar\'s dependency cache' : outcome.fromMainCheckout ? 'the main checkout' : `worktree ${basename(outcome.source)}`;
  const dirs = outcome.dirs.map((d) => (d === '.' ? 'node_modules' : `${d}/node_modules`)).join(', ');
  return `dependencies cloned from ${from} (${dirs}; ${outcome.method}, ${(outcome.ms / 1000).toFixed(1)}s) — the lockfile matches, so no install is needed`;
}
