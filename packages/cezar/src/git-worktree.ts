import { execFile } from './core/process-launch.ts';
import type { ChildProcess } from 'node:child_process';
import { constants, existsSync, realpathSync, type Dirent } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, readdir, readFile, rm, stat, unlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { stripInheritedEndpointEnv } from './core/agent-env.ts';
import { diskFloorRefusal, ensureDiskRoom } from './disk-space.ts';
import { resolveTaskDiffBase } from './git-diff-base.ts';
import { gitSingleFlight } from './git-single-flight.ts';
import { PROVISION_SKILL_DIRS } from './skill-dirs.ts';
import { pinnedGitEnv } from './git-pin.ts';
import { isSafeGitRef } from './git-refs.ts';
import { resolveTaskRemotes, splitRemoteRef, type TaskRemotes } from './git-remotes.ts';
import { excludeWorktreeFromSpotlight } from './spotlight-exclusion.ts';
import { cloneWorktreeDeps, isStaleDepsStage, removeStaleDepsStage, type DepsCloneOutcome } from './worktree-deps.ts';
import { worktreeInUse } from './worktree-in-use.ts';
import { worktreeRemovalVerdict, type WorktreeKeepReason } from './worktree-removal.ts';

/**
 * Git worktree per task (spec 006). Each run gets its own branch
 * `cez/<id8>` checked out into `.ai/cezar/worktrees/<runId>` so agents never
 * touch the user's working tree. Pattern ported from github-janitor's
 * `git.ts` (createWorktree / autosaveCommit), minus the bare clone — we're
 * already inside a working copy. Everything degrades: helpers never throw
 * except `createWorktree`, whose failure the caller turns into a note.
 */

/** Repo-relative home of all task worktrees (gitignored via .ai/cezar/.gitignore). */
export const WORKTREES_DIR = '.ai/cezar/worktrees';

const DIFF_CAP = 400_000;

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

interface RegisteredWorktree {
  path: string;
  branch?: string;
  /** Its directory is gone; `git worktree prune` would drop the registration. */
  prunable?: boolean;
}

/** Run git, never throw — degradation is the caller's policy. */
function git(
  cwd: string,
  args: string[],
  opts: { timeout?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<GitResult> {
  const pinned = pinnedGitEnv(cwd);
  // A timeout changes what the call can answer, so it is part of the identity like an env is.
  return gitSingleFlight(cwd, args, pinned !== undefined || opts.env !== undefined || opts.timeout !== undefined, () =>
    new Promise<GitResult>((resolve) => {
      execFile(
        'git',
        args,
        { cwd, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8', ...opts, env: stripInheritedEndpointEnv(process.env, pinned ? { ...opts.env, ...pinned } : opts.env) },
        (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }),
      );
    }));
}

/** Upper bound on the pre-fork fetch; a slow or unreachable remote must not stall task start. */
const FETCH_TIMEOUT_MS = 15_000;

/** The base (PR-target) and push remotes of `dir` (`git-remotes.ts`). */
export function taskRemotes(dir: string): Promise<TaskRemotes> {
  return resolveTaskRemotes((args) => git(dir, args));
}

/**
 * Refresh `<remote>/<base>` so a new task forks from the newest upstream tip,
 * not whatever the remote-tracking ref happened to hold at the last manual
 * fetch. Best effort: offline, auth required or a timeout all leave the
 * existing refs untouched. The explicit refspec updates the tracking ref even
 * when the remote has a narrowed fetch config. Skipped under `CEZ_DRY_RUN=1`,
 * which must stay network-free.
 */
async function fetchBase(repoRoot: string, remote: string, base: string): Promise<void> {
  if (process.env.CEZ_DRY_RUN === '1') return;
  // The name is spliced into a refspec — only a well-formed branch name may be.
  const wellFormed = await git(repoRoot, ['check-ref-format', `refs/heads/${base}`]);
  if (!wellFormed.ok) return;
  const refspec = `+refs/heads/${base}:refs/remotes/${remote}/${base}`;
  // GIT_TERMINAL_PROMPT only silences git's own (HTTPS) prompts; an SSH remote
  // can still ask on the controlling TTY — the timeout is what bounds that.
  await git(repoRoot, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote, refspec], {
    timeout: FETCH_TIMEOUT_MS,
    env: { GIT_TERMINAL_PROMPT: '0' },
  });
}

/** A scratch index path in its own private directory: a predictable name in the shared temp dir
 *  let a sandboxed phase plant a symlink there for the seeding copy to write through.
 *  Dispose with `disposeScratchIndexPath`. */
export async function scratchIndexPath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'cez-scratch-')), 'index');
}

export async function disposeScratchIndexPath(path: string): Promise<void> {
  await rm(dirname(path), { recursive: true, force: true }).catch(() => {});
}

/**
 * Seed a scratch index at `target` from a COPY of `dir`'s real index. The copy keeps the stat
 * cache, so a diff need not re-hash every tracked file the way a `read-tree HEAD` seed made it
 * (~14 ms became ~730 ms per call on a 2.5k-file repo, at every turn end and
 * Changes read). `read-tree HEAD` remains the fallback when there is no index to copy.
 */
export async function seedScratchIndex(dir: string, target: string): Promise<boolean> {
  // The seed creates `target`, never writes over one: a copy and git's own index lock both follow
  // a link already at that path.
  if (await lstat(target).then(() => true, () => false)) return false;
  const where = await git(dir, ['rev-parse', '--git-path', 'index']);
  if (where.ok && where.stdout.trim()) {
    const source = resolve(dir, where.stdout.trim());
    try {
      const { atime, mtime } = await stat(source);
      await copyFile(source, target, constants.COPYFILE_EXCL);
      // Racy-git judges entries against the index file's own mtime; keep the real one.
      await utimes(target, atime, mtime);
      return true;
    } catch {
      // No index yet (a fresh repo): seed from HEAD below, unless the copy lost a race for `target`.
      if (await lstat(target).then(() => true, () => false)) return false;
    }
  }
  const seeded = await git(dir, ['read-tree', 'HEAD'], { env: { ...process.env, GIT_INDEX_FILE: target } });
  return seeded.ok;
}

/**
 * A throwaway index seeded from the real one with every untracked file intent-to-added,
 * so diffs show the whole worktree WITHOUT touching the real index.
 *
 * The bare `git add -N .` these helpers used to run is a WRITE, and it raced
 * everything that asserts worktree integrity: the harness subject hashes used
 * to flip the moment a cockpit poll promoted a fresh untracked file (run
 * 5f6fe8ae — a spec council rejected all three reviewers over it), and the
 * stage residual check reads `git status` from the same index these helpers
 * were mutating. Read paths must not write. Same technique as
 * `collectChanges({intentToAdd: false})` in server/git-changes.ts.
 *
 * Returns a disposable handle whose file must survive through the caller's
 * final git command, or null when seeding failed (callers then diff without
 * untracked visibility rather than failing the read).
 */
interface ScratchIndex {
  env: NodeJS.ProcessEnv;
  path: string;
}

async function scratchIndex(worktreePath: string): Promise<ScratchIndex | null> {
  const path = await scratchIndexPath().catch(() => null);
  if (!path) return null;
  const env = { ...process.env, GIT_INDEX_FILE: path };
  let ready = false;
  try {
    if (!(await seedScratchIndex(worktreePath, path))) return null;
    const ita = await git(worktreePath, ['add', '-N', '.'], { env });
    if (!ita.ok) return null;
    ready = true;
    return { env, path };
  } finally {
    // Seeding can create the file before failing. A failed setup has no
    // caller-owned handle, so dispose it here; successful handles are removed
    // after the last diff that uses them.
    if (!ready) await disposeScratchIndexPath(path);
  }
}

/** The index a diff read uses. A harness worktree's index is part of its review subject, so it
 *  is read through a private copy; any other worktree keeps main's intent-to-add on its own index. */
async function readIndex(worktreePath: string): Promise<ScratchIndex | null> {
  if (pinnedGitEnv(worktreePath)) return scratchIndex(worktreePath);
  await git(worktreePath, ['add', '-N', '.']); // intent-to-add: untracked files show up
  return null;
}

async function disposeScratchIndex(scratch: ScratchIndex | null): Promise<void> {
  if (scratch) await disposeScratchIndexPath(scratch.path);
}

export function branchFor(runId: string): string {
  return `cez/${runId.slice(0, 8)}`;
}

/** A remote's default branch, as its `<remote>/HEAD` symref names it. */
export interface RemoteDefault {
  remote: string;
  branch: string;
}

/** The branch the PR-target remote's HEAD points at (`upstream/HEAD` → `main`), or null when
 *  there is no remote or no symref. The remote comes from `resolveTaskRemotes`, never a
 *  hard-coded `origin`. Used only for the stale-base warning — resolution
 *  still honors the configured base. */
export async function remoteDefaultBranch(repoRoot: string): Promise<RemoteDefault | null> {
  const { base } = await taskRemotes(repoRoot);
  if (!base) return null;
  const head = await git(repoRoot, ['symbolic-ref', '--quiet', `refs/remotes/${base}/HEAD`]);
  if (!head.ok) return null;
  const prefix = `refs/remotes/${base}/`;
  const ref = head.stdout.trim();
  return ref.startsWith(prefix) && ref.length > prefix.length
    ? { remote: base, branch: ref.slice(prefix.length) }
    : null;
}

/**
 * The warning a run emits when its configured base branch is not the remote
 * default, or null when there is nothing to warn about. A base pinned to a
 * long-dead branch silently forks worktrees from old history — run 9788d87f
 * checked out a base from 11 days earlier and "lost" tracked files that were
 * simply newer than the branch. Pure so the wording stays pinned by tests.
 */
export function staleBaseNote(configured: string, remoteDefault: RemoteDefault | null): string | null {
  if (!remoteDefault) return null;
  const { remote, branch } = remoteDefault;
  if (configured === branch || configured === `${remote}/${branch}`) return null;
  return `configured base branch "${configured}" is not the remote default "${branch}" — a stale base silently hides newer files from the run (config: .ai/cezar/config.json)`;
}

/**
 * A generated branch name (spec 2026-10-11-branch-naming-instructions) that no local or
 * `origin/` branch already holds or blocks as a path prefix, so the fork can never attach to
 * someone else's branch: the name as given, else `<name>-<id8>`. A name git refuses, or an option-like one, answers
 * null and the caller keeps `cez/<id8>`. Never throws.
 */
export async function uniqueBranchName(
  repoRoot: string,
  wanted: string,
  runId: string,
): Promise<string | null> {
  if (!isSafeGitRef(wanted)) return null;
  const wellFormed = await git(repoRoot, ['check-ref-format', '--branch', wanted]);
  if (!wellFormed.ok) return null;
  const exists = async (name: string): Promise<boolean> => {
    const local = await git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]);
    if (local.ok) return true;
    const remote = await git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`]);
    return remote.ok;
  };
  // Git refs are paths: `feature` blocks `feature/x` and `feature/x/y` blocks `feature/x`.
  const taken = async (name: string): Promise<boolean> => {
    if (await exists(name)) return true;
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (await exists(parts.slice(0, i).join('/'))) return true;
    }
    const nested = await git(repoRoot, [
      'for-each-ref', '--count=1', '--format=%(refname)', `refs/heads/${name}/`, `refs/remotes/origin/${name}/`,
    ]);
    return nested.ok && nested.stdout.trim() !== '';
  };
  if (!(await taken(wanted))) return wanted;
  const suffixed = `${wanted}-${runId.slice(0, 8)}`;
  return (await taken(suffixed)) ? null : suffixed;
}

/**
 * Resolve the configured base branch to something `git worktree add` can
 * fork from: the local branch, its remote-tracking ref, or null — the caller
 * falls back to the current branch with a note. Never throws.
 *
 * "The remote" is the base (PR-target) remote, `taskRemotes` (#1383).
 *
 * When BOTH the local branch and `<remote>/<base>` exist, prefer whichever is up
 * to date. A stale LOCAL base (behind the remote, because nothing fetched it into
 * this worktree's repo) is the classic inflated-diff trap: the merge-base every
 * diff is measured from collapses onto the stale tip, so all of the history
 * merged upstream since then counts as the task's own changes — the phantom
 * 142k-line diff. `<remote>/<base>` is the source of truth for a review base, so
 * only keep the local ref when it is equal to or ahead of it (unpushed base
 * commits); otherwise use the remote. `<remote>/<base>` is fetched first (best
 * effort) so "up to date" means the remote as it is now, not at the last fetch.
 *
 * This answers the question once, when the worktree is forked. The local ref
 * goes stale AFTERWARDS too — agents fetch, they never pull — so every diff
 * re-applies the same rule at read time through `freshestBaseRef`
 * (`git-diff-base.ts`). Keep the two in agreement.
 *
 * `keepDiverged` is for the user's OWN checked-out branch (the zero-config
 * fork point): there a local branch that diverged from the remote — rebased or
 * amended but not yet force-pushed — is the user's work, not staleness, so
 * the remote wins only when local is strictly behind it (fast-forwardable). A
 * deliberate `reset --hard HEAD~N` that is not force-pushed yet also reads as
 * "behind" — git cannot tell it from staleness — so such a task forks with the
 * dropped commits back in; push the reset first. An own branch the remote has
 * never tracked is local-only work, so it skips the fetch round trip. A repo
 * with no remote at all resolves to the local branch or null.
 */
export async function resolveBaseRef(
  repoRoot: string,
  base: string,
  opts: { keepDiverged?: boolean; remotes?: TaskRemotes } = {},
): Promise<string | null> {
  if (!isSafeGitRef(base)) return null;
  const verify = (ref: string) =>
    git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then((r) => r.ok);
  const { base: baseRemote } = opts.remotes ?? (await taskRemotes(repoRoot));
  if (!baseRemote) return (await verify(base)) ? base : null;
  const remoteRef = `${baseRemote}/${base}`;
  if (!opts.keepDiverged || (await verify(remoteRef))) await fetchBase(repoRoot, baseRemote, base);
  const [hasLocal, hasRemote] = await Promise.all([verify(base), verify(remoteRef)]);
  if (hasLocal && hasRemote) {
    // `--is-ancestor <remote>/<base> <base>` succeeds iff local is equal-or-ahead.
    const localCurrent = await git(repoRoot, ['merge-base', '--is-ancestor', remoteRef, base]);
    if (localCurrent.ok) return base;
    if (!opts.keepDiverged) return remoteRef;
    // `--is-ancestor <base> <remote>/<base>` succeeds iff local is strictly behind here.
    const localBehind = await git(repoRoot, ['merge-base', '--is-ancestor', base, remoteRef]);
    return localBehind.ok ? remoteRef : base;
  }
  if (hasLocal) return base;
  if (hasRemote) return remoteRef;
  return null;
}

/** `<base remote>/HEAD` names `branch`; `main`/`master` when the remote recorded no HEAD. */
async function isDefaultBranch(repoRoot: string, branch: string, baseRemote: string | null): Promise<boolean> {
  if (baseRemote) {
    const head = await git(repoRoot, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${baseRemote}/HEAD`]);
    const name = head.ok ? head.stdout.trim() : '';
    if (name.startsWith(`${baseRemote}/`)) return name.slice(baseRemote.length + 1) === branch;
  }
  return branch === 'main' || branch === 'master';
}

/**
 * The ref a NEW task forks from: the configured base branch when it resolves,
 * else the checked-out branch — itself refreshed against the base remote, but
 * keeping local work that diverged from it (`keepDiverged`) — except on the
 * default branch, where local-only commits are strays, not a base (#1383). A
 * detached HEAD stays `HEAD`; `createWorktree` pins it to the commit. Never throws.
 */
export async function chooseForkBase(
  repoRoot: string,
  currentBranch: string,
  configured: string | undefined,
  note: (message: string) => void,
): Promise<string> {
  const remotes = await taskRemotes(repoRoot);
  if (configured) {
    const resolved = await resolveBaseRef(repoRoot, configured, { remotes });
    if (resolved) return resolved;
    note(`configured base branch "${configured}" not found (locally or on the base remote) — using "${currentBranch}"`);
  }
  if (currentBranch === 'HEAD') return currentBranch;
  const keepDiverged = !(await isDefaultBranch(repoRoot, currentBranch, remotes.base));
  const resolved = (await resolveBaseRef(repoRoot, currentBranch, { keepDiverged, remotes })) ?? currentBranch;
  // Say so when a diverged default branch's local-only commits are left out of the task.
  if (!keepDiverged && resolved !== currentBranch) {
    const contained = await git(repoRoot, ['merge-base', '--is-ancestor', currentBranch, resolved]);
    if (!contained.ok) note(`local "${currentBranch}" diverged from "${resolved}" — forking from "${resolved}"; local-only commits are not in this task`);
  }
  return resolved;
}

/** Does the local branch exist? False on any git failure (never throws). */
export async function localBranchExists(repoRoot: string, branch: string): Promise<boolean> {
  if (!isSafeGitRef(branch)) return false;
  return (await git(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).ok;
}

export function worktreePathFor(repoRoot: string, runId: string): string {
  return join(repoRoot, WORKTREES_DIR, runId);
}

export interface WorktreeInfo {
  path: string;
  branch: string;
  /** Branch name the worktree was forked from (commit sha when HEAD was detached). */
  baseBranch: string;
  /** Present only when a fresh checkout got `node_modules` cloned in (worktree-deps.ts). */
  deps?: Extract<DepsCloneOutcome, { status: 'cloned' }>;
}

/** Parse `git worktree list --porcelain` without assuming paths contain no spaces. */
async function registeredWorktrees(repoRoot: string): Promise<RegisteredWorktree[]> {
  const res = await git(repoRoot, ['worktree', 'list', '--porcelain', '-z'], { timeout: 5_000 });
  if (!res.ok) return [];
  const worktrees: RegisteredWorktree[] = [];
  let current: RegisteredWorktree | undefined;
  for (const line of res.stdout.split('\0')) {
    if (line.startsWith('worktree ')) {
      if (current) worktrees.push(current);
      current = { path: line.slice('worktree '.length) };
    } else if (current && line.startsWith('branch ')) {
      current.branch = line.slice('branch '.length);
    } else if (current && (line === 'prunable' || line.startsWith('prunable '))) {
      current.prunable = true;
    } else if (!line && current) {
      worktrees.push(current);
      current = undefined;
    }
  }
  if (current) worktrees.push(current);
  return worktrees;
}

/** Branches as checked out now, including when a task switched away from its original branch. */
export async function checkedOutWorktreeBranches(repoRoot: string, paths: Iterable<string>): Promise<Map<string, string>> {
  const branches = new Map<string, string>();
  for (const wt of await registeredWorktrees(repoRoot)) {
    if (!wt.prunable && wt.branch?.startsWith('refs/heads/')) {
      branches.set(canonicalPath(wt.path), wt.branch.slice('refs/heads/'.length));
    }
  }
  const found = new Map<string, string>();
  for (const path of paths) {
    const branch = branches.get(canonicalPath(path));
    if (branch) found.set(path, branch);
  }
  return found;
}

/**
 * Local branches checked out in a worktree OTHER than the one at `dir`, mapped to that
 * worktree's path. git refuses to check such a branch out a second time (telemetry da5ca728).
 * A worktree whose directory is gone does not count — `git worktree prune` releases its branch.
 */
export async function branchesCheckedOutElsewhere(dir: string): Promise<Map<string, string>> {
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  const self = top.ok ? canonicalPath(top.stdout.trim()) : canonicalPath(dir);
  const held = new Map<string, string>();
  for (const wt of await registeredWorktrees(dir)) {
    if (wt.prunable || !wt.branch?.startsWith('refs/heads/') || canonicalPath(wt.path) === self) continue;
    held.set(wt.branch.slice('refs/heads/'.length), wt.path);
  }
  return held;
}

function worktreeInfo(path: string, branch: string, baseBranch: string): WorktreeInfo {
  return { path, branch, baseBranch };
}

/** Git canonicalizes symlinked path prefixes (macOS `/var` → `/private/var`). */
function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** A checkout (and its lifecycle install) on a near-full disk dies half-written with ENOSPC —
 *  refuse up front with the same reclaim hint the agent spawn guard gives (9cdcedc3). */
async function refuseBelowDiskFloor(worktreePath: string): Promise<void> {
  // Reclaim finished trees first (disk-space.ts `ensureDiskRoom`); refuse only if still short.
  await ensureDiskRoom(worktreePath);
  const refusal = diskFloorRefusal('worktree', worktreePath);
  if (refusal) throw new Error(refusal);
}

/**
 * Establish the task worktree idempotently. Besides the fresh
 * `git worktree add -b` path, recover the two normal restart/deletion cases:
 * reuse an already-registered task worktree, or reattach a surviving task
 * branch after its directory/registration was removed. Existing non-empty
 * unregistered paths are never deleted because they may hold recoverable
 * uncommitted work.
 *
 * `opts.branch` is the run's recorded (or freshly generated) branch; without it the name is
 * `cez/<id8>`. Recovery callers MUST pass the record's branch — a named branch cannot be
 * recomputed from the run id. Precondition for a FRESH run: the name must already be unique
 * (`uniqueBranchName`), because an existing branch of that name is treated as this run's own
 * surviving branch and reattached — that is what rematerializing a reclaimed worktree needs.
 */
export async function createWorktree(
  repoRoot: string,
  runId: string,
  baseBranch: string,
  opts: { branch?: string; depsInstall?: boolean } = {},
): Promise<WorktreeInfo> {
  const {materialized: _materialized, ...info} = await createWorktreeWithOutcome(repoRoot, runId, baseBranch, opts);
  return info;
}

/** Internal generation boundary; the public helper retains its original response shape. */
export async function createWorktreeWithOutcome(
  repoRoot: string,
  runId: string,
  baseBranch: string,
  opts: { branch?: string; depsInstall?: boolean } = {},
): Promise<WorktreeInfo & { materialized: boolean }> {
  const result = await materializeWorktree(repoRoot, runId, baseBranch, opts);
  await excludeWorktreeFromSpotlight(result.path, join(canonicalPath(repoRoot), WORKTREES_DIR));
  const deps = result.materialized ? await cloneWorktreeDeps(result.path, opts.depsInstall === false ? { allowInstall: false } : {}) : undefined;
  if (deps?.status === 'cloned') result.deps = deps;
  return result;
}

async function materializeWorktree(
  repoRoot: string,
  runId: string,
  baseBranch: string,
  opts: { branch?: string },
): Promise<WorktreeInfo & { materialized: boolean }> {
  let base = baseBranch;
  if (!base || base === 'HEAD') {
    // Detached HEAD — pin the base to the current commit so the record and
    // later diffs stay meaningful.
    const head = await git(repoRoot, ['rev-parse', 'HEAD']);
    if (!head.ok) throw new Error(`git rev-parse HEAD failed: ${head.stderr.trim()}`);
    base = head.stdout.trim();
  }
  // Dash-guard (#431): `base` is spliced in as a positional git operand; an
  // option-like value would be argument injection.
  if (!isSafeGitRef(base)) throw new Error(`refusing option-like base ref: ${base}`);
  const branch = opts.branch ?? branchFor(runId);
  if (!isSafeGitRef(branch)) throw new Error(`refusing option-like branch name: ${branch}`);
  const absolutePath = join(canonicalPath(repoRoot), WORKTREES_DIR, runId);
  const branchRef = `refs/heads/${branch}`;

  // A missing directory can leave stale administrative metadata behind.
  // Prune first so the checks below describe the filesystem as it exists now.
  await git(repoRoot, ['worktree', 'prune']);
  const canonicalTarget = canonicalPath(absolutePath);
  let registered = await registeredWorktrees(repoRoot);
  let atPath = registered.find((item) => canonicalPath(item.path) === canonicalTarget);
  // The path is named after this run, so whatever is checked out there is this run's own work —
  // typically its agent ran `gh pr checkout` and the task is now resuming. Reuse it untouched
  // (never switch back: that would strand or clobber the agent's work); the run keeps its recorded
  // branch and `checkedOutWorktreeBranches` reports the live checkout.
  if (atPath) return {...worktreeInfo(atPath.path, branch, base), materialized: false};

  // If the directory survived but its administrative entry did not, let Git
  // repair it. This is non-destructive; an unrepairable non-empty directory is
  // preserved and reported instead of being recursively removed.
  if (existsSync(absolutePath)) {
    await git(repoRoot, ['worktree', 'repair', absolutePath]);
    registered = await registeredWorktrees(repoRoot);
    atPath = registered.find((item) => canonicalPath(item.path) === canonicalTarget);
    if (atPath) return {...worktreeInfo(atPath.path, branch, base), materialized: false};
    const entries = await readdir(absolutePath).catch(() => ['unreadable']);
    if (entries.length > 0) {
      throw new Error(`managed worktree path already exists and could not be repaired: ${absolutePath}`);
    }
  }

  const branchExists = await git(repoRoot, ['show-ref', '--verify', '--quiet', branchRef]);
  if (branchExists.ok) {
    // The task branch may still be checked out after its directory was moved.
    // Reuse only a path whose basename is the full run id; a same-prefix UUID
    // collision must fail rather than point two tasks at one worktree.
    const byBranch = registered.find((item) => item.branch === branchRef);
    if (byBranch) {
      if (basename(byBranch.path) !== runId) {
        throw new Error(`task branch ${branch} is already checked out at ${byBranch.path}`);
      }
      return {...worktreeInfo(byBranch.path, branch, base), materialized: false};
    }
    await refuseBelowDiskFloor(absolutePath);
    const attach = await git(repoRoot, ['worktree', 'add', absolutePath, branch]);
    if (!attach.ok) {
      throw new Error(`git worktree reattach failed: ${attach.stderr.trim() || attach.stdout.trim()}`);
    }
    return {...worktreeInfo(absolutePath, branch, base), materialized: true};
  }

  // Task branches do not need upstream metadata: every diff/base decision passes
  // the resolved ref explicitly. `git worktree add` otherwise writes branch.*
  // tracking keys to the repository-wide config when `base` is origin/<name>,
  // making concurrent task launches contend on the shared config.lock.
  await refuseBelowDiskFloor(absolutePath);
  const create = await git(repoRoot, ['worktree', 'add', '--no-track', '-b', branch, absolutePath, base]);
  if (!create.ok) {
    throw new Error(`git worktree add failed: ${create.stderr.trim() || create.stdout.trim()}`);
  }
  return {...worktreeInfo(absolutePath, branch, base), materialized: true};
}

export const DU_TIMEOUT_MS = 15 * 60_000;
const liveDu = new Set<ChildProcess>();
let duExitHook = false;

/** A server that exits (restart, update) takes its running `du`s with it instead of orphaning them. */
function trackDu(child: ChildProcess | undefined): void {
  if (!child) return;
  liveDu.add(child);
  child.once('exit', () => liveDu.delete(child));
  if (duExitHook) return;
  duExitHook = true;
  process.once('exit', killLiveDu);
}

/** Kill every `du` this process still runs (the exit hook; exported for its test). */
export function killLiveDu(): number {
  const killed = liveDu.size;
  for (const du of liveDu) du.kill('SIGKILL');
  liveDu.clear();
  return killed;
}

const partialDuWarned = new Map<string, string>();

/** A partial `du` undercounts: say why once per folder and reason, not on every 10-minute scan. */
function warnPartialDu(root: string, stderr: string): void {
  const reason = stderr.split('\n').find((line) => line.trim())?.trim() ?? 'du exited non-zero';
  if (partialDuWarned.get(root) === reason) return;
  partialDuWarned.set(root, reason);
  console.warn(`[cezar] worktree sizes under ${root} are undercounts: ${reason}`);
}

/**
 * Size of `path` in bytes via `du -k -d 1` — ONE scan that also reports each direct child
 * through `onChild`, so the worktrees folder's single `du` sizes every worktree in it (the panel
 * once ran one `du` per worktree, and the guard a second full scan). `null` when `du` is missing
 * (all of Windows), is killed or exceeds `DU_TIMEOUT_MS`. Never throws.
 */
export function folderSizeBytes(path: string, onChild?: (child: string, bytes: number) => void): Promise<number | null> {
  return new Promise((resolve) => {
    const root = path.replace(/\/+$/, '');
    const child = execFile('du', ['-k', '-d', '1', root], { encoding: 'utf8', env: stripInheritedEndpointEnv(), timeout: DU_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      // `du` exits 1 when one entry is unreadable or vanishes mid-scan, yet prints every other size:
      // keep those. Only a missing `du` (ENOENT), a timeout/kill or a buffer overflow is unknown.
      const failed = err && (typeof err.code !== 'number' || err.killed || err.signal);
      if (failed) {
        resolve(null);
        return;
      }
      if (err) warnPartialDu(root, String(stderr));
      let total: number | null = null;
      for (const line of stdout.split('\n')) {
        const match = /^(\d+)\s+(.+)$/.exec(line);
        if (!match) continue;
        const bytes = Number(match[1]) * 1024;
        const entry = match[2]!.replace(/\/+$/, '');
        if (entry === root) total = bytes;
        else onChild?.(entry, bytes);
      }
      resolve(total);
    });
    trackDu(child);
  });
}

/** Unlink a junction without visiting its target. Report whether this path is an ordinary directory. */
async function detachDirectoryLink(path: string): Promise<boolean> {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (entry?.isSymbolicLink()) {
    await unlink(path);
    return false;
  }
  return entry?.isDirectory() ?? false;
}

export async function detachWindowsSkillLinks(worktreePath: string): Promise<void> {
  if (!await detachDirectoryLink(worktreePath)) return;
  for (const skillDir of PROVISION_SKILL_DIRS) {
    let current = worktreePath;
    let ordinary = true;
    for (const segment of skillDir.split('/')) {
      current = join(current, segment);
      if (!await detachDirectoryLink(current)) {
        ordinary = false;
        break;
      }
    }
    if (!ordinary) continue;
    for (const name of await readdir(current)) await detachDirectoryLink(join(current, name));
  }
}

/** Remove a task worktree and its branch. Best effort — never throws. A worktree a running cezar
 *  or node process uses is left alone (`worktree-in-use.ts`); callers already check the dir is gone. */
export async function removeWorktree(
  repoRoot: string,
  worktreePath: string,
  branch?: string,
): Promise<void> {
  if (existsSync(worktreePath) && await worktreeInUse(worktreePath).catch(() => null)) return;
  if (process.platform === 'win32') {
    // Git for Windows can recurse into provisioned skill junctions (#2476).
    // If a link cannot be detached, leave the worktree registered for retry.
    const detached = await detachWindowsSkillLinks(worktreePath).then(() => true, () => false);
    if (!detached) return;
  }
  await git(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
  await rm(worktreePath, { recursive: true, force: true }).catch(() => undefined);
  await git(repoRoot, ['worktree', 'prune']);
  if (branch) await git(repoRoot, ['branch', '-D', branch]);
}

/**
 * Why an autosave commit happened. Only `periodic` is gated (behind
 * `CEZ_AUTOSAVE=1`, #471) — the three flushes always run so the branch ends
 * holding the finished state. Before this was recorded, all four wrote the bare
 * message `cezar autosave`, so a user who had opted out of the periodic timer
 * still saw `cezar autosave` in `git log` and reasonably concluded the opt-out
 * was broken. Only commit *spacing* (~90 s ⇒ timer) told them apart.
 */
export type AutosaveReason = 'periodic' | 'turn end' | 'run finalize' | 'pre-PR' | 'pre-dispatch';

/**
 * What an autosave attempt did. `refused` and `failed` are distinct from
 * `nothing-to-do` because one call site must act on them: the pre-PR flush is
 * the *last* one, so anything other than `committed`/`nothing-to-do` there
 * means the branch leaves the box without the run's final state and the user
 * has to be told (see createDraftPr). A bare boolean could not carry that.
 */
export type AutosaveResult = 'committed' | 'nothing-to-do' | 'refused' | 'failed';

/**
 * Leftover merge-conflict markers, anchored at line start as git writes them.
 * All three must appear *in order*: a bare `=======` line is ordinary Markdown
 * (a setext heading underline), and any of the three alone — or the pair
 * `<<<<<<<`/`>>>>>>>` in either order — occurs legitimately in checked-in
 * patch fixtures and in docs that demonstrate conflict markers. Requiring the
 * full ordered triple is what separates a real conflict from a file that
 * merely talks about one.
 */
const CONFLICT_START = /^<{7}(?:\s|$)/;
const CONFLICT_MID = /^={7}(?:\s|$)/;
const CONFLICT_END = /^>{7}(?:\s|$)/;

/**
 * Largest file the marker scan will read. Autosave runs as often as every 90 s,
 * and decoding a large tracked file into a JS string each time is a real memory
 * cost for a check that only ever looks at a few marker lines. Oversized files
 * are skipped, which fails *open* — consistent with the rest of this guard,
 * where a false negative costs noise and a false positive costs the recovery
 * point.
 */
const MARKER_SCAN_MAX_BYTES = 2_000_000;

/** Does this file carry a complete, ordered conflict hunk? */
function hasConflictMarkers(text: string): boolean {
  let want: 0 | 1 | 2 = 0; // 0: `<<<<<<<`, 1: `=======`, 2: `>>>>>>>`
  for (const line of text.split('\n')) {
    if (want === 0) {
      if (CONFLICT_START.test(line)) want = 1;
    } else if (want === 1) {
      if (CONFLICT_MID.test(line)) want = 2;
    } else if (CONFLICT_END.test(line)) {
      return true;
    }
  }
  return false;
}

/**
 * Stage and commit everything in the worktree as a "cezar autosave" commit
 * (janitor pattern) — the agent's progress is always recoverable from the
 * `cez/<id8>` branch history. Quietly a no-op when nothing changed.
 *
 * The message carries `reason` so the opt-in periodic timer and the always-on
 * flushes are distinguishable in `git log`; the `cezar autosave` prefix is kept
 * so existing log greps still match.
 *
 * Refuses to commit a worktree that is mid-merge or still carries conflict
 * markers: the incident behind #471 was an autosave capturing a half-resolved
 * merge, and a blind `git add -A` would do it again.
 */
export async function autosaveCommit(
  dir: string,
  reason: AutosaveReason,
  excludedPaths: readonly string[] = [],
): Promise<AutosaveResult> {
  const status = await git(dir, ['status', '--porcelain']);
  if (!status.ok || !status.stdout.trim()) return 'nothing-to-do';
  const unresolved = await unresolvedConflicts(dir, status.stdout);
  if (unresolved) {
    // Losing one recovery point beats poisoning the branch with a commit that
    // does not build. For the periodic and turn-end flushes the next one picks
    // the work up once the merge resolves; the pre-PR flush has no next one,
    // which is why callers get `refused` rather than a bare `false`.
    console.warn(`[cezar] skipping ${reason} autosave in ${dir}: ${unresolved}`);
    return 'refused';
  }
  await git(dir, ['add', '-A']);
  // Command/check steps may leave useful artifacts in the worktree. Keep those
  // paths dirty for inspection, while allowing the agent's checkpoint to be
  // committed alongside them. The paths are passed as argv entries, never
  // interpolated into a shell command.
  let exclusionResetFailed = false;
  for (const path of excludedPaths) {
    const reset = await git(dir, ['reset', '--quiet', '--', path]);
    if (!reset.ok) exclusionResetFailed = true;
  }
  if (exclusionResetFailed) {
    // A failed path reset means we cannot prove which staged files belong to
    // the command. Clear the index without touching the worktree, then defer
    // the checkpoint rather than committing an unsafe mix of changes.
    await git(dir, ['reset', '--quiet']);
    return 'failed';
  }
  const staged = await git(dir, ['diff', '--cached', '--quiet']);
  if (staged.ok) return 'nothing-to-do';
  // Commit as the CURRENT git user, so the branch's commits (and any PR opened from it) are
  // attributed to the real author and pass CLA / attribution checks. The old hardcoded
  // `cezar <cezar@local>` identity made every autosave look like a non-GitHub user. Fall back to
  // that identity ONLY when the machine has no git identity configured — otherwise `git commit`
  // would fail and the autosave (the run's recovery point) would be lost.
  const identityArgs = (await gitHasIdentity(dir))
    ? []
    : ['-c', 'user.name=cezar', '-c', 'user.email=cezar@local'];
  const commit = await git(dir, [
    ...identityArgs,
    'commit',
    '--no-verify',
    '-m',
    `cezar autosave (${reason})`,
  ]);
  return commit.ok ? 'committed' : 'failed';
}

/** Does the worktree hold content no commit has? Unreadable state counts as yes: automatic
 *  retention must never discard on uncertainty (#2215). A directory that is gone holds nothing. */
export async function worktreeHasUnpreservedWork(dir: string): Promise<boolean> {
  if (!existsSync(dir)) return false;
  const status = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
  return !status.ok || status.stdout.trim().length > 0;
}

/** Return paths currently changed in the worktree, including untracked files. */
export async function worktreeChangedPaths(dir: string): Promise<string[]> {
  const status = await git(dir, ['status', '--porcelain=v1', '--untracked-files=all', '-z']);
  if (!status.ok) return [];
  const records = status.stdout.split('\0').filter(Boolean);
  const paths: string[] = [];
  for (let i = 0; i < records.length; i++) {
    const entry = records[i] as string;
    paths.push(entry.slice(3));
    // Porcelain -z emits the destination and source paths of renames/copies as
    // adjacent NUL records; the second record has no XY prefix.
    if (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C') {
      const source = records[++i];
      if (source) paths.push(source);
    }
  }
  return paths.filter(Boolean);
}

/**
 * Stage and commit everything with the author's own message — the graph `git.commit` node
 * (spec 2026-09-30-workflow-node-editor). Same guards and identity rule as `autosaveCommit`:
 * refuses a mid-merge tree, commits as the current git user. Never throws.
 */
export async function commitAll(
  dir: string,
  message: string,
  excludedPaths: readonly string[] = [],
): Promise<{ result: 'committed'; sha: string } | { result: 'nothing' } | { result: 'failed'; error: string }> {
  const status = await git(dir, ['status', '--porcelain']);
  if (!status.ok) return { result: 'failed', error: 'git status failed' };
  if (!status.stdout.trim()) return { result: 'nothing' };
  const unresolved = await unresolvedConflicts(dir, status.stdout);
  if (unresolved) return { result: 'failed', error: `refusing to commit: ${unresolved}` };
  await git(dir, ['add', '-A']);
  let exclusionResetFailed = false;
  for (const path of excludedPaths) {
    const reset = await git(dir, ['reset', '--quiet', '--', path]);
    if (!reset.ok) exclusionResetFailed = true;
  }
  if (exclusionResetFailed) {
    await git(dir, ['reset', '--quiet']);
    return { result: 'failed', error: 'unable to preserve excluded check paths' };
  }
  const staged = await git(dir, ['diff', '--cached', '--quiet']);
  if (staged.ok) return { result: 'nothing' };
  const identityArgs = (await gitHasIdentity(dir)) ? [] : ['-c', 'user.name=cezar', '-c', 'user.email=cezar@local'];
  const commit = await git(dir, [...identityArgs, 'commit', '--no-verify', '-m', message]);
  if (!commit.ok) return { result: 'failed', error: (commit.stderr || commit.stdout).trim().split('\n')[0] || 'git commit failed' };
  const sha = await git(dir, ['rev-parse', 'HEAD']);
  if (!sha.ok || !sha.stdout.trim()) return { result: 'failed', error: 'commit succeeded but rev-parse HEAD failed' };
  return { result: 'committed', sha: sha.stdout.trim() };
}

/**
 * Is the worktree mid-merge or still carrying conflict markers? Returns a
 * human-readable reason, or `null` when it is safe to autosave.
 *
 * Two independent checks, because they catch different failures: porcelain `U`
 * codes catch an *unresolved* merge, while the marker scan catches the worse
 * case — someone ran `git add` on a file they had not finished resolving, which
 * clears the `U` code but leaves `<<<<<<<` in the text.
 */
export async function unresolvedConflicts(dir: string, porcelain: string): Promise<string | null> {
  const entries = porcelain.split('\n').filter(Boolean);
  const unmerged = entries.filter((line) => {
    const xy = line.slice(0, 2);
    // Unmerged per `git status` docs: any side U, plus the AA / DD collisions.
    return xy.includes('U') || xy === 'AA' || xy === 'DD';
  });
  const firstUnmerged = unmerged[0];
  if (firstUnmerged) {
    return `${unmerged.length} unmerged path(s), e.g. ${firstUnmerged.slice(3)}`;
  }
  // Deleted paths have no content to scan. Untracked (`??`) ones are skipped
  // even though `git add -A` will commit them: a conflict always lands in a
  // tracked file, whereas an untracked fixture or doc that legitimately
  // contains marker-shaped lines would otherwise wedge every autosave. False
  // negatives here cost noise; false positives would cost the recovery point.
  const candidates = entries
    .filter((line) => !line.startsWith('D ') && !line.startsWith(' D') && !line.startsWith('??'))
    .map((line) => {
      // A rename reads `old -> new`; the new path is what gets committed.
      const raw = line.slice(3).trim();
      const path = raw.includes(' -> ') ? (raw.split(' -> ')[1] ?? raw) : raw;
      return unquotePath(path);
    });
  for (const path of candidates) {
    // Read the working tree, not the index: this runs before `git add -A`, so
    // the on-disk copy is what would be committed. Binary files decode to
    // mojibake rather than throwing, but cannot match the anchored marker
    // pattern; unreadable paths (races, symlinks) are skipped, not fatal.
    let text: string;
    try {
      // One handle for the size check and the read, so the file checked is the file read.
      const handle = await open(join(dir, path), 'r');
      try {
        if ((await handle.stat()).size > MARKER_SCAN_MAX_BYTES) continue;
        text = await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }
    if (hasConflictMarkers(text)) {
      return `leftover conflict markers in ${path}`;
    }
  }
  return null;
}

/**
 * Undo `git status --porcelain` path quoting. Git quotes a path containing a
 * space or a non-ASCII byte, escaping the latter as octal — `café.txt` reads
 * back as `"caf\303\251.txt"`. Stripping the quotes alone leaves those escapes
 * literal, so the file would not open and a real conflict in it would go
 * unnoticed. Decoding the octal bytes as UTF-8 restores the actual name.
 */
function unquotePath(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const inner = path.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] !== '\\') {
      bytes.push(...Buffer.from(inner[i] as string, 'utf8'));
      continue;
    }
    const next = inner[i + 1] as string | undefined;
    if (next === undefined) break;
    const octal = inner.slice(i + 1, i + 4);
    if (/^[0-7]{3}$/.test(octal)) {
      bytes.push(parseInt(octal, 8));
      i += 3;
      continue;
    }
    // C-style single-character escapes git also emits.
    const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92 };
    const escaped = simple[next];
    if (escaped === undefined) bytes.push(...Buffer.from(next, 'utf8'));
    else bytes.push(escaped);
    i += 1;
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Does this repo/worktree resolve a git author identity (name + email)? Ambient config wins so
 *  autosave commits carry the user's own identity — see autosaveCommit. */
export async function gitHasIdentity(dir: string): Promise<boolean> {
  const [name, email] = await Promise.all([
    git(dir, ['config', 'user.name']),
    git(dir, ['config', 'user.email']),
  ]);
  return name.ok && name.stdout.trim() !== '' && email.ok && email.stdout.trim() !== '';
}

/**
 * "What did this task change": diff of the worktree (committed + uncommitted
 * + untracked, via a scratch-index intent-to-add) against the merge-base with its base branch —
 * so the diff stays *this task's* changes even after the base moves on.
 *
 * Deliberately does NOT take the repointed-HEAD guard that `collectChanges`
 * (#591) and `worktreeShortstat` (#751) resolve through
 * `resolveTaskDiffBase` — this is the whole-branch anchor on purpose, for two
 * reasons. Its text output is `GET /api/v1/runs/:id/diff`, a protected surface
 * (BACKWARD_COMPATIBILITY.md §2), so narrowing it would silently change what
 * every existing consumer reads. And its other caller, `settleSuccess`, asks
 * only "is there anything here to review at all" — over-answering that parks a
 * run at the review gate, which is recoverable, while under-answering would
 * settle a run to `done` with work still in the tree. If a future change wants
 * the narrow answer here, take it from `resolveTaskDiffBase` rather than
 * re-deriving the rule a fourth time.
 */
export async function worktreeDiff(
  worktreePath: string,
  baseBranch: string,
  cap = DIFF_CAP,
): Promise<string> {
  if (!isSafeGitRef(baseBranch)) return '(diff failed: refusing option-like base ref)';
  const scratch = await readIndex(worktreePath);
  try {
    const mergeBase = await git(worktreePath, ['merge-base', baseBranch, 'HEAD']);
    const base = mergeBase.ok && mergeBase.stdout.trim() ? mergeBase.stdout.trim() : baseBranch;
    const res = await git(worktreePath, ['diff', base], { env: scratch?.env });
    if (!res.ok) return `(diff failed: ${res.stderr.trim() || 'unknown git error'})`;
    if (res.stdout.length > cap) return `${res.stdout.slice(0, cap)}\n… (diff truncated)`;
    return res.stdout;
  } finally {
    await disposeScratchIndex(scratch);
  }
}

/**
 * `worktreeDiff` for a task whose tree was reclaimed (spec 2026-11-19-worktree-disk-usage): the
 * kept branch against its merge-base with the base, read from the main repo without a checkout.
 */
export async function branchDiff(repoRoot: string, baseBranch: string, branch: string, cap = DIFF_CAP): Promise<string> {
  if (!isSafeGitRef(baseBranch) || !isSafeGitRef(branch)) return '(diff failed: refusing option-like ref)';
  const mergeBase = await git(repoRoot, ['merge-base', baseBranch, branch]);
  const base = mergeBase.ok && mergeBase.stdout.trim() ? mergeBase.stdout.trim() : baseBranch;
  const res = await git(repoRoot, ['diff', base, branch]);
  if (!res.ok) return `(diff failed: ${res.stderr.trim() || 'unknown git error'})`;
  if (res.stdout.length > cap) return `${res.stdout.slice(0, cap)}\n… (diff truncated)`;
  return res.stdout;
}

/**
 * `git diff --stat` version of `worktreeDiff` (spec 010 — the variant
 * comparison columns). Same merge-base anchoring, and it stays whole-branch
 * for a reason of its own: variants are sibling cezar worktrees, each on its
 * own `cez/*` branch, and the column exists to compare their *committed* work
 * against one another. Narrowing one variant to its uncommitted tree would
 * make the comparison meaningless rather than more honest. Returns '' on any
 * failure. (The task-diff rule the other surfaces follow: `git-diff-base.ts`.)
 */
export async function worktreeDiffStat(
  worktreePath: string,
  baseBranch: string,
): Promise<string> {
  if (!isSafeGitRef(baseBranch)) return '';
  const scratch = await readIndex(worktreePath);
  try {
    const mergeBase = await git(worktreePath, ['merge-base', baseBranch, 'HEAD']);
    const base = mergeBase.ok && mergeBase.stdout.trim() ? mergeBase.stdout.trim() : baseBranch;
    const res = await git(worktreePath, ['diff', '--stat', base], { env: scratch?.env });
    return res.ok ? res.stdout.trim() : '';
  } finally {
    await disposeScratchIndex(scratch);
  }
}

/** Aggregate diff numbers (#389) — the shape stored on `RunRecord.diffStat`. */
export interface DiffStat {
  adds: number;
  dels: number;
  files: number;
  /** Set only when the numbers were narrowed to what this run did on a branch it checked
   *  out into its worktree, because HEAD had been repointed off the task's branch (#751).
   *  Absent — never `false` — on a normal run, so the persisted shape is unchanged for
   *  every task that behaved. */
  repointed?: boolean;
}

/**
 * Parse `git diff --shortstat` output — " 3 files changed, 10 insertions(+),
 * 2 deletions(-)". Every part is optional: insertions-only and deletions-only
 * diffs omit the other counter, and an empty diff prints nothing at all
 * (→ all zeros). The wording is stable porcelain English — git does not
 * localize `--shortstat` — so matching the words is safe.
 */
export function parseShortstat(s: string): DiffStat {
  const files = /(\d+) files? changed/.exec(s);
  const adds = /(\d+) insertions?\(\+\)/.exec(s);
  const dels = /(\d+) deletions?\(-\)/.exec(s);
  return {
    files: files ? Number(files[1]) : 0,
    adds: adds ? Number(adds[1]) : 0,
    dels: dels ? Number(dels[1]) : 0,
  };
}

/**
 * `git diff --shortstat` of the worktree vs its base (#389) — the numbers
 * behind `RunRecord.diffStat`, which is what the sidebar quick list and the
 * Tasks table show. Same scratch-index technique as `worktreeDiff` (untracked
 * files show up; real index untouched), but the anchor comes
 * from the shared `resolveTaskDiffBase` rule (`git-diff-base.ts`): pass the
 * run's own `taskBranch` and `runStartedAt`, and a worktree whose HEAD was
 * repointed onto another branch reports what this run did to that branch
 * instead of claiming the branch's whole diff as this task's (#751 — the #591
 * guard, on this surface). The same rule re-resolves a stale local base ref,
 * so the number never counts upstream history the task merely forked from.
 *
 * `repointed: true` rides along on the returned stat exactly when that
 * narrowing happened, so the UI can say why the number is what it is. Null on
 * git failure (the caller notes it, never fails the run); an empty diff is a
 * valid all-zero stat.
 */
/** Push `branch` to the push remote (the graph `git.push` node). Never throws; `CEZ_DRY_RUN=1` is a no-op. */
export async function pushBranch(dir: string, branch: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (process.env.CEZ_DRY_RUN === '1') return { ok: true };
  if (!isSafeGitRef(branch)) return { ok: false, error: `refusing option-like branch: ${branch}` };
  const { push: remote } = await taskRemotes(dir);
  if (!remote) return { ok: false, error: 'no git remote' };
  const push = await git(dir, ['-c', 'credential.interactive=false', 'push', '-u', remote, branch]);
  return push.ok ? { ok: true } : { ok: false, error: (push.stderr || push.stdout).trim().split('\n')[0] || 'git push failed' };
}

/**
 * Merge the freshest base into the worktree (the graph `git.sync-base` node): `<remote>/<base>`
 * after a fetch when the base remote (or the remote a recorded `upstream/main` names) has it,
 * else the local base. A conflicted merge is LEFT IN PROGRESS and reported with its files — the
 * next node (an agent) resolves it; autosave refuses a mid-merge tree, so nothing half-resolved
 * gets committed meanwhile. Never throws.
 */
export async function syncWithBase(
  dir: string,
  baseBranch: string,
): Promise<{ result: 'done' } | { result: 'conflict'; files: string[] } | { result: 'failed'; error: string }> {
  if (!isSafeGitRef(baseBranch)) return { result: 'failed', error: `refusing option-like base: ${baseBranch}` };
  let ref = baseBranch;
  const remotes = await taskRemotes(dir);
  const split = splitRemoteRef(baseBranch, remotes.names);
  const remote = split.remote ?? remotes.base;
  if (remote && process.env.CEZ_DRY_RUN !== '1') {
    await fetchBase(dir, remote, split.branch);
    const remoteRef = await git(dir, ['rev-parse', '--verify', '--quiet', `${remote}/${split.branch}`]);
    if (remoteRef.ok) ref = `${remote}/${split.branch}`;
  }
  const identityArgs = (await gitHasIdentity(dir)) ? [] : ['-c', 'user.name=cezar', '-c', 'user.email=cezar@local'];
  const merge = await git(dir, [...identityArgs, 'merge', '--no-edit', ref]);
  if (merge.ok) return { result: 'done' };
  const unmerged = await git(dir, ['diff', '--name-only', '--diff-filter=U']);
  const files = unmerged.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  if (files.length) return { result: 'conflict', files };
  await git(dir, ['merge', '--abort']);
  return { result: 'failed', error: (merge.stderr || merge.stdout).trim().split('\n')[0] || 'git merge failed' };
}

/** The commit this task's diff is measured from (`resolveTaskDiffBase`), so the Run tests check
 *  relates tests to the same diff the Changes tab shows. Null when unsafe, unresolved, or only `HEAD`. */
export async function worktreeDiffBase(
  worktreePath: string,
  baseBranch: string,
  opts: { taskBranch?: string; runStartedAt?: string } = {},
): Promise<string | null> {
  if (!isSafeGitRef(baseBranch)) return null;
  const { base } = await resolveTaskDiffBase((args) => git(worktreePath, args), baseBranch, opts);
  if (base === 'HEAD') return null;
  const sha = await git(worktreePath, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  return sha.ok && sha.stdout.trim() ? sha.stdout.trim() : null;
}

/** Paths this task changed vs its base — the SAME anchor `worktreeShortstat` uses (#751), so an
 *  `if` node's "paths changed" and the task's diff numbers never disagree. Null on git failure. */
export async function worktreeChangedFiles(
  worktreePath: string,
  baseBranch: string,
  opts: { taskBranch?: string; runStartedAt?: string } = {},
): Promise<string[] | null> {
  if (!isSafeGitRef(baseBranch)) return null;
  const scratch = await readIndex(worktreePath);
  try {
    const { base } = await resolveTaskDiffBase(
      (args) => git(worktreePath, args, { env: scratch?.env }),
      baseBranch,
      opts,
    );
    const res = await git(worktreePath, ['diff', '--name-only', base], { env: scratch?.env });
    if (!res.ok) return null;
    return res.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  } finally {
    await disposeScratchIndex(scratch);
  }
}

export interface WorktreeFileChange {
  path: string;
  /** git's name-status letter (A, M, D, R, …); `?` for an untracked file. */
  status: string;
}

/** Like `worktreeChangedFiles`, but never writes: no `add -N`, no optional index locks, so a
 *  manager can look at a live task's tree. Untracked files come from `ls-files`. Null on git failure. */
export async function worktreeFileChanges(
  worktreePath: string,
  baseBranch: string,
  opts: { taskBranch?: string; runStartedAt?: string } = {},
): Promise<{ base: string; head?: string; files: WorktreeFileChange[] } | null> {
  if (!isSafeGitRef(baseBranch)) return null;
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  const run = (args: string[]) => git(worktreePath, args, { env });
  const { base } = await resolveTaskDiffBase(run, baseBranch, opts);
  const [diff, untracked, head] = await Promise.all([
    run(['diff', '--name-status', '-z', '--no-renames', base]),
    run(['ls-files', '--others', '--exclude-standard', '-z']),
    run(['rev-parse', 'HEAD']),
  ]);
  if (!diff.ok) return null;
  const files: WorktreeFileChange[] = [];
  const fields = diff.stdout.split('\0');
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const status = fields[index]!.trim();
    const path = fields[index + 1]!;
    if (status && path) files.push({ path, status: status[0]! });
  }
  if (untracked.ok) for (const path of untracked.stdout.split('\0')) if (path) files.push({ path, status: '?' });
  const sha = head.ok ? head.stdout.trim() : '';
  return { base, ...(sha ? { head: sha } : {}), files };
}

/** The commit a worktree sits on, or undefined. Read-only (no optional index locks). */
export async function worktreeHead(worktreePath: string): Promise<string | undefined> {
  const head = await git(worktreePath, ['rev-parse', 'HEAD'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
  return head.ok && head.stdout.trim() ? head.stdout.trim() : undefined;
}

/** A commit of `commitsSince`: enough to tell whether a task made it. */
export interface CommitOrigin { sha: string; parents: number; committerEmail: string; committedAt: number }

/** The commits `from..to`, oldest first, when `to` descends from `from`; `undefined` when it does not, or git fails. */
export async function commitsSince(dir: string, from: string, to: string): Promise<CommitOrigin[] | undefined> {
  const env = { GIT_OPTIONAL_LOCKS: '0' };
  if (!(await git(dir, ['merge-base', '--is-ancestor', from, to], { env })).ok) return undefined;
  const log = await git(dir, ['log', '--reverse', '--format=%H%x00%P%x00%ce%x00%ct', `${from}..${to}`], { env });
  if (!log.ok) return undefined;
  return log.stdout.split('\n').filter(Boolean).map((line) => {
    const [sha = '', parents = '', committerEmail = '', at = '0'] = line.split('\0');
    return { sha, parents: parents.split(' ').filter(Boolean).length, committerEmail, committedAt: Number(at) * 1000 };
  });
}

/** The committer email git would write in `dir`; `undefined` without an identity. */
export async function committerEmail(dir: string): Promise<string | undefined> {
  const ident = await git(dir, ['var', 'GIT_COMMITTER_IDENT'], { env: { GIT_OPTIONAL_LOCKS: '0' } });
  return ident.ok ? /<([^>]*)>/.exec(ident.stdout)?.[1] || undefined : undefined;
}

export async function worktreeShortstat(
  worktreePath: string,
  baseBranch: string,
  opts: { taskBranch?: string; runStartedAt?: string } = {},
): Promise<DiffStat | null> {
  if (!isSafeGitRef(baseBranch)) return null;
  const scratch = await readIndex(worktreePath);
  try {
    const { base, repointedHead } = await resolveTaskDiffBase(
      (args) => git(worktreePath, args, { env: scratch?.env }),
      baseBranch,
      opts,
    );
    const res = await git(worktreePath, ['diff', '--shortstat', base], { env: scratch?.env });
    if (!res.ok) return null;
    // The key stays ABSENT (not `false`) on a normal run: `diffStat` is persisted in
    // `runs.json` and served on the runs API, so the un-narrowed shape must keep
    // round-tripping byte-identically.
    return { ...parseShortstat(res.stdout), ...(repointedHead ? { repointed: true } : {}) };
  } finally {
    await disposeScratchIndex(scratch);
  }
}

/** Why an orphaned worktree stays (`worktree-removal.ts`): its work, timing, or never-reclaim. */
export type OrphanKeptReason = WorktreeKeepReason;

/** When an orphan was last touched: the newest of its directory, `.git` link and per-worktree git
 *  state (HEAD, index, reflog) — a commit or checkout there moves these. */
async function orphanLastTouchMs(repoRoot: string, path: string, gitdirName: string): Promise<number | undefined> {
  const candidates = [path, join(path, '.git')];
  const gitdir = join(repoRoot, '.git', 'worktrees', gitdirName);
  for (const name of ['HEAD', 'index', join('logs', 'HEAD')]) candidates.push(join(gitdir, name));
  let latest: number | undefined;
  for (const candidate of candidates) {
    const at = await stat(candidate).then((st) => st.mtimeMs, () => undefined);
    if (at !== undefined && (latest === undefined || at > latest)) latest = at;
  }
  return latest;
}

export interface PruneOrphansOptions {
  onKept?: (runId: string, reason: OrphanKeptReason) => void;
  /** Wait after an orphan was last touched; default Settings' grace (`worktreeRemoveGraceHours`). */
  graceMs?: number;
  /** False under never-reclaim (`worktreeRetention: 0`): orphans are only reported. Default: resolved. */
  autoReclaim?: boolean;
  nowMs?: number;
}

/**
 * Startup reconcile: `git worktree prune` + remove every directory under
 * `.ai/cezar/worktrees/` whose run id is no longer in the store (and its
 * branch) — only when `worktreeRemovalVerdict` finds nothing to lose: clean, no
 * user files, no stash, every commit pushed or on another branch, past the grace
 * period, unused. Everything else stays and is reported (`onKept`); under
 * never-reclaim every orphan is only reported. Returns the removed run ids. Never throws.
 */
export async function pruneOrphans(
  repoRoot: string,
  validIds: ReadonlySet<string>,
  canRemove?: (runId: string) => Promise<boolean>,
  opts: PruneOrphansOptions = {},
): Promise<string[]> {
  await git(repoRoot, ['worktree', 'prune']);
  let entries: Dirent[];
  try {
    entries = await readdir(join(repoRoot, WORKTREES_DIR), { withFileTypes: true });
  } catch {
    return []; // no worktrees dir yet
  }
  // Dot-prefixed entries are cezar's own, never a run id: a crashed `.cez-deps-*` clone stage goes
  // quietly once its owner is gone, and nothing else there is ever reported as a removed task.
  for (const entry of entries) if (entry.isDirectory() && isStaleDepsStage(entry.name)) await removeStaleDepsStage(join(repoRoot, WORKTREES_DIR, entry.name));
  const orphans = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !validIds.has(entry.name));
  if (orphans.length === 0) return [];
  // Lazy: config.ts reaches the agent runners, which must not load with this module.
  const config = (opts.autoReclaim === undefined || opts.graceMs === undefined) ? await import('./config.ts') : undefined;
  const autoReclaim = opts.autoReclaim ?? await config!.resolveWorktreeRetention(repoRoot).then((keep) => keep > 0, () => true);
  const graceMs = opts.graceMs ?? await config!.resolveWorktreeRemoveGraceMs().catch(() => 24 * 3_600_000);
  const removed: string[] = [];
  const registered = await registeredWorktrees(repoRoot);
  for (const entry of orphans) {
    if (canRemove && !await canRemove(entry.name).catch(() => false)) continue;
    if (!autoReclaim) { opts.onKept?.(entry.name, 'never-reclaim'); continue; }
    const path = worktreePathFor(repoRoot, entry.name);
    // An orphan has no record, so its branch is whatever the worktree has checked out — a
    // named branch (spec 2026-10-11-branch-naming-instructions) is not derivable from the id.
    const checkedOut = registered.find((item) => canonicalPath(item.path) === canonicalPath(path))?.branch;
    const branch = checkedOut?.startsWith('refs/heads/') ? checkedOut.slice('refs/heads/'.length) : branchFor(entry.name);
    const verdict = await worktreeRemovalVerdict(path, {
      repoRoot,
      ...(isSafeGitRef(branch) ? { branch } : {}),
      remotes: true,
      otherLocalBranches: true,
      lastActivityMs: await orphanLastTouchMs(repoRoot, path, entry.name),
      graceMs,
      ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
    });
    if (!verdict.remove) { opts.onKept?.(entry.name, verdict.reasons[0] ?? 'unreadable'); continue; }
    await removeWorktree(repoRoot, path, branch);
    if (!existsSync(path)) removed.push(entry.name); // a worktree in use stays (worktree-in-use.ts)
  }
  return removed;
}
