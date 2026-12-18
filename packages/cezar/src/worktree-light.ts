import { execFile } from './core/process-launch.ts';
import { readFileSync } from 'node:fs';
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { stripInheritedEndpointEnv } from './core/agent-env.ts';

/**
 * Light task worktrees for media-heavy repositories.
 *
 * A task worktree is a full checkout. In a repository that commits rendered video, audio or
 * image sequences that is gigabytes per task: on the owner's exFAT disk one `animations_biz`
 * worktree was 12 GB, a new task spent minutes in `git worktree add` before the agent started,
 * a message to a task whose tree retention had reclaimed waited minutes for the tree to come
 * back, and ten retained trees filled the disk.
 *
 * When the files of at least `largeFileBytes` add up to `minTotalBytes`, the worktree is created
 * without them: the index holds every path, the large ones carry the skip-worktree bit and are
 * never written to disk. Git then treats them as unchanged — `status`, `add -A`, autosave and
 * diffs leave them alone, so no commit deletes them and the branch tree stays complete. Small
 * repositories, and repositories whose large files stay under the total, are checked out exactly
 * as before.
 *
 * The bit has one sharp edge: a skipped file the agent writes back is invisible to Git too, so its
 * change would never be committed. `reviveSkippedFiles` clears the bit for every skipped path that
 * exists on disk again; every commit path and the retention safety check call it first. The list
 * of skipped paths lives in the worktree's private git dir, so it needs no tracked file and goes
 * away with the worktree.
 *
 * `CEZ_WORKTREE_SKIP_LARGE=0` turns this off and checks out everything.
 */

export interface LightCheckoutThresholds {
  /** A tracked file at least this large is left out of the checkout. */
  largeFileBytes: number;
  /** Leave large files out only when together they reach this size. */
  minTotalBytes: number;
}

export const LIGHT_CHECKOUT_THRESHOLDS: LightCheckoutThresholds = {
  largeFileBytes: 5 * 1024 * 1024,
  minTotalBytes: 1024 * 1024 * 1024,
};

export interface LightCheckoutPlan {
  paths: string[];
  bytes: number;
}

/** File in the worktree's private git dir listing the paths left out, NUL-separated. */
const MARKER = 'cezar-skipped-large';
/** Paths per `update-index` argv, well under any platform's argument limit. */
const ARGV_CHUNK = 200;

interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolveResult) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: stripInheritedEndpointEnv(process.env) },
      (err, stdout, stderr) => resolveResult({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }),
    );
  });
}

export function lightCheckoutEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_WORKTREE_SKIP_LARGE !== '0';
}

/**
 * Parse `git ls-tree -r -l -z` output into the blobs at least `minBytes` large. Submodules
 * (`commit`, size `-`) and symlinks below the limit are never selected.
 */
export function parseLargeBlobs(lsTree: string, minBytes: number): LightCheckoutPlan {
  const paths: string[] = [];
  let bytes = 0;
  for (const record of lsTree.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [, type, , size] = record.slice(0, tab).split(/\s+/);
    const n = Number(size);
    if (type !== 'blob' || !Number.isFinite(n) || n < minBytes) continue;
    paths.push(record.slice(tab + 1));
    bytes += n;
  }
  return { paths, bytes };
}

/**
 * Which files to leave out of a checkout of `ref`, or `null` for a full checkout: light checkout
 * is off, the tree cannot be listed, or the large files stay under the total.
 */
export async function planLightCheckout(
  repoRoot: string,
  ref: string,
  thresholds: LightCheckoutThresholds = LIGHT_CHECKOUT_THRESHOLDS,
): Promise<LightCheckoutPlan | null> {
  if (!lightCheckoutEnabled()) return null;
  const tree = await git(repoRoot, ['ls-tree', '-r', '-l', '-z', '--full-tree', ref]);
  if (!tree.ok) return null;
  const plan = parseLargeBlobs(tree.stdout, thresholds.largeFileBytes);
  return plan.paths.length > 0 && plan.bytes >= thresholds.minTotalBytes ? plan : null;
}

/** The worktree's private git dir, read from its `.git` file without spawning git. */
function worktreeGitDir(worktreePath: string): string | null {
  try {
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(join(worktreePath, '.git'), 'utf8'));
    if (!match?.[1]) return null;
    return isAbsolute(match[1]) ? match[1] : resolve(worktreePath, match[1]);
  } catch {
    return null;
  }
}

function readSkipped(gitDir: string): string[] {
  try {
    return readFileSync(join(gitDir, MARKER), 'utf8').split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

async function writeSkipped(gitDir: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) await rm(join(gitDir, MARKER), { force: true });
  else await writeFile(join(gitDir, MARKER), paths.join('\0'));
}

async function updateIndexInChunks(dir: string, flag: string, paths: readonly string[]): Promise<boolean> {
  for (let i = 0; i < paths.length; i += ARGV_CHUNK) {
    const res = await git(dir, ['update-index', flag, '--', ...paths.slice(i, i + ARGV_CHUNK)]);
    if (!res.ok) return false;
  }
  return true;
}

/**
 * Fill a worktree created with `--no-checkout`: index from HEAD, the planned paths marked
 * skip-worktree, everything else written. Returns false when any step failed — the caller then
 * checks out in full, which also clears every skip bit.
 */
export async function populateLightCheckout(worktreePath: string, plan: LightCheckoutPlan): Promise<boolean> {
  const gitDir = worktreeGitDir(worktreePath);
  if (!gitDir) return false;
  if (!(await git(worktreePath, ['read-tree', 'HEAD'])).ok) return false;
  if (!(await updateIndexInChunks(worktreePath, '--skip-worktree', plan.paths))) return false;
  if (!(await git(worktreePath, ['checkout-index', '--all'])).ok) return false;
  // A folder holding only skipped files would not exist; an agent writing a render there must not
  // trip over a missing directory the full checkout had.
  try {
    for (const dir of new Set(plan.paths.map((path) => dirname(path)))) {
      if (dir !== '.') await mkdir(join(worktreePath, dir), { recursive: true });
    }
  } catch {
    return false;
  }
  // read-tree left no stat data; refresh once here instead of on the first `git status`.
  await git(worktreePath, ['update-index', '-q', '--refresh']);
  try {
    await writeSkipped(gitDir, plan.paths);
  } catch {
    return false;
  }
  return true;
}

/** Undo a failed light checkout: a full checkout of HEAD, skip bits and marker cleared. */
export async function fullCheckout(worktreePath: string): Promise<boolean> {
  const gitDir = worktreeGitDir(worktreePath);
  if (gitDir) await rm(join(gitDir, MARKER), { force: true }).catch(() => undefined);
  return (await git(worktreePath, ['reset', '--hard', '--quiet', 'HEAD'])).ok;
}

/** The paths a worktree still leaves out; empty for a full checkout. */
export function skippedLargeFiles(worktreePath: string): string[] {
  const gitDir = worktreeGitDir(worktreePath);
  return gitDir ? readSkipped(gitDir) : [];
}

/**
 * Give Git back every skipped file that exists on disk again, so a change the agent made to it is
 * staged and committed like any other. A cheap no-op for a full checkout (no marker, no spawn).
 * Never throws.
 */
export async function reviveSkippedFiles(worktreePath: string): Promise<void> {
  try {
    const gitDir = worktreeGitDir(worktreePath);
    if (!gitDir) return;
    const skipped = readSkipped(gitDir);
    if (skipped.length === 0) return;
    const present: string[] = [];
    const absent: string[] = [];
    for (const path of skipped) {
      const exists = await lstat(join(worktreePath, path)).then(() => true, () => false);
      (exists ? present : absent).push(path);
    }
    if (present.length === 0) return;
    if (await updateIndexInChunks(worktreePath, '--no-skip-worktree', present)) await writeSkipped(gitDir, absent);
  } catch {
    // best effort: the next commit path retries
  }
}

/** A one-line timeline note for a light checkout. */
export function lightCheckoutNote(count: number, bytes: number, repoRoot: string): string {
  const gb = (bytes / 1024 ** 3).toFixed(1);
  return `light worktree: ${count} large file${count === 1 ? '' : 's'} (${gb} GB) left out of this checkout — they stay in the branch; read them from ${repoRoot}`;
}
