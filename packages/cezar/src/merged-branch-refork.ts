import { execFile } from './core/process-launch.ts';
import { existsSync } from 'node:fs';
import { currentTaskPr } from './attention/list.ts';
import { stripInheritedEndpointEnv } from './core/agent-env.ts';
import { isSafeGitRef } from './git-refs.ts';
import { splitRemoteRef } from './git-remotes.ts';
import { gitHasIdentity, resolveBaseRef, taskRemotes } from './git-worktree.ts';
import type { RunRecord } from './runs/store.ts';
import type { PrEndState } from './server/forge/types.ts';
import { forgeTasks } from './server/forge/index.ts';

/**
 * Continue after the task's PR ended: move the worktree onto a fresh branch off the newest base
 * before the agent's turn opens, so follow-up work never lands on a merged branch. Runs only
 * between turns. Never throws; the old branch is always kept.
 */

export type PrEndLookup = (cwd: string, number: number) => Promise<PrEndState | null>;

export type ReforkOutcome =
  | { kind: 'keep' }
  | { kind: 'blocked'; message: string }
  | {
    kind: 'reforked';
    from: string;
    to: string;
    base: string;
    why: 'merged' | 'contained';
    prNumber?: number;
    /** Commits made on the old branch after the PR's merged head, replayed onto the new one. */
    carried: number;
    /** Merge commits in that range, not replayed: what they brought in from the base is there already. */
    skippedMerges: number;
  };

type ReforkRun = Pick<RunRecord, 'branch' | 'baseBranch' | 'prRefs' | 'pullRequestUrl' | 'markerRefs'>;

interface GitResult { ok: boolean; stdout: string; stderr: string }

function git(cwd: string, args: string[], opts: { timeout?: number; env?: NodeJS.ProcessEnv } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, ...opts, env: stripInheritedEndpointEnv(process.env, opts.env) },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }));
  });
}

const FETCH_TIMEOUT_MS = 15_000;
const lines = (out: string) => out.split('\n').map((line) => line.trim()).filter(Boolean);

const rev = async (cwd: string, ref: string) => {
  const r = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return r.ok ? r.stdout.trim() : undefined;
};
const isAncestor = async (cwd: string, a: string, b: string) => (await git(cwd, ['merge-base', '--is-ancestor', a, b])).ok;

/** `<root>-followup`, then `-followup-2`, … — the first name no local or remote branch holds. */
export async function followupBranchName(cwd: string, branch: string): Promise<string | null> {
  const root = branch.replace(/-followup(?:-\d+)?$/, '');
  const remotes = (await git(cwd, ['remote'])).stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  for (let n = 1; n <= 50; n++) {
    const name = n === 1 ? `${root}-followup` : `${root}-followup-${n}`;
    if (!(await git(cwd, ['check-ref-format', '--branch', name])).ok) return null;
    const refs = [`refs/heads/${name}`, ...remotes.map((remote) => `refs/remotes/${remote}/${name}`)];
    let taken = false;
    for (const ref of refs) if ((await git(cwd, ['show-ref', '--verify', '--quiet', ref])).ok) { taken = true; break; }
    if (!taken) return name;
  }
  return null;
}

/**
 * Make the PR's merged head available locally: a suggestion applied on GitHub, "Update branch"
 * or a push from elsewhere leaves it unknown to the worktree. True once the commit resolves.
 */
async function fetchPrHead(cwd: string, remotes: Array<string | null>, number: number, head: string, branch: string): Promise<boolean> {
  // The lookup is injectable, so re-check here: an option-like value must never reach git.
  if (!/^[0-9a-f]{40}$/i.test(head)) return false;
  if (await rev(cwd, head)) return true;
  if (process.env.CEZ_DRY_RUN === '1') return false;
  const fetch = (remote: string, ref: string) => git(cwd, ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', remote, ref], {
    timeout: FETCH_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: '0' },
  });
  for (const remote of [...new Set(remotes.filter((name): name is string => !!name))]) {
    for (const ref of [forgeTasks(cwd).prHeadRef(number), head, `refs/heads/${branch}`]) {
      await fetch(remote, ref);
      if (await rev(cwd, head)) return true;
    }
  }
  return false;
}

/** Tracked changes only: untracked files stay in the directory across `git switch`, which refuses
 *  rather than overwrite one. Unreadable state counts as changed. */
async function hasTrackedChanges(cwd: string): Promise<boolean> {
  const status = await git(cwd, ['status', '--porcelain', '--untracked-files=no']);
  return !status.ok || status.stdout.trim().length > 0;
}

/**
 * Whether the branch's reflog shows a commit made on it that `tip` still holds; undefined when git
 * kept no reflog. A branch only fast-forwarded to the base (merge/pull) has none.
 */
async function branchHasOwnCommits(cwd: string, branch: string, tip: string): Promise<boolean | undefined> {
  const log = await git(cwd, ['reflog', 'show', '--format=%H %gs', `refs/heads/${branch}`]);
  if (!log.ok) return undefined;
  const entries = lines(log.stdout);
  if (!entries.length) return undefined;
  for (const entry of entries) {
    const [sha, ...subject] = entry.split(' ');
    if (!sha || !/^(commit|cherry-pick|revert)\b/.test(subject.join(' '))) continue;
    if (await isAncestor(cwd, sha, tip)) return true;
  }
  return false;
}

export async function reforkMergedBranch(input: {
  worktree: string;
  run: ReforkRun;
  lookupPr: PrEndLookup;
}): Promise<ReforkOutcome> {
  const { worktree, run } = input;
  const branch = run.branch;
  if (!branch || !run.baseBranch || !existsSync(worktree) || !isSafeGitRef(branch) || !isSafeGitRef(run.baseBranch)) return { kind: 'keep' };
  // An in-place run's baseline is a sha, not a branch to fork from.
  if (/^[0-9a-f]{40}$/i.test(run.baseBranch)) return { kind: 'keep' };
  // The agent checked out another branch on purpose: leave it there.
  const head = await git(worktree, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!head.ok || head.stdout.trim() !== branch) return { kind: 'keep' };

  const remotes = await taskRemotes(worktree);
  const baseName = splitRemoteRef(run.baseBranch, remotes.names).branch;
  if (baseName === branch) return { kind: 'keep' };

  const prNumber = currentTaskPr(run);
  const pr = prNumber !== undefined ? await input.lookupPr(worktree, prNumber) : null;
  // Only the PR opened FROM this branch moves it; a PR the task is merely about does not.
  const ownPr = pr && pr.headRefName === branch ? pr : null;
  if (ownPr?.state === 'OPEN') return { kind: 'keep' };

  const baseRef = await resolveBaseRef(worktree, baseName, { remotes });
  if (!baseRef) return { kind: 'keep' };
  const tip = await rev(worktree, 'HEAD');
  const baseTip = await rev(worktree, baseRef);
  if (!tip || !baseTip) return { kind: 'keep' };

  let why: 'merged' | 'contained';
  let picks: string[] = [];
  let skippedMerges = 0;
  if (ownPr) {
    // A closed, unmerged PR's work never reached the base: the task stays on its branch.
    if (ownPr.state !== 'MERGED') return { kind: 'keep' };
    why = 'merged';
    if (!(await fetchPrHead(worktree, [remotes.base, remotes.push], prNumber!, ownPr.headRefOid, branch))) {
      return {
        kind: 'blocked',
        message: `PR #${prNumber} is merged, but its head ${ownPr.headRefOid.slice(0, 12)} could not be fetched, so cezar cannot tell which commits on ${branch} the merge left out; the task stays on ${branch}. Check the network or remote access, then continue again.`,
      };
    }
    // Commits on the branch the merged head lacks (patch-equivalents excluded) are follow-up work
    // the merge did not take. Merge commits are skipped: their base side is in the base already.
    const range = ['--right-only', '--cherry-pick', `${ownPr.headRefOid}...${tip}`, `^${baseTip}`];
    const own = await git(worktree, ['rev-list', '--reverse', '--no-merges', ...range]);
    const merges = await git(worktree, ['rev-list', '--merges', ...range]);
    if (!own.ok || !merges.ok) return { kind: 'blocked', message: `could not list the commits on ${branch} after PR #${prNumber}: ${(own.stderr || merges.stderr).trim()}` };
    picks = lines(own.stdout);
    skippedMerges = lines(merges.stdout).length;
  } else {
    // No PR answer: only a branch whose own commits all reached the base counts as merged. A
    // branch with no commits of its own (never moved, or only fast-forwarded) is fresh work.
    if (!(await isAncestor(worktree, tip, baseTip))) return { kind: 'keep' };
    const own = await branchHasOwnCommits(worktree, branch, tip);
    if (own === undefined ? prNumber === undefined : !own) return { kind: 'keep' };
    why = 'contained';
  }

  const ended = why === 'merged' ? `PR #${prNumber} is merged` : `branch ${branch} is already in ${baseRef}`;
  if (await hasTrackedChanges(worktree)) {
    return {
      kind: 'blocked',
      message: `${ended}, but the worktree has uncommitted changes, so it was not moved to a fresh branch. Commit or remove them in ${worktree}, then continue again.`,
    };
  }
  const to = await followupBranchName(worktree, branch);
  if (!to) return { kind: 'blocked', message: `could not pick a free branch name after ${branch}` };
  const switched = await git(worktree, ['switch', '--no-track', '-c', to, baseTip]);
  if (!switched.ok) {
    return { kind: 'blocked', message: `${ended}, but ${to} could not be created from ${baseRef}; the task stays on ${branch}: ${switched.stderr.trim() || 'git switch failed'}` };
  }

  if (picks.length) {
    const identity = (await gitHasIdentity(worktree)) ? [] : ['-c', 'user.name=cezar', '-c', 'user.email=cezar@local'];
    // A commit the base already holds becomes empty; keep it rather than stop on it.
    const pick = await git(worktree, [...identity, 'cherry-pick', '--allow-empty', '--keep-redundant-commits', ...picks]);
    if (!pick.ok) {
      const conflicted = lines((await git(worktree, ['diff', '--name-only', '--diff-filter=U'])).stdout);
      // Back out completely: the old branch still holds everything, untouched.
      await git(worktree, ['cherry-pick', '--abort']);
      await git(worktree, ['switch', branch]);
      await git(worktree, ['branch', '-D', to]);
      const cause = conflicted.length
        ? `conflict with ${baseRef} in ${conflicted.slice(0, 5).join(', ')}${conflicted.length > 5 ? ', …' : ''}`
        : `could not be replayed: ${lines(pick.stderr).slice(0, 2).join(' ') || 'git cherry-pick failed'}`;
      return {
        kind: 'blocked',
        message: `${ended}, and the ${picks.length} commit(s) made on ${branch} after it ${cause}; the task stays on ${branch}. Rebase them onto ${baseRef} by hand, then continue again.`,
      };
    }
  }
  return {
    kind: 'reforked', from: branch, to, base: baseRef, why,
    ...(why === 'merged' ? { prNumber } : {}), carried: picks.length, skippedMerges,
  };
}

/** What the agent is told at the top of its continue prompt. */
export function reforkPromptNote(outcome: Extract<ReforkOutcome, { kind: 'reforked' }>): string {
  const ended = outcome.why === 'contained'
    ? `The earlier work on ${outcome.from} is already in ${outcome.base}.`
    : `The earlier pull request #${outcome.prNumber} (branch ${outcome.from}) has been merged.`;
  const carried = outcome.carried ? ` The ${outcome.carried} commit(s) made on ${outcome.from} after that pull request were carried over.` : '';
  const left = outcome.skippedMerges
    ? ` ${outcome.skippedMerges} merge commit(s) on ${outcome.from} were left behind, not replayed; what they merged in from ${outcome.base} is already there, but check ${outcome.from} for any conflict resolution they held.`
    : '';
  return `Note from cezar: ${ended} This task is now on a fresh branch, ${outcome.to}, created from ${outcome.base}.${carried}${left} `
    + `${outcome.from} is kept unchanged. Do not push to it or reuse its pull request; open a new pull request from ${outcome.to} if this work needs one.`;
}
