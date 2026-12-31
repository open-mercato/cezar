// Give a task worktree its dependencies by copy-on-write cloning `node_modules` out of cezar's
// lockfile-keyed cache instead of a full install per worktree (resource caution goal, item 4).
//
// Trust model (PR #2657 review): the cache is the ONLY source. A task worktree or the main checkout
// is never cloned from, because an agent (or anything it ran) can plant code in its `node_modules`
// that the next task and cezar's own check steps would execute. An entry is filled only by a clean
// install cezar runs itself, in a staging dir outside every worktree, from the lockfile and
// manifests read out of GIT at a commit of the BASE branch (never the editable tree, never a PR
// head or a task commit): `npm ci` or `pnpm install --frozen-lockfile`. A miss installs only when
// the worktree's inputs equal that commit's, so the lookup key and the fill key are one key. The key covers every input byte (lockfile, each package.json,
// pnpm-workspace.yaml, .npmrc) plus platform, arch, Node major and project, so an entry is served
// only to a tree that would install exactly the same thing itself. Root and workspace lifecycle
// scripts are stripped before the install (they are repository code that could write anything into
// the shared tree); dependencies' own install scripts run, as the lockfile's integrity hashes pin
// them. Clones only — APFS clonefile(2) (`cp -c` as fallback) or `cp --reflink=always` — never hardlinks or
// symlinks, which would share writable inodes with the cache. Every clone and install lands in
// `<cache>/.staging/` and is renamed into place only when complete; a killed process leaves its
// staging there (never in a worktree), swept by `sweepStaleDepsStaging`. Best-effort: any miss or
// failure leaves the worktree a plain checkout and the agent installs as before.
import { execFile } from './core/process-launch.ts';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { access, readdir, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { isSafeGitRef } from './git-refs.ts';
import { resolveTaskRemotes, splitRemoteRef } from './git-remotes.ts';
import { diskLevel, probeDiskSpace, type DiskSpace } from './disk-space.ts';
import { cezarHomeDir } from './paths.ts';
import { SPOTLIGHT_MARKER } from './spotlight-exclusion.ts';
import { DEFAULT_MAX_HEAVY_RUNS } from './workspace/config.ts';
import { acquireHeavySlot } from './workspace/heavy-slots.ts';

const execFileAsync = promisify(execFile);

type PackageManager = 'npm' | 'pnpm';
/** Lockfile → the manager cezar installs it with and the file its COMPLETED install leaves in
 *  `node_modules` (`null`: cezar runs no install for it, so it is never cached). */
const LOCKFILES: ReadonlyArray<readonly [lockfile: string, manager: PackageManager | null, marker: string | null]> = [
  ['pnpm-lock.yaml', 'pnpm', '.modules.yaml'],
  ['package-lock.json', 'npm', '.package-lock.json'],
  ['npm-shrinkwrap.json', 'npm', '.package-lock.json'],
  // yarn berry runs the repo's own `yarnPath` release and bun has no trusted marker: not cached.
  ['yarn.lock', null, null],
  ['bun.lock', null, null],
  ['bun.lockb', null, null],
];
/** Root files besides the manifests that change what an install produces. */
const EXTRA_INPUTS = ['pnpm-workspace.yaml', '.npmrc'];
/** Bumped whenever what an entry contains or how it is filled changes: older entries are dropped. */
const CACHE_VERSION = 2;
const DEFAULT_BUDGET_MS = 120_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 15 * 60_000;
/** Workspace packages sit a few levels down (`packages/x`, `apps/web/y`); deeper is not worth a walk. */
const MAX_PACKAGE_DEPTH = 3;
/** Cache entries kept per project; the least recently used beyond this are evicted. */
export const DEPS_CACHE_KEEP_PER_PROJECT = 3;
/** Staging older than this belongs to a dead or stuck process, whatever its pid says. */
const STALE_STAGING_MS = 2 * 60 * 60_000;
const ENTRY_META = 'meta.json';
const ENTRY_TREE = 'tree';
const STAGING = '.staging';
/** What the pre-#2657 clone left next to `node_modules` inside a worktree. */
const LEGACY_CLONE_TEMP = /^node_modules\.cez-clone-(\d+)$/;

export type DepsCloneOutcome =
  | { status: 'cloned'; source: string; dirs: string[]; method: CloneMethod; ms: number }
  | { status: 'skipped'; reason: string; installing?: boolean };

export type DepsCachePopulateOutcome =
  | { status: 'populated'; key: string; dirs: string[]; ms: number; evicted: number }
  | { status: 'present'; key: string }
  | { status: 'skipped'; reason: string };

/** Runs the frozen install in `cwd` (test seam: the real one spawns npm/pnpm). */
export type DepsInstallFn = (cwd: string, manager: PackageManager, env: NodeJS.ProcessEnv, timeoutMs: number) => Promise<void>;

export interface CloneDepsOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  budgetMs?: number;
  probe?: (path: string) => DiskSpace | undefined;
  /** Test seam: the copy-on-write clone of one directory. */
  clone?: (src: string, dest: string, timeoutMs: number) => Promise<void>;
  /** Test seam: the processes the default clone runs (`osascript`, `cp`). */
  exec?: CloneExecFn;
  /** Defaults to `<cezar home>/cache/node-modules`. */
  cacheDir?: string;
  /** Test seam for the cache key (the Node major is part of it). */
  nodeVersion?: string;
  arch?: string;
  /** Test seam: the install a cache miss starts. Passing one also enables miss installs. */
  install?: DepsInstallFn;
  /** Heavy-slot directory and limit (tests point it at a temp dir). */
  heavySlotsDir?: string;
  heavyLimit?: number;
  installTimeoutMs?: number;
  /** The PROJECT's configured base branch (never a run's fork point, a sha or a task branch): a
   *  miss installs only inputs committed on it. Without one, the base remote's default branch. */
  trustedBase?: string;
  /** False for runs whose tree holds code nobody vetted (pull-request heads): clone, never install. */
  allowInstall?: boolean;
}

/** Miss installs are armed by `serve` boot; headless runs and unrelated tests never spawn one. */
let installsArmed = false;
let armedHeavyLimit: () => number = () => DEFAULT_MAX_HEAVY_RUNS;
export function enableDepsCacheInstalls(opts: { heavyLimit?: () => number } = {}): void {
  installsArmed = true;
  if (opts.heavyLimit) armedHeavyLimit = opts.heavyLimit;
}

export function depsCacheDir(): string {
  return join(cezarHomeDir(), 'cache', 'node-modules');
}

function isDir(path: string): boolean {
  try { return lstatSync(path).isDirectory(); } catch { return false; }
}

function exists(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}

function canonical(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

/** Is `name` a crashed `.cez-deps-<worktree>-<pid>-<hex>` clone stage (the #2657 layout, staged
 *  beside the worktrees) whose owner is gone? `pruneOrphans` removes those quietly. */
export function isStaleDepsStage(name: string, isAlive: (pid: number) => boolean = alive): boolean {
  const match = /^\.cez-deps-.+-(\d+)-[0-9a-f]{8}$/.exec(name);
  return !!match && !isAlive(Number(match[1]));
}

/** Remove such a stage off the event loop (a node_modules clone is huge). Never rejects. */
export async function removeStaleDepsStage(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch(() => undefined); // retried on the next pass
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 256 << 20, encoding: 'utf8', timeout: 60_000 });
  return stdout;
}

async function gitBytes(cwd: string, args: string[]): Promise<Buffer> {
  const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: 256 << 20, encoding: 'buffer', timeout: 60_000 });
  return stdout;
}

// ── Inputs and key ──────────────────────────────────────────────────────────────────────────────

interface DepsInputs {
  lockfile: string;
  manager: PackageManager | null;
  marker: string | null;
  /** Repo-relative path → bytes: the lockfile, every manifest and the extra root inputs. */
  files: Map<string, Buffer>;
}

/** Tracked paths that feed an install: root lockfile/extras and package.json up to the walk depth. */
function inputPaths(tracked: string[]): { lock?: (typeof LOCKFILES)[number]; paths: string[] } {
  const set = new Set(tracked);
  const lock = LOCKFILES.find(([name]) => set.has(name));
  if (!lock) return { paths: [] };
  const manifests = tracked.filter((path) => {
    const parts = path.split('/');
    return parts[parts.length - 1] === 'package.json' && parts.length - 1 <= MAX_PACKAGE_DEPTH
      && !parts.slice(0, -1).some((part) => part === 'node_modules' || part.startsWith('.'));
  });
  return { lock, paths: [lock[0], ...EXTRA_INPUTS.filter((name) => set.has(name)), ...manifests] };
}

/** The inputs as the worktree has them now (tracked paths, working-tree bytes). */
async function worktreeInputs(worktree: string): Promise<DepsInputs | undefined> {
  const tracked = (await git(worktree, ['ls-files', '-z'])).split('\0').filter(Boolean);
  const { lock, paths } = inputPaths(tracked);
  if (!lock) return undefined;
  const files = new Map<string, Buffer>();
  for (const path of paths) {
    try { files.set(path, readFileSync(join(worktree, path))); } catch { /* deleted in the tree */ }
  }
  if (!files.has(lock[0])) return undefined;
  return { lockfile: lock[0], manager: lock[1], marker: lock[2], files };
}

/** The inputs as committed at `commit` — git objects only, never the agent-editable tree. */
async function commitInputs(repo: string, commit: string): Promise<DepsInputs | undefined> {
  const tracked = (await git(repo, ['ls-tree', '-r', '-z', '--name-only', commit])).split('\0').filter(Boolean);
  const { lock, paths } = inputPaths(tracked);
  if (!lock) return undefined;
  const files = new Map<string, Buffer>();
  for (const path of paths) files.set(path, await gitBytes(repo, ['show', `${commit}:${path}`]));
  return { lockfile: lock[0], manager: lock[1], marker: lock[2], files };
}

/** Every input byte + platform, arch, Node major and project: a tree built for any other value of
 *  these is not what this worktree would install. */
function cacheKey(project: string, inputs: DepsInputs, opts: CloneDepsOptions): string {
  const major = (opts.nodeVersion ?? process.versions.node).split('.')[0];
  const hash = createHash('sha256');
  for (const part of [`v${CACHE_VERSION}`, opts.platform ?? process.platform, opts.arch ?? process.arch, `node${major}`, project]) {
    hash.update(part).update('\0');
  }
  for (const path of [...inputs.files.keys()].sort()) {
    const bytes = inputs.files.get(path)!;
    hash.update(path).update('\0').update(String(bytes.length)).update('\0').update(bytes);
  }
  return hash.digest('hex').slice(0, 32);
}

/** The main checkout a worktree belongs to (the cache is bounded per project). */
async function projectRootOf(worktree: string): Promise<string | undefined> {
  try {
    const common = (await git(worktree, ['rev-parse', '--git-common-dir'])).trim();
    return canonical(dirname(isAbsolute(common) ? common : join(worktree, common)));
  } catch {
    return undefined;
  }
}

// ── Cache entries ───────────────────────────────────────────────────────────────────────────────

interface EntryMeta { version: number; project: string; lockfile: string; commit: string; dirs: string[]; createdAt: string }

/** A complete entry of this cache version: renamed into place only after the install and its meta. */
function readEntry(entry: string): EntryMeta | undefined {
  try {
    const meta = JSON.parse(readFileSync(join(entry, ENTRY_META), 'utf8')) as EntryMeta;
    return meta.version === CACHE_VERSION && typeof meta.project === 'string' && Array.isArray(meta.dirs) ? meta : undefined;
  } catch {
    return undefined;
  }
}

/** Mark the entry most recently used (its meta mtime is the LRU clock). */
function touchEntry(entry: string): void {
  try { const now = new Date(); utimesSync(join(entry, ENTRY_META), now, now); } catch { /* best effort */ }
}

function ensureCacheDir(cacheDir: string): string {
  mkdirSync(join(cacheDir, STAGING), { recursive: true });
  const marker = join(cacheDir, SPOTLIGHT_MARKER);
  if (!exists(marker)) writeFileSync(marker, '');
  return join(cacheDir, STAGING);
}

/** `<cache>/.staging/<kind>-<pid>-<rand>`: the pid lets a sweep tell a dead owner's leftovers. */
function stagingPath(cacheDir: string, kind: string): string {
  return join(ensureCacheDir(cacheDir), `${kind}-${process.pid}-${randomBytes(4).toString('hex')}`);
}

/** Repo-relative package dirs (root + workspace packages, a few levels down) matching `keep`. */
function walkPackageDirs(root: string, keep: (dir: string, rel: string) => boolean): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    const rel = relative(root, dir);
    if (exists(join(dir, 'package.json')) && keep(dir, rel)) found.push(rel);
    if (depth >= MAX_PACKAGE_DEPTH) return;
    let entries: string[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return; }
    for (const name of entries) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      walk(join(dir, name), depth + 1);
    }
  };
  walk(root, 0);
  return found;
}

/** Async twin of `walkPackageDirs(root, () => true)`: yields to the event loop on every I/O (#3086). */
export async function walkPackageDirsAsync(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (await access(join(dir, 'package.json')).then(() => true, () => false)) found.push(relative(root, dir));
    if (depth >= MAX_PACKAGE_DEPTH) return;
    let entries: string[] = [];
    try { entries = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return; }
    for (const name of entries) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      await walk(join(dir, name), depth + 1);
    }
  };
  await walk(root, 0);
  return found;
}

/** Package dirs of the worktree whose cached counterpart has a `node_modules` and which have none,
 *  or only an incomplete one (`replace`): a slim or kill mid-`rm` leaves a partial tree (#2657). */
function packageDirs(worktree: string, tree: string, marker: string | null): { rels: string[]; replace: Set<string> } {
  const replace = new Set<string>();
  const rels = walkPackageDirs(worktree, (dir, rel) => {
    const cached = join(tree, rel, 'node_modules');
    if (!isDir(cached)) return false;
    const have = join(dir, 'node_modules');
    if (!exists(have)) return true;
    if (!incompleteDeps(have, cached, rel === '' ? marker : null)) return false;
    replace.add(rel);
    return true;
  });
  return { rels, replace };
}

/** A real `node_modules` that lacks the install's completion marker or a top-level (or scoped)
 *  entry the cache has. Same key, so nothing the agent did can explain the gap. */
function incompleteDeps(have: string, cached: string, marker: string | null): boolean {
  if (!isDir(have)) return false; // a file or symlink there is not ours to replace
  if (marker && !exists(join(have, marker))) return true;
  const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
  const present = new Set(list(have));
  for (const name of list(cached)) {
    if (!present.has(name)) return true;
    if (name.startsWith('@') && isDir(join(cached, name))) {
      const scoped = new Set(list(join(have, name)));
      if (list(join(cached, name)).some((child) => !scoped.has(child))) return true;
    }
  }
  return false;
}

/** Package dirs that hold an installed (real, not symlinked) `node_modules`. */
function installedDirs(root: string): string[] {
  return walkPackageDirs(root, (dir) => isDir(join(dir, 'node_modules')));
}

/** `node_modules` must be gitignored, or autosave would commit the clone. */
async function nodeModulesIgnored(worktree: string, rels: string[]): Promise<boolean> {
  try {
    // Trailing slash: the dir does not exist yet, and `node_modules/` patterns match dirs only.
    // Exits 0 when ANY path is ignored and prints each ignored one; require all of them.
    const stdout = await git(worktree, ['check-ignore', ...rels.map((rel) => `${join(rel, 'node_modules')}/`)]);
    return stdout.split('\n').filter(Boolean).length === rels.length;
  } catch {
    return false;
  }
}

/** `clonefile`: one clonefile(2) per directory; `cp-clone`: macOS `cp -c -R`, file by file (the
 *  fallback); `reflink`: Linux `cp --reflink=always`. */
export type CloneMethod = 'clonefile' | 'cp-clone' | 'reflink';

function cloneCommand(platform: NodeJS.Platform): { method: CloneMethod; args: (src: string, dest: string) => string[] } | undefined {
  // macOS `cp -c` clones every file with clonefile(2) and fails (rather than copying) off APFS.
  if (platform === 'darwin') return { method: 'cp-clone', args: (src, dest) => ['-c', '-R', src, dest] };
  // `--reflink=always` fails on a filesystem without reflinks (ext4) instead of a full copy.
  if (platform === 'linux') return { method: 'reflink', args: (src, dest) => ['-a', '--reflink=always', src, dest] };
  return undefined;
}

/** Clone one directory before the absolute `deadline`; resolves to the method it used. */
type CloneFn = (src: string, dest: string, deadline: number) => Promise<CloneMethod>;
/** Test seam for the default clone's processes (`osascript`, `cp`). */
export type CloneExecFn = (file: string, args: string[], timeoutMs: number) => Promise<void>;

const BUDGET_EXHAUSTED = 'time budget exhausted';

function remaining(deadline: number): number {
  const left = deadline - Date.now();
  if (left <= 0) throw new Error(BUDGET_EXHAUSTED);
  return left;
}

const defaultExec: CloneExecFn = async (file, args, timeoutMs) => {
  await execFileAsync(file, args, { timeout: timeoutMs, killSignal: 'SIGKILL' });
};

/** The clone for one pass (`cloneWorktreeDeps` call): a failed directory clonefile is remembered
 *  for the rest of the pass, so a non-APFS volume runs one `osascript`, not one per package. */
function cloneFn(opts: CloneDepsOptions): { clone: CloneFn; method: CloneMethod } | undefined {
  const platform = opts.platform ?? process.platform;
  const tool = cloneCommand(platform);
  if (!tool) return undefined;
  if (opts.clone) {
    const seam = opts.clone;
    const method = platform === 'darwin' ? 'clonefile' : tool.method;
    return { method, clone: async (src, dest, deadline) => { await seam(src, dest, remaining(deadline)); return method; } };
  }
  const exec = opts.exec ?? defaultExec;
  const cp = async (src: string, dest: string, deadline: number): Promise<CloneMethod> => {
    await exec('cp', tool.args(src, dest), remaining(deadline));
    return tool.method;
  };
  if (platform !== 'darwin') return { method: tool.method, clone: cp };
  let directFailed = false;
  return {
    method: 'clonefile',
    clone: (src, dest, deadline) => oneCloneAtATime(deadline, async () => {
      // Re-checked here: the time spent queued counts against the pass's budget.
      if (!directFailed) {
        try {
          // The timeout is a bound on osascript, not on the clone: SIGKILL cannot interrupt a
          // clonefile(2) in progress, and the process dies only once that syscall returns.
          await exec('osascript', ['-l', 'JavaScript', '-e', CLONE_DIR_JXA, src, dest], remaining(deadline));
          if (isDir(dest)) return 'clonefile';
        } catch (error) {
          if (error instanceof Error && error.message === BUDGET_EXHAUSTED) throw error;
        }
        directFailed = true;
      }
      await rm(dest, { recursive: true, force: true }); // whatever a failed or killed clone left
      return cp(src, dest, deadline);
    }),
  };
}

/** One clonefile(2) of the whole directory, through JXA (osascript ships with macOS; Node has no
 *  binding). `cp -c -R` clones file by file: 32 s of system CPU for a 132k-entry pnpm tree, 2 s this way.
 *  A directory clonefile is not atomic (a kill can leave part of the tree), which is why every clone
 *  lands in cache-side staging and is renamed into the worktree only once complete. */
const CLONE_DIR_JXA = `function run(argv) {
  ObjC.bindFunction('clonefile', ['int', ['char *', 'char *', 'unsigned int']]);
  if ($.clonefile(argv[0], argv[1], 1) !== 0) throw new Error('clonefile failed');
}`;

/** macOS clones are kernel-heavy and every entry they create is an fsevent: tasks launched together
 *  queue here instead of running three at once. Bounded: a queued clone gives up at its own pass's
 *  deadline. Linux reflinks are not queued (nothing measured there calls for it). */
let cloneQueue: Promise<unknown> = Promise.resolve();
function oneCloneAtATime<T>(deadline: number, job: () => Promise<T>): Promise<T> {
  let started = false;
  const next = cloneQueue.then(() => { started = true; return job(); });
  cloneQueue = next.catch(() => undefined);
  // Only while queued: a job that started is bounded by its own timeouts and must not be abandoned
  // mid-clone. One given up here still takes its turn and throws at `remaining` before spawning.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { if (!started) reject(new Error(BUDGET_EXHAUSTED)); }, Math.max(0, deadline - Date.now()));
    timer.unref?.();
  });
  return Promise.race([next, expired]).finally(() => clearTimeout(timer));
}

/** Clone `<tree>/<rel>/node_modules` for every rel into cache-side staging, then rename them all in.
 *  All or nothing: a failure removes what this pass landed, so no package is left without its
 *  workspace siblings' deps. A `replace` rel's incomplete `node_modules` is removed first. */
async function cloneDirsInto(
  worktree: string, tree: string, rels: string[], replace: Set<string>, clone: CloneFn, cacheDir: string, deadline: number,
): Promise<{ cloned: string[]; method: CloneMethod | undefined } | { failed: string }> {
  const staged: Array<{ rel: string; temp: string }> = [];
  const landed: string[] = [];
  // Replaced incomplete trees wait in staging (same volume as the clones) until every rename landed.
  const parked: Array<{ dest: string; aside: string }> = [];
  let current = '';
  let method: CloneMethod | undefined;
  try {
    for (const rel of rels) {
      current = rel;
      remaining(deadline);
      const temp = stagingPath(cacheDir, 'clone');
      staged.push({ rel, temp });
      const used = await clone(join(tree, rel, 'node_modules'), temp, deadline);
      // One fallback in the pass names the pass: the slow path must show in the note.
      if (method === undefined || used !== 'clonefile') method = used;
    }
    for (const { rel, temp } of staged) {
      current = rel;
      const dest = join(worktree, rel, 'node_modules');
      if (exists(dest)) {
        if (!replace.has(rel)) throw new Error('appeared meanwhile');
        const aside = stagingPath(cacheDir, 'replaced');
        renameSync(dest, aside);
        parked.push({ dest, aside });
      }
      renameSync(temp, dest); // EXDEV (worktree on another volume) fails here
      landed.push(rel);
    }
    for (const { aside } of parked) await rm(aside, { recursive: true, force: true });
    return { cloned: landed.map((rel) => rel || '.'), method };
  } catch (error) {
    // Awaited: the parked copies are renamed back onto these same paths below.
    for (const rel of landed) await rm(join(worktree, rel, 'node_modules'), { recursive: true, force: true }).catch(() => undefined);
    for (const { temp } of staged) await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    // A failed pass leaves the tree as it found it, partial trees included (PR #2657 re-review nit).
    // A copy that cannot go back is not deleted here, but it sits in staging, which the next sweep
    // clears (`sweepStaleDepsStaging`): say so rather than promise it is kept. It is regenerable.
    const stranded: string[] = [];
    for (const { dest, aside } of parked) { try { renameSync(aside, dest); } catch { stranded.push(aside); } }
    const failed = error instanceof Error && error.message === BUDGET_EXHAUSTED ? '' : join(current, 'node_modules');
    const note = `previous node_modules could not be put back; reinstall to restore it (left in cezar's staging at ${stranded.join(', ')} until the next sweep deletes it)`;
    if (stranded.length) process.stderr.write(`cezar: ${worktree}: ${note}\n`);
    return { failed: stranded.length ? `${failed || 'clone'} (${note})` : failed };
  }
}

// ── Clone (the hit path) ────────────────────────────────────────────────────────────────────────

/**
 * Clone dependencies into a worktree from cezar's cache. Never throws; a complete `node_modules`
 * already there is left alone, an incomplete one is replaced. On a miss whose inputs match the base
 * branch it starts (in the background, when armed) the cezar-run install of them, and returns at once.
 */
export async function cloneWorktreeDeps(worktree: string, opts: CloneDepsOptions = {}): Promise<DepsCloneOutcome> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0') return { status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' };
  const tool = cloneFn(opts);
  if (!tool) return { status: 'skipped', reason: 'no copy-on-write clone on this platform' };
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? DEFAULT_BUDGET_MS);
  try {
    const inputs = await worktreeInputs(worktree);
    if (!inputs) return { status: 'skipped', reason: 'no lockfile' };
    const project = await projectRootOf(worktree);
    if (!project) return { status: 'skipped', reason: 'not a git worktree' };
    const cacheDir = opts.cacheDir ?? depsCacheDir();
    const key = cacheKey(project, inputs, opts);
    const entry = join(cacheDir, key);
    if (!readEntry(entry)) {
      const lacking = `no cached install for this ${inputs.lockfile} yet`;
      if (!installsArmed && !opts.install) return { status: 'skipped', reason: lacking };
      if (opts.allowInstall === false) return { status: 'skipped', reason: `${lacking}; cezar installs none for a pull-request head` };
      // Trust comes from the project's own config, never from what the caller forked from.
      const trustedBase = opts.trustedBase ?? await import('./config.ts').then((m) => m.loadConfig(project)).then((c) => c.baseBranch, () => undefined);
      const trusted = await baseCommitWithKey(worktree, project, key, { ...opts, trustedBase });
      if (!trusted) return { status: 'skipped', reason: `${lacking}, and its install inputs differ from the base branch, so cezar installs none` };
      const installing = startDepsInstall(worktree, trusted, key, project, opts);
      return { status: 'skipped', reason: `${lacking}${installing ? ' — cezar is installing one in the background' : ''}`, ...(installing ? { installing } : {}) };
    }
    const tree = join(entry, ENTRY_TREE);
    const { rels, replace } = packageDirs(worktree, tree, inputs.marker);
    if (!rels.length) return { status: 'skipped', reason: 'nothing to clone' };
    const space = (opts.probe ?? probeDiskSpace)(worktree);
    if (space && diskLevel(space) !== 'ok') return { status: 'skipped', reason: 'low disk space' };
    if (!(await nodeModulesIgnored(worktree, rels))) return { status: 'skipped', reason: 'node_modules is not gitignored' };
    const result = await cloneDirsInto(worktree, tree, rels, replace, tool.clone, cacheDir, deadline);
    if ('failed' in result) return { status: 'skipped', reason: result.failed ? `clone failed for ${result.failed}` : BUDGET_EXHAUSTED };
    touchEntry(entry);
    return { status: 'cloned', source: entry, dirs: result.cloned, method: result.method ?? tool.method, ms: Date.now() - started };
  } catch (error) {
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  }
}

// ── Populate (the miss path: cezar's own clean install) ─────────────────────────────────────────

const installsInFlight = new Map<string, Promise<DepsCachePopulateOutcome>>();
/** Keys whose install failed in this process: not retried on every worktree until a restart. */
const failedKeys = new Set<string>();

/** Start the miss install of `commit`'s inputs (keyed `key`) unless one is running. True when one runs. */
function startDepsInstall(worktree: string, commit: string, key: string, project: string, opts: CloneDepsOptions): boolean {
  if (installsInFlight.has(key)) return true;
  const job = populateDepsCache(worktree, commit, { ...opts, project, expectKey: key })
    .finally(() => installsInFlight.delete(key));
  installsInFlight.set(key, job);
  return true;
}

/** A branch name that can stand for the project's base: not a sha, not a task branch, not `HEAD`. */
function trustableBranch(name: string | undefined): boolean {
  return !!name && name !== 'HEAD' && !/^[0-9a-f]{7,64}$/i.test(name) && !name.startsWith('cez/') && isSafeGitRef(name);
}

/**
 * The fully qualified ref of the project's base branch: `refs/remotes/<base remote>/<b>`, or
 * `refs/heads/<b>` when the project has no remote. Only the configured base or the base remote's default branch is trusted —
 * never a run's fork point (a PR head sha, a parent task's branch; PR #2657 re-review).
 */
async function baseRefs(worktree: string, trustedBase: string | undefined): Promise<string[]> {
  const run = (args: string[]) => git(worktree, args).then((stdout) => ({ ok: true, stdout, stderr: '' }), () => ({ ok: false, stdout: '', stderr: '' }));
  const remotes = await resolveTaskRemotes(run);
  let remote = remotes.base;
  let branch = '';
  if (trustableBranch(trustedBase)) {
    const split = splitRemoteRef(trustedBase!, remotes.names);
    if (split.remote) ({ remote, branch } = split);
    else branch = trustedBase!;
  } else if (remote) {
    const head = await run(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
    branch = head.ok && head.stdout.trim().startsWith(`${remote}/`) ? head.stdout.trim().slice(remote.length + 1) : '';
  }
  const names = trustableBranch(branch) ? [branch] : ['main', 'master'];
  // The local branch only without a remote: any same-user process can commit onto local `main`.
  return names.map((name) => (remote ? `refs/remotes/${remote}/${name}` : `refs/heads/${name}`)).filter(isSafeGitRef);
}

/**
 * A commit reachable from the base branch whose install inputs key to `key` — the base tip or its
 * merge-base with HEAD — or undefined. A PR head, a fork or an agent-edited lockfile that differs
 * from base never gets a cezar-run install; the agent installs it as before (#2657 finding 3).
 */
async function baseCommitWithKey(worktree: string, project: string, key: string, opts: CloneDepsOptions): Promise<string | undefined> {
  const seen = new Set<string>();
  for (const ref of await baseRefs(worktree, opts.trustedBase)) {
    const tip = await git(worktree, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then((out) => out.trim(), () => '');
    if (!tip) continue;
    const fork = await git(worktree, ['merge-base', tip, 'HEAD']).then((out) => out.trim(), () => '');
    for (const commit of [tip, fork]) {
      if (!commit || seen.has(commit)) continue;
      seen.add(commit);
      const inputs = await commitInputs(worktree, commit).catch(() => undefined);
      if (inputs && cacheKey(project, inputs, opts) === key) return commit;
    }
  }
  return undefined;
}

/** Settle every background install this process started (tests; a clean shutdown). */
export async function waitForDepsInstalls(): Promise<DepsCachePopulateOutcome[]> {
  return Promise.all([...installsInFlight.values()]);
}

/** Root and workspace lifecycle scripts are repository code: dropped before cezar installs. */
function stripScripts(bytes: Buffer): Buffer {
  const manifest = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
  delete manifest.scripts;
  return Buffer.from(JSON.stringify(manifest, null, 2));
}

/** `.npmrc` keys that would run or load something other than the pinned packages. */
const NPMRC_DENY = /^\s*(script-shell|shell|node-options|git|globalconfig|userconfig|prefix|[\w-]*pnpmfile[\w-]*|store-dir|cache|cache-dir|tmp)\s*=/i;

function stripNpmrc(bytes: Buffer): Buffer {
  return Buffer.from(bytes.toString('utf8').split('\n').filter((line) => !NPMRC_DENY.test(line)).join('\n'));
}

/** Secrets the install has no business seeing; registry auth (NPM_TOKEN, NODE_AUTH_TOKEN) stays. */
function installEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith('CEZ_')) continue;
    if (/TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY/i.test(name) && !/^(NPM_TOKEN|NODE_AUTH_TOKEN|npm_config_)/i.test(name)) continue;
    out[name] = value;
  }
  // The install already holds a heavy slot: a shimmed npm under it must not queue (heavy-shims.ts).
  return { ...out, CEZAR_HEAVY_HELD: '1', CI: '1', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
}

const defaultInstall: DepsInstallFn = async (cwd, manager, env, timeoutMs) => {
  const args = manager === 'pnpm'
    ? ['install', '--frozen-lockfile', '--ignore-pnpmfile', '--config.confirmModulesPurge=false']
    : ['ci', '--no-audit', '--no-fund'];
  await execFileAsync(manager, args, { cwd, env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 64 << 20 });
};

/**
 * Fill the cache entry for `commit`'s inputs with a frozen install cezar runs itself, in staging
 * outside every worktree, under a heavy slot; renamed into the cache only when complete. Never
 * throws. Exported for tests — production reaches it through a `cloneWorktreeDeps` miss.
 */
export async function populateDepsCache(
  repo: string,
  commit: string,
  opts: CloneDepsOptions & { project?: string; expectKey?: string } = {},
): Promise<DepsCachePopulateOutcome> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0') return { status: 'skipped', reason: 'CEZ_WORKTREE_DEPS=0' };
  if (!cloneFn(opts)) return { status: 'skipped', reason: 'no copy-on-write clone on this platform' };
  const started = Date.now();
  let staging: string | undefined;
  let slot: { release(): void } | undefined;
  try {
    const inputs = await commitInputs(repo, commit);
    if (!inputs) return { status: 'skipped', reason: 'no lockfile' };
    if (!inputs.manager || !inputs.marker) return { status: 'skipped', reason: `cezar runs no install for ${inputs.lockfile}` };
    const project = opts.project ?? await projectRootOf(repo);
    if (!project) return { status: 'skipped', reason: 'not a git worktree' };
    const cacheDir = opts.cacheDir ?? depsCacheDir();
    const key = cacheKey(project, inputs, opts);
    if (opts.expectKey && key !== opts.expectKey) return { status: 'skipped', reason: 'the inputs changed under the install' };
    const entry = join(cacheDir, key);
    if (readEntry(entry)) { touchEntry(entry); return { status: 'present', key }; }
    if (failedKeys.has(key)) return { status: 'skipped', reason: 'install failed earlier in this process' };
    const stagingDir = ensureCacheDir(cacheDir);
    if (readdirSync(stagingDir).some((name) => name.startsWith(`install-${key}-`) && ownerAlive(name))) {
      return { status: 'skipped', reason: 'already being installed' };
    }
    const space = (opts.probe ?? probeDiskSpace)(cacheDir);
    if (space && diskLevel(space) !== 'ok') return { status: 'skipped', reason: 'low disk space' };

    staging = stagingPath(cacheDir, `install-${key}`);
    const tree = join(staging, ENTRY_TREE);
    for (const [path, bytes] of inputs.files) {
      mkdirSync(join(tree, dirname(path)), { recursive: true });
      const name = path.split('/').pop();
      writeFileSync(join(tree, path), name === 'package.json' ? stripScripts(bytes) : name === '.npmrc' ? stripNpmrc(bytes) : bytes);
    }
    slot = await acquireHeavySlot({
      limit: opts.heavyLimit ?? armedHeavyLimit(),
      label: `dependency install (${inputs.lockfile})`,
      ...(opts.heavySlotsDir ? { dir: opts.heavySlotsDir } : {}),
    });
    try {
      await (opts.install ?? defaultInstall)(tree, inputs.manager, installEnv(env), opts.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS);
    } catch (error) {
      failedKeys.add(key);
      throw error;
    } finally {
      slot.release();
      slot = undefined;
    }
    if (!exists(join(tree, 'node_modules', inputs.marker))) throw new Error('the install left no completion marker');
    const meta: EntryMeta = { version: CACHE_VERSION, project, lockfile: inputs.lockfile, commit, dirs: installedDirs(tree), createdAt: new Date().toISOString() };
    writeFileSync(join(staging, ENTRY_META), JSON.stringify(meta));
    try {
      renameSync(staging, entry);
    } catch (error) {
      if (readEntry(entry)) return { status: 'present', key };
      throw error;
    }
    staging = undefined;
    const evicted = await evictDepsCache(cacheDir, project);
    return { status: 'populated', key, dirs: meta.dirs.map((d) => d || '.'), ms: Date.now() - started, evicted };
  } catch (error) {
    return { status: 'skipped', reason: error instanceof Error ? error.message : String(error) };
  } finally {
    slot?.release();
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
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
    const trash = join(ensureCacheDir(cacheDir), `trash-${process.pid}-${randomBytes(4).toString('hex')}`);
    try {
      renameSync(path, trash);
      evicted += 1;
      await rm(trash, { recursive: true, force: true });
    } catch { /* another process evicted it first */ }
  }
  return evicted;
}

// ── Sweep ───────────────────────────────────────────────────────────────────────────────────────

function ownerAlive(name: string, isAlive: (pid: number) => boolean = alive): boolean {
  const pid = Number(/-(\d+)-[0-9a-f]+$/.exec(name)?.[1]);
  return Number.isInteger(pid) && pid > 0 && (pid === process.pid || isAlive(pid));
}

export interface SweepDepsStagingOptions {
  cacheDir?: string;
  /** A project's worktrees dir: legacy in-worktree clone temps under each tree are swept too. */
  worktreesParent?: string;
  isAlive?: (pid: number) => boolean;
  nowMs?: number;
}

/** Trees already walked for legacy `node_modules.cez-clone-<pid>` temps with none left behind. */
const legacyTempsSwept = new Set<string>();

/**
 * Remove what a killed clone or install left: `<cache>/.staging/*` whose owner is dead (or that is
 * older than any live operation runs), entries of an older cache version (including those filled
 * from task trees before #2657), the pre-#2657 `<key>.tmp-*`/`.trash-*` dirs, and the legacy
 * `node_modules.cez-clone-<pid>` temps inside worktrees. Returns the paths removed. Never throws.
 */
export async function sweepStaleDepsStaging(opts: SweepDepsStagingOptions = {}): Promise<string[]> {
  const removed: string[] = [];
  const isAlive = opts.isAlive ?? alive;
  const now = opts.nowMs ?? Date.now();
  const drop = (path: string): Promise<boolean> =>
    rm(path, { recursive: true, force: true }).then(() => { removed.push(path); return true; }, () => false);
  const cacheDir = opts.cacheDir ?? depsCacheDir();
  const list = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
  for (const name of list(join(cacheDir, STAGING))) {
    const path = join(cacheDir, STAGING, name);
    let old = false;
    try { old = now - lstatSync(path).mtimeMs > STALE_STAGING_MS; } catch { continue; }
    if (old || !ownerAlive(name, isAlive)) await drop(path);
  }
  for (const name of list(cacheDir)) {
    if (name === STAGING || name === SPOTLIGHT_MARKER) continue;
    const path = join(cacheDir, name);
    if (name.includes('.tmp-') || name.includes('.trash-') || (!name.includes('.') && isDir(path) && !readEntry(path))) await drop(path);
  }
  if (opts.worktreesParent) {
    for (const tree of list(opts.worktreesParent)) {
      const root = join(opts.worktreesParent, tree);
      // Legacy temps are no longer created, so a tree needs this walk once per process,
      // not on every sweep (every run end walked every package dir of every worktree, #perf).
      if (legacyTempsSwept.has(root) || !isDir(root)) continue;
      const dirs = await walkPackageDirsAsync(root);
      let pending = false;
      for (const rel of dirs) {
        for (const name of await readdir(join(root, rel)).catch(() => [] as string[])) {
          const pid = Number(LEGACY_CLONE_TEMP.exec(name)?.[1]);
          if (!pid) continue;
          // A live owner's temp, or a dead one whose removal failed, needs another sweep.
          if (pid === process.pid || isAlive(pid) || !(await drop(join(root, rel, name)))) pending = true;
        }
      }
      if (!pending) legacyTempsSwept.add(root);
    }
  }
  return removed;
}

// ── Queries ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Would `cloneWorktreeDeps` restore this worktree's `node_modules` from the cache? True when a
 * complete entry for its current inputs covers every `node_modules` it has now — so a kept tree's
 * `node_modules` can be deleted and re-cloned later. Never throws.
 */
export async function hasCachedDeps(worktreePath: string, opts: CloneDepsOptions = {}): Promise<boolean> {
  const env = opts.env ?? process.env;
  if (env.CEZ_WORKTREE_DEPS === '0' || !cloneFn(opts)) return false;
  try {
    const inputs = await worktreeInputs(worktreePath);
    if (!inputs) return false;
    const project = await projectRootOf(worktreePath);
    if (!project) return false;
    const meta = readEntry(join(opts.cacheDir ?? depsCacheDir(), cacheKey(project, inputs, opts)));
    if (!meta) return false;
    const cached = new Set(meta.dirs);
    return installedDirs(worktreePath).every((rel) => cached.has(rel));
  } catch {
    return false;
  }
}

/** One line for the run's lifecycle notes. */
export function depsCloneNote(outcome: Extract<DepsCloneOutcome, { status: 'cloned' }>): string {
  const dirs = outcome.dirs.map((d) => (d === '.' ? 'node_modules' : `${d}/node_modules`)).join(', ');
  return `dependencies cloned from cezar's dependency cache (${dirs}; ${outcome.method}, ${(outcome.ms / 1000).toFixed(1)}s) — the lockfile matches, so no install is needed`;
}
