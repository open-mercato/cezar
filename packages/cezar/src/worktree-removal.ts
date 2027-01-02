// The one "may this worktree directory go?" answer every automatic removal asks (resource-caution
// goal, safety audit 676767d5): retention, the backlog sweep, orphan pruning, archive deletion.
// Removal is allowed only when nothing in the tree is the user's work; when in doubt it stays and
// only regenerable output is slimmed (`runs/worktree-slim.ts`, same allowlist). Never throws.
import { execFile } from './core/process-launch.ts';
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSafeGitRef } from './git-refs.ts';
import { TASK_SKILL_IGNORE_MARK } from './skill-dirs.ts';
import { holderOf, worktreeHolders, type WorktreeHolder } from './worktree-in-use.ts';
import { matchesRegenerablePath, readRegenerablePaths } from './worktree-regenerable-paths.ts';

/** Regenerable output directories — builds, caches, test reports, browser caches. Slimming a kept
 *  tree deletes these when git ignores them. */
export const REGENERABLE_OUTPUT_DIRS: ReadonlySet<string> = new Set([
  'dist', 'build', 'out', '.next', '.nuxt', '.output', '.svelte-kit', '.astro', 'storybook-static',
  'coverage', '.nyc_output', 'test-results', 'playwright-report', 'blob-report',
  '.turbo', '.vite', '.cache', '.parcel-cache', '.eslintcache', '.jestcache', '.swc', '.nx', '.wireit',
  '.angular', '.docusaurus', '.rspack', '.rsbuild', '.sass-cache', '.expo', '.dart_tool', '.fallow',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.gradle', 'target',
  'ms-playwright', '.playwright',
  '.build', 'DerivedData', // SwiftPM and Xcode (#842)
]);

/** Regenerable Yarn Berry subdirectories/files created by `yarn install`. */
const YARN_REGENERABLE: ReadonlySet<string> = new Set(['install-state.gz', 'build-state.yml', 'unplugged', 'cache']);

/** Root docs often copied into subpackages during build/pack (e.g. `packages/<pkg>/README.md`). */
const ROOT_COPY_DOCS: ReadonlySet<string> = new Set(['README.md', 'LICENSE', 'LICENSE.md']);

/** Installed dependencies: regenerable by an install, but slimmed only when a re-clone is cheap. */
export const DEPENDENCY_DIRS: ReadonlySet<string> = new Set(['node_modules', '.venv']);

/** Ignored files that are regenerable or machine noise. */
const REGENERABLE_FILES: readonly RegExp[] = [
  /^\.DS_Store$/, /^Thumbs\.db$/, /\.tsbuildinfo$/, /^\.eslintcache$/, /^\.stylelintcache$/, /\.py[co]$/,
  /^\.metadata_never_index$/, /^(npm|yarn|pnpm)-(debug|error)\.log/, /^next-env\.d\.ts$/, /^\.coverage$/,
];

/** A team skill cezar copied into the tree (`skills-remote.ts` `materializeSkillDir`). */
const MATERIALIZED_SKILL_MARK = '.cezar-skill';

/** Is this repo-relative path (POSIX) regenerable by name alone? */
export function isRegenerablePath(rel: string): boolean {
  const parts = rel.replace(/\/+$/, '').split('/').filter(Boolean);
  if (parts.some((part) => REGENERABLE_OUTPUT_DIRS.has(part) || DEPENDENCY_DIRS.has(part))) return true;
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === '.husky' && parts[i + 1] === '_') return true;
    if (parts[i] === '.yarn' && YARN_REGENERABLE.has(parts[i + 1]!)) return true;
  }
  const name = parts[parts.length - 1] ?? '';
  return REGENERABLE_FILES.some((pattern) => pattern.test(name));
}

/** Why a tree stays. Content reasons are the user's work; the others are timing. */
export type WorktreeKeepReason =
  | 'never-reclaim' // worktreeRetention 0: automatic removal is off
  | 'grace' // the task ended (or was last touched) less than the grace period ago
  | 'in-use' // a process (cezar, node, a terminal, an editor) runs from it
  | 'unreadable' // git cannot read its state — never discard on uncertainty
  | 'uncommitted' // tracked changes
  | 'untracked' // untracked, non-ignored files
  | 'ignored-user-files' // gitignored files that are not regenerable (.env, notes)
  | 'stash' // a stash made on this branch
  | 'unpushed'; // commits on no remote branch and not merged into base/parent

export const CONTENT_KEEP_REASONS: ReadonlySet<WorktreeKeepReason> = new Set(['unreadable', 'uncommitted', 'untracked', 'ignored-user-files', 'stash', 'unpushed']);

export interface WorktreeRemovalVerdict {
  remove: boolean;
  reasons: WorktreeKeepReason[];
  /** Human detail per reason (first few offending paths, the holder). */
  details: string[];
}

export interface WorktreeRemovalOptions {
  repoRoot: string;
  /** The branch the tree belongs to (its tip counts as the tree's work besides HEAD). */
  branch?: string;
  /** Refs the work may have landed in: the base branch, the parent task's branch. */
  into?: readonly (string | undefined)[];
  /** A commit on any remote-tracking ref counts as pushed. Default true. */
  remotes?: boolean;
  /** An orphan (no base known): a commit on any OTHER local branch counts as preserved. */
  otherLocalBranches?: boolean;
  /** When the tree's task ended / last did anything (ms). With `graceMs`, a younger tree stays. */
  lastActivityMs?: number;
  graceMs?: number;
  nowMs?: number;
  /** Who runs from where; defaults to the live probe. `false` skips the check (caller did it). */
  holders?: (() => Promise<readonly WorktreeHolder[]>) | false;
  /** Skip the commit-landing check — only for content-only callers that keep the commits elsewhere. */
  skipUnpushed?: boolean;
  /** The caller keeps `refs/heads/<branch>` (it removes only the directory): HEAD contained in that
   *  branch counts as preserved. A detached HEAD off it is still unpushed. Paths that delete the
   *  branch must leave this unset (PR #2657 review, finding 1). */
  branchKept?: boolean;
}

interface GitResult { ok: boolean; stdout: string }

function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, { cwd, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' },
        (err, stdout) => resolve({ ok: !err, stdout: stdout ?? '' }));
    } catch {
      resolve({ ok: false, stdout: '' });
    }
  });
}

async function sha(cwd: string, ref: string): Promise<string | undefined> {
  if (!isSafeGitRef(ref)) return undefined;
  const res = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return res.ok ? res.stdout.trim() || undefined : undefined;
}

const WALK_LIMIT = 5_000;
const COMPARE_MAX_BYTES = 1 << 20;

/** Same bytes in two files (bounded to `COMPARE_MAX_BYTES`, non-blocking descriptors). */
function identicalFiles(pathA: string, pathB: string): boolean {
  // One descriptor per file, so what is compared is what was checked (no stat-then-read race).
  let a: number | undefined;
  let b: number | undefined;
  try {
    // Non-blocking: a FIFO named like a user file must not hang the sweep.
    a = openSync(pathA, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    b = openSync(pathB, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    const sa = fstatSync(a);
    const sb = fstatSync(b);
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size || sa.size > COMPARE_MAX_BYTES) return false;
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  } finally {
    if (a !== undefined) closeSync(a);
    if (b !== undefined) closeSync(b);
  }
}

/** Same bytes at the same path in the main checkout (a seeded personal file, a copied `.env`). */
function identicalInRepoRoot(repoRoot: string, worktreePath: string, rel: string): boolean {
  return identicalFiles(join(worktreePath, rel), join(repoRoot, rel));
}

/** A subpackage `README.md`/`LICENSE` copied verbatim from the worktree root during build/pack. */
function identicalToWorktreeRootDoc(worktreePath: string, rel: string): boolean {
  const slash = rel.lastIndexOf('/');
  if (slash === -1) return false;
  const name = rel.slice(slash + 1);
  if (!ROOT_COPY_DOCS.has(name)) return false;
  return identicalFiles(join(worktreePath, rel), join(worktreePath, name));
}

/** Read a cezar-managed skills `.gitignore` (`TASK_SKILL_IGNORE_MARK`) and return its listed names. */
function readCezarSkillsIgnore(dirAbs: string): ReadonlySet<string> | null {
  let fd: number | undefined;
  try {
    fd = openSync(join(dirAbs, '.gitignore'), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 64 * 1024) return null;
    const text = readFileSync(fd, 'utf8');
    if (!text.startsWith(TASK_SKILL_IGNORE_MARK)) return null;
    const names = new Set<string>(['.gitignore']);
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.startsWith('/') && trimmed.length > 1) names.add(trimmed.slice(1).replace(/\/+$/, ''));
    }
    return names;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The ignored paths (repo-relative) that are NOT regenerable — the user's files. Bounded: a walk
 * past `WALK_LIMIT` entries reports the directory itself (kept, never guessed).
 */
export async function ignoredUserFiles(worktreePath: string, repoRoot: string): Promise<string[] | null> {
  const listed = await git(worktreePath, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z']);
  if (!listed.ok) return null;
  const out: string[] = [];
  let budget = WALK_LIMIT;
  const repoRegenerable = readRegenerablePaths(repoRoot);
  const skillsIgnoreCache = new Map<string, ReadonlySet<string> | null>();
  const isCezarProvisionedSkillEntry = (rel: string): boolean => {
    const slash = rel.lastIndexOf('/');
    if (slash === -1) return false;
    const parentRel = rel.slice(0, slash);
    const name = rel.slice(slash + 1);
    let managed = skillsIgnoreCache.get(parentRel);
    if (managed === undefined) {
      managed = readCezarSkillsIgnore(join(worktreePath, parentRel));
      skillsIgnoreCache.set(parentRel, managed);
    }
    return managed !== null && managed.has(name);
  };
  const visit = (rel: string): void => {
    if (out.length >= 20) return;
    if (isRegenerablePath(rel) || matchesRegenerablePath(rel, repoRegenerable)) return;
    if (isCezarProvisionedSkillEntry(rel)) return;
    const abs = join(worktreePath, rel);
    let st;
    try { st = lstatSync(abs); } catch { return; } // gone meanwhile
    if (st.isSymbolicLink()) return; // a link: its target is not in the tree
    if (st.isDirectory()) {
      if (existsSync(join(abs, MATERIALIZED_SKILL_MARK))) return;
      let names: string[];
      try { names = readdirSync(abs); } catch { out.push(`${rel}/`); return; }
      for (const name of names) {
        if (--budget < 0) { out.push(`${rel}/`); return; }
        visit(`${rel}/${name}`);
      }
      return;
    }
    if (identicalInRepoRoot(repoRoot, worktreePath, rel)) return;
    if (identicalToWorktreeRootDoc(worktreePath, rel)) return;
    out.push(rel);
  };
  for (const raw of listed.stdout.split('\0')) {
    if (!raw) continue;
    visit(raw.replace(/\/+$/, ''));
  }
  return out;
}

/** Stashes made on this tree's branch, or whose base commit only this branch has. */
async function stashesOf(repoRoot: string, branch: string | undefined, tips: readonly string[], preservedIn: (commit: string) => Promise<boolean>): Promise<string[] | null> {
  const list = await git(repoRoot, ['stash', 'list', '--format=%H%x1f%P%x1f%gs']);
  if (!list.ok) return null;
  const out: string[] = [];
  for (const line of list.stdout.split('\n')) {
    if (!line.trim()) continue;
    const [hash = '', parents = '', subject = ''] = line.split('\x1f');
    const on = /^(?:WIP on|On) (.+?): /.exec(subject)?.[1];
    if (branch && on === branch) { out.push(subject); continue; }
    const base = parents.split(' ')[0];
    if (!base) continue;
    let onTip = false;
    for (const tip of tips) {
      if ((await git(repoRoot, ['merge-base', '--is-ancestor', base, tip])).ok) { onTip = true; break; }
    }
    if (onTip && !await preservedIn(base)) out.push(subject || hash);
  }
  return out;
}

/**
 * May the directory at `path` be removed without losing the user's work? Checks, cheapest first:
 * grace period, a process using it, then its content — tracked changes, untracked files,
 * non-regenerable ignored files, stashes on its branch, and commits that are neither pushed nor
 * merged into `into`. A path that does not exist holds nothing. Never throws; unreadable = keep.
 */
export async function worktreeRemovalVerdict(path: string, opts: WorktreeRemovalOptions): Promise<WorktreeRemovalVerdict> {
  const reasons: WorktreeKeepReason[] = [];
  const details: string[] = [];
  const keep = (reason: WorktreeKeepReason, detail: string) => { reasons.push(reason); details.push(detail); };
  try {
    if (!existsSync(path)) return { remove: true, reasons, details };
    const now = opts.nowMs ?? Date.now();
    if (opts.graceMs && opts.graceMs > 0) {
      const at = opts.lastActivityMs;
      // No readable activity stamp: treated as just now (kept), never as long ago.
      if (at === undefined || !Number.isFinite(at) || now - at < opts.graceMs) {
        keep('grace', `last activity ${at === undefined || !Number.isFinite(at) ? 'unknown' : `${Math.round((now - at) / 60_000)} min ago`}, grace ${Math.round(opts.graceMs / 60_000)} min`);
        return { remove: false, reasons, details };
      }
    }
    if (opts.holders !== false) {
      const holders = await (opts.holders ?? (() => worktreeHolders()))().catch(() => null);
      if (holders === null) { keep('in-use', 'could not tell which processes use it'); return { remove: false, reasons, details }; }
      const holder = holderOf(path, holders);
      if (holder) { keep('in-use', holder.reason); return { remove: false, reasons, details }; }
    }
    if (!existsSync(join(path, '.git'))) {
      // Not a checkout (a half-removed tree): only regenerable leftovers may go with it.
      const leftovers = walkLeftovers(path, opts.repoRoot);
      if (leftovers === null || leftovers.length > 0) keep('unreadable', `not a git checkout and holds ${leftovers?.slice(0, 3).join(', ') ?? 'unreadable files'}`);
      return { remove: reasons.length === 0, reasons, details };
    }
    const status = await git(path, ['status', '--porcelain', '--untracked-files=all']);
    if (!status.ok) { keep('unreadable', 'git status failed'); return { remove: false, reasons, details }; }
    const lines = status.stdout.split('\n').filter((l) => l.trim());
    const tracked = lines.filter((l) => !l.startsWith('??'));
    const untracked = lines.filter((l) => l.startsWith('??'));
    if (tracked.length) keep('uncommitted', `${tracked.length} changed file(s): ${tracked.slice(0, 3).map((l) => l.slice(3)).join(', ')}`);
    if (untracked.length) keep('untracked', `${untracked.length} untracked file(s): ${untracked.slice(0, 3).map((l) => l.slice(3)).join(', ')}`);
    const ignored = await ignoredUserFiles(path, opts.repoRoot);
    if (ignored === null) keep('unreadable', 'could not list ignored files');
    else if (ignored.length) keep('ignored-user-files', `ignored files that are not build output: ${ignored.slice(0, 3).join(', ')}`);

    const tips = new Set<string>();
    const head = await sha(path, 'HEAD');
    if (head) tips.add(head);
    const branchTip = opts.branch ? await sha(opts.repoRoot, `refs/heads/${opts.branch}`) : undefined;
    if (branchTip) tips.add(branchTip);
    const targets: string[] = [];
    for (const ref of opts.into ?? []) { const s = ref ? await sha(opts.repoRoot, ref) : undefined; if (s) targets.push(s); }
    const remotes = opts.remotes ?? true;
    const preservedIn = async (commit: string): Promise<boolean> => {
      for (const target of targets) {
        if ((await git(opts.repoRoot, ['merge-base', '--is-ancestor', commit, target])).ok) return true;
      }
      if (remotes) {
        const res = await git(opts.repoRoot, ['for-each-ref', '--count=1', '--contains', commit, '--format=%(refname)', 'refs/remotes']);
        if (res.ok && res.stdout.trim()) return true;
      }
      if (opts.otherLocalBranches) {
        const res = await git(opts.repoRoot, ['for-each-ref', '--contains', commit, '--format=%(refname)', 'refs/heads']);
        const own = opts.branch ? `refs/heads/${opts.branch}` : undefined;
        if (res.ok && res.stdout.split('\n').some((ref) => ref.trim() && ref.trim() !== own)) return true;
      }
      return false;
    };
    const stashes = await stashesOf(opts.repoRoot, opts.branch, [...tips], preservedIn);
    if (stashes === null) keep('unreadable', 'could not read the stash list');
    else if (stashes.length) keep('stash', `${stashes.length} stash(es) on its branch: ${stashes.slice(0, 2).join('; ')}`);
    if (!opts.skipUnpushed) {
      if (tips.size === 0) keep('unreadable', 'no readable HEAD');
      const onKeptBranch = async (tip: string): Promise<boolean> => !!opts.branchKept && !!branchTip
        && (tip === branchTip || (await git(opts.repoRoot, ['merge-base', '--is-ancestor', tip, branchTip])).ok);
      for (const tip of tips) {
        if (!await onKeptBranch(tip) && !await preservedIn(tip)) { keep('unpushed', `commit ${tip.slice(0, 10)} is not pushed or merged`); break; }
      }
    }
  } catch (error) {
    keep('unreadable', (error as Error).message);
  }
  return { remove: reasons.length === 0, reasons, details };
}

/** Files under a non-checkout directory that are not regenerable; null when unreadable. */
function walkLeftovers(root: string, repoRoot: string): string[] | null {
  const out: string[] = [];
  const repoRegenerable = readRegenerablePaths(repoRoot);
  let budget = WALK_LIMIT;
  const visit = (rel: string): boolean => {
    if (rel && (isRegenerablePath(rel) || matchesRegenerablePath(rel, repoRegenerable))) return true;
    const abs = rel ? join(root, rel) : root;
    let st;
    try { st = lstatSync(abs); } catch { return true; }
    if (st.isSymbolicLink()) return true;
    if (!st.isDirectory()) { out.push(rel); return out.length < 20; }
    let names: string[];
    try { names = readdirSync(abs); } catch { return false; }
    for (const name of names) {
      if (--budget < 0) return false;
      if (!visit(rel ? `${rel}/${name}` : name)) return false;
    }
    return true;
  };
  return visit('') ? out : (out.length ? out : null);
}

/** Content-only check for callers that keep the branch elsewhere (archive deletion): does the tree
 *  hold anything — changes, untracked or non-regenerable ignored files, a stash — a removal loses? */
export async function worktreeHoldsUserWork(path: string, repoRoot: string, branch?: string): Promise<boolean> {
  const verdict = await worktreeRemovalVerdict(path, { repoRoot, branch, holders: false, skipUnpushed: true });
  return !verdict.remove;
}

/** One line for a lifecycle note or a log. */
export function describeKeep(verdict: WorktreeRemovalVerdict): string {
  return verdict.details.join('; ') || verdict.reasons.join(', ');
}
