// Slim a settled task's kept worktree (resource-caution goal, item 1 follow-up): a tree that must
// stay (review gate, idle-closed, unpushed work) keeps its sources but drops regenerable output —
// builds, caches, test reports — which is most of what fseventsd and Spotlight churn through.
// Only directories git IGNORES and that hold no tracked file go; a symlink out of the tree is never
// followed. Never throws. The sweep skips slimming under `worktreeRetention: 0` (never reclaim).
import { execFile } from '../core/process-launch.ts';
import { lstatSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { DEPENDENCY_DIRS, REGENERABLE_OUTPUT_DIRS } from '../worktree-removal.ts';

/** Directory names that are regenerable output wherever they sit (when git ignores them) — the
 *  same allowlist the removal verdict treats as not the user's work (`worktree-removal.ts`). */
export const SLIM_DIR_NAMES: ReadonlySet<string> = REGENERABLE_OUTPUT_DIRS;

/** May this tree's `node_modules` go too? True only when it can be re-cloned cheaply (a sibling's
 *  lockfile-keyed cache decides; wired by the caller). */
export type CanRecloneNodeModules = (worktreePath: string) => Promise<boolean>;

let defaultCanReclone: CanRecloneNodeModules = async () => false;
/** Wire the process-wide `node_modules` re-clone check every slim pass uses by default. */
export function setDefaultCanRecloneNodeModules(fn: CanRecloneNodeModules | undefined): void {
  defaultCanReclone = fn ?? (async () => false);
}

export interface SlimOptions {
  /** Defaults to the process-wide hook (`setDefaultCanRecloneNodeModules`), else false. */
  canRecloneNodeModules?: CanRecloneNodeModules;
}

const run = promisify(execFile);
async function git(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await run('git', args, { cwd, timeout: 30_000, maxBuffer: 8 << 20, encoding: 'utf8' });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: '' };
  }
}

/** A real directory inside `root`, reached through no symlink. */
function insideTree(root: string, abs: string): boolean {
  try {
    if (!lstatSync(abs).isDirectory()) return false;
    return realpathSync(abs).startsWith(realpathSync(root) + sep);
  } catch {
    return false;
  }
}

/** The ignored directories this pass would delete, relative to the tree (POSIX separators). */
export async function slimCandidates(worktreePath: string, opts: SlimOptions = {}): Promise<string[]> {
  // `--directory` reports a wholly ignored directory once, without descending into it.
  const listed = await git(worktreePath, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  if (!listed.ok) return [];
  const reclone = await (opts.canRecloneNodeModules ?? defaultCanReclone)(worktreePath).catch(() => false);
  const out: string[] = [];
  for (const raw of listed.stdout.split('\0')) {
    if (!raw.endsWith('/')) continue;
    const rel = raw.slice(0, -1);
    const parts = rel.split('/');
    const name = parts[parts.length - 1] ?? '';
    if (parts.slice(0, -1).some((part) => DEPENDENCY_DIRS.has(part))) continue; // a package's own files
    if (name === 'node_modules') out.push(reclone ? rel : `${rel}/.cache`);
    else if (SLIM_DIR_NAMES.has(name)) out.push(rel);
  }
  return out;
}

/**
 * Delete the regenerable ignored directories of a settled tree. Each candidate is re-checked:
 * `git check-ignore` must match it and `git ls-files` must list no tracked file inside. Returns
 * the relative paths removed.
 */
export async function slimWorktree(worktreePath: string, opts: SlimOptions = {}): Promise<string[]> {
  const removed: string[] = [];
  try {
    for (const rel of await slimCandidates(worktreePath, opts)) {
      const abs = join(worktreePath, rel);
      if (!insideTree(worktreePath, abs)) continue;
      if (!(await git(worktreePath, ['check-ignore', '-q', '--', rel])).ok) continue;
      const tracked = await git(worktreePath, ['ls-files', '-z', '--', rel]);
      if (!tracked.ok || tracked.stdout.length > 0) continue;
      await rm(abs, { recursive: true, force: true }).catch(() => undefined);
      removed.push(rel);
    }
  } catch {
    // best effort: whatever was removed stays removed; the next pass retries the rest
  }
  return removed;
}
