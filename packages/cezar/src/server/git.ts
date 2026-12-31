import { execFile } from '../core/process-launch.ts';
import type { RepoBranchDetails, RepoResponse } from '@open-mercato/cezar-contract';
import { promisify } from 'node:util';
import { lstat, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';

import { gitSingleFlight } from '../git-single-flight.ts';

const exec = promisify(execFile);

export interface RepoInfo {
  root: string;
  branch: string;
  remote?: string;
}

const recentRemotes = new Map<string, string>();

/** Reuse the remote already read by project discovery for synchronous forge consumers. */
export function peekRepoRemote(root: string): string | undefined {
  return recentRemotes.get(root);
}

export interface StatusEntry {
  status: string;
  path: string;
}

export interface LogEntry {
  hash: string;
  subject: string;
  author: string;
  when: string;
}

/** Thrown by `getRepoInfo` only when the caller passed `timeout` and it ran out, so a
 *  slow repository is never mistaken for "not a repository" (#3120 review). */
export class GitProbeTimeoutError extends Error {
  constructor() {
    super('git probe timed out');
    this.name = 'GitProbeTimeoutError';
  }
}

async function git(
  root: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv; timeout?: number } = {},
): Promise<string> {
  // A bounded probe bypasses single-flight: its timeout must not kill a shared untimed read.
  const { stdout } = await gitSingleFlight(
    root,
    args,
    options.env !== undefined || options.timeout !== undefined,
    () =>
      exec('git', args, {
        cwd: root,
        maxBuffer: 10 * 1024 * 1024,
        env: options.env,
        ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
      }),
  );
  return stdout;
}

/** Null when repository metadata cannot be read. By default a failed remote read
 * still returns root/branch; identity-sensitive callers can require a successful
 * remote read (including successful discovery of an empty remote list).
 * Untimed by default; with `timeout` (ms, whole call) it rejects with
 * `GitProbeTimeoutError` when the budget runs out instead of returning null. */
export async function getRepoInfo(
  dir: string,
  options: { requireRemoteRead?: boolean; allowUnborn?: boolean; timeout?: number } = {},
): Promise<RepoInfo | null> {
  const budgetMs = options.timeout;
  const startedAt = process.hrtime.bigint();
  const probe = async (cwd: string, args: string[]): Promise<string> => {
    if (budgetMs === undefined) return git(cwd, args);
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const left = Math.floor(budgetMs - elapsedMs);
    // Node's execFile treats timeout: 0 as untimed, so an exhausted budget fails here.
    if (left <= 0) throw new GitProbeTimeoutError();
    try {
      return await git(cwd, args, { timeout: left });
    } catch (error) {
      if ((error as { killed?: unknown }).killed === true) throw new GitProbeTimeoutError();
      throw error;
    }
  };
  const rethrowTimeout = (error: unknown): void => {
    if (error instanceof GitProbeTimeoutError) throw error;
  };
  try {
    const root = (await probe(dir, ['rev-parse', '--show-toplevel'])).trim();
    // Identity-only callers may inspect unborn repositories. Default callers (including
    // task isolation) still require a commit and use their existing null fallback.
    const branch = (await probe(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
      .catch((error: unknown) => {
        if (!options.allowUnborn || error instanceof GitProbeTimeoutError) throw error;
        return probe(root, ['symbolic-ref', '--short', 'HEAD']);
      })).trim();
    let remote: string | undefined;
    try {
      remote = (await probe(root, ['remote', 'get-url', 'origin'])).trim() || undefined;
    } catch (error) {
      rethrowTimeout(error);
      // No remote named `origin` — fall back to the first configured remote,
      // so repos whose only remote is named e.g. `github` or `upstream` still
      // get forge detection. An empty list confirms a remote-less repo; a failed
      // command cannot establish that the remote was removed.
      try {
        const names = (await probe(root, ['remote'])).split('\n').map((n) => n.trim()).filter(Boolean);
        if (names[0]) {
          remote = (await probe(root, ['remote', 'get-url', names[0]])).trim() || undefined;
        }
      } catch (fallbackError) {
        // A timeout is not "no remote": callers keep their cached identity instead.
        rethrowTimeout(fallbackError);
        if (options.requireRemoteRead) return null;
      }
    }
    for (const key of new Set([dir, root])) {
      recentRemotes.delete(key);
      if (remote) recentRemotes.set(key, remote);
    }
    while (recentRemotes.size > 1_000) recentRemotes.delete(recentRemotes.keys().next().value!);
    return { root, branch, remote };
  } catch (error) {
    rethrowTimeout(error);
    return null;
  }
}

/** Confirm ordinary non-Git directories separately from missing/unreadable roots,
 * broken Git metadata and failed commands. Never interpret an arbitrary null probe
 * as a removed remote: dashboard callers must retain their last known identity. */
export async function isNonRepositoryDirectory(dir: string): Promise<boolean> {
  let stoppedAtFilesystemBoundary = false;
  try {
    await git(dir, ['rev-parse', '--show-toplevel'], { env: { ...process.env, LC_ALL: 'C' } });
    return false;
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: unknown };
    if (failure.code !== 128 || typeof failure.stderr !== 'string') return false;
    // Match on the stable substrings Git uses for "no repository found" across versions
    // rather than the full sentence, which can otherwise drift and silently reintroduce
    // the false "no remote" diagnosis this check exists to prevent.
    stoppedAtFilesystemBoundary = failure.stderr.includes('Stopping at filesystem boundary');
    if (!stoppedAtFilesystemBoundary && !failure.stderr.includes('not a git repository'))
      return false;
  }
  // Git can use the same diagnostic for a damaged .git directory. Only absence
  // of metadata is an ordinary unconfigured project; unreadable markers fail closed.
  try {
    let current = await realpath(dir);
    const device = stoppedAtFilesystemBoundary ? (await stat(current)).dev : undefined;
    const ceilings = new Set((process.env.GIT_CEILING_DIRECTORIES ?? '').split(delimiter));
    for (;;) {
      try {
        await lstat(join(current, '.git'));
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
      }
      const parent = dirname(current);
      if (parent === current || ceilings.has(parent)) return true;
      // Match Git's discovery boundary: metadata on the containing filesystem
      // is unrelated to this project and must not turn absence into an error.
      if (device !== undefined && (await stat(parent)).dev !== device) return true;
      current = parent;
    }
  } catch {
    return false;
  }
}

/** The current commit, pinned as a full SHA. Null outside a repository or before its first commit. */
export async function getHeadCommit(root: string): Promise<string | null> {
  try {
    return (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim() || null;
  } catch {
    return null;
  }
}

export async function getStatus(root: string): Promise<StatusEntry[]> {
  const out = await git(root, ['status', '--porcelain']);
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => ({ status: line.slice(0, 2).trim() || '??', path: line.slice(3) }));
}

/** Working-tree diff vs HEAD (staged + unstaged), capped for the GUI.
 *  Before the first commit HEAD does not exist: the worktree-vs-index answer (empty on a
 *  fresh init) stands in, so the legacy text route degrades instead of failing. */
export async function getDiff(root: string, cap = 400_000): Promise<string> {
  const diff = await git(root, ['diff', 'HEAD']).catch(() => git(root, ['diff']));
  if (diff.length > cap) return `${diff.slice(0, cap)}\n… (diff truncated)`;
  return diff;
}

/** Keep the existing local/origin deduplication and task-branch hiding for both pickers. */
export async function getBranches(
  root: string,
  hide: ReadonlySet<string> = new Set(),
): Promise<Pick<Extract<RepoResponse, { info: RepoInfo }>, 'branches' | 'branchDetails'>> {
  const details = new Map<string, RepoBranchDetails>();
  try {
    const refs = await git(root, [
      'for-each-ref', '--format=%(refname)%00%(refname:short)%00%(committerdate:unix)', 'refs/heads', 'refs/remotes',
    ]);
    for (const line of refs.split('\n')) {
      const [ref = '', short = '', timestamp = ''] = line.split('\0');
      const local = ref.startsWith('refs/heads/');
      if (!short || (!local && (short.includes('HEAD') || ref.endsWith('/HEAD')))) continue;
      const name = local ? short : short.replace(/^origin\//, '');
      if (name.startsWith('cez/') || hide.has(name)) continue;
      const previous = details.get(name);
      const updatedAt = /^-?\d+$/.test(timestamp) && Number.isSafeInteger(Number(timestamp)) ? Number(timestamp) : null;
      details.set(name, {
        local: local || Boolean(previous?.local),
        remote: !local || Boolean(previous?.remote),
        updatedAt: previous?.local && !local ? previous.updatedAt : updatedAt,
      });
    }
  } catch {
    // Missing/unreadable refs degrade to the same empty list as before.
  }
  return {
    branches: [...details.keys()].sort((a, b) => a.localeCompare(b)),
    branchDetails: Object.fromEntries(details),
  };
}

/** One commit — message + stat + patch — for the Repo view's expandable rows. */
export async function getCommit(root: string, sha: string, cap = 200_000): Promise<string> {
  if (!/^[0-9a-f]{4,40}$/i.test(sha)) return '(not a commit hash)';
  const out = await git(root, ['show', '--stat', '--patch', '--no-color', sha]);
  if (out.length > cap) return `${out.slice(0, cap)}\n… (diff truncated)`;
  return out;
}

export async function getLog(root: string, count = 20): Promise<LogEntry[]> {
  // Before the first commit `git log` exits 128 ("does not have any commits yet") — an empty
  // history is the honest answer, not a failed route.
  const out = await git(root, [
    'log',
    `-${count}`,
    '--pretty=format:%h%x1f%s%x1f%an%x1f%cr',
  ]).catch(() => '');
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash = '', subject = '', author = '', when = ''] = line.split('\x1f');
      return { hash, subject, author, when };
    });
}
