import { execFile } from './core/process-launch.ts';
import { existsSync } from 'node:fs';
import { currentTaskPr } from './attention/list.ts';
import { stripInheritedEndpointEnv } from './core/agent-env.ts';
import { isSafeGitRef } from './git-refs.ts';
import { splitRemoteRef } from './git-remotes.ts';
import { resolveBaseRef, taskRemotes, worktreeHasUnpreservedWork } from './git-worktree.ts';
import type { RunRecord } from './runs/store.ts';
import type { PrEndState } from './server/forge/github.ts';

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
    why: 'merged' | 'closed' | 'contained';
    prNumber?: number;
    /** Commits made on the old branch after the PR's merged head, replayed onto the new one. */
    carried: number;
    /** The old branch diverged from the merged head (e.g. rebased), so its own commits stayed on it. */
    leftBehind?: true;
  };

type ReforkRun = Pick<RunRecord, 'branch' | 'baseBranch' | 'prRefs' | 'pullRequestUrl' | 'markerRefs'>;

interface GitResult { ok: boolean; stdout: string; stderr: string }

function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, env: stripInheritedEndpointEnv(process.env) },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: stdout ?? '', stderr: stderr ?? '' }));
  });
}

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
 * Whether the branch's reflog shows a commit made on it that `tip` still holds; undefined when git
 * kept no reflog. A branch only fast-forwarded to the base (merge/pull) has none.
 */
async function branchHasOwnCommits(cwd: string, branch: string, tip: string): Promise<boolean | undefined> {
  const log = await git(cwd, ['reflog', 'show', '--format=%H %gs', `refs/heads/${branch}`]);
  if (!log.ok) return undefined;
  const entries = log.stdout.trim().split('\n').filter(Boolean);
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

  let why: 'merged' | 'closed' | 'contained';
  let carryFrom: string | undefined;
  let leftBehind = false;
  if (ownPr) {
    why = ownPr.state === 'MERGED' ? 'merged' : 'closed';
    // Commits after the merged head are follow-up work the merge did not take: replay them.
    // A closed PR's work never reached the base, so its branch is kept as it is instead.
    if (why === 'merged' && ownPr.headRefOid !== tip) {
      if (await isAncestor(worktree, ownPr.headRefOid, tip)) carryFrom = ownPr.headRefOid;
      else leftBehind = !(await isAncestor(worktree, tip, baseTip));
    }
  } else {
    // No PR answer: only a branch whose own commits all reached the base counts as merged. A
    // branch with no commits of its own (never moved, or only fast-forwarded) is fresh work.
    if (!(await isAncestor(worktree, tip, baseTip))) return { kind: 'keep' };
    const own = await branchHasOwnCommits(worktree, branch, tip);
    if (own === undefined ? prNumber === undefined : !own) return { kind: 'keep' };
    why = 'contained';
  }

  if (await worktreeHasUnpreservedWork(worktree)) {
    return {
      kind: 'blocked',
      message: `${prNumber !== undefined && why !== 'contained' ? `PR #${prNumber} is ${why}` : `branch ${branch} is already in ${baseRef}`}, `
        + `but the worktree has uncommitted changes, so it was not moved to a fresh branch. Commit or remove them in ${worktree}, then continue again.`,
    };
  }
  if (carryFrom && Number((await git(worktree, ['rev-list', '--merges', '--count', `${carryFrom}..${tip}`])).stdout.trim()) > 0) {
    return {
      kind: 'blocked',
      message: `PR #${prNumber} is ${why}, and the commits made on ${branch} after it include a merge commit, which cezar does not replay; the task stays on ${branch}. Rebase them onto ${baseRef} by hand, then continue again.`,
    };
  }
  const to = await followupBranchName(worktree, branch);
  if (!to) return { kind: 'blocked', message: `could not pick a free branch name after ${branch}` };
  const switched = await git(worktree, ['switch', '--no-track', '-c', to, baseTip]);
  if (!switched.ok) return { kind: 'blocked', message: `could not create ${to} from ${baseRef}: ${switched.stderr.trim() || 'git switch failed'}` };

  let carried = 0;
  if (carryFrom) {
    const list = await git(worktree, ['rev-list', '--count', `${carryFrom}..${tip}`]);
    carried = Number(list.stdout.trim()) || 0;
    const pick = await git(worktree, ['cherry-pick', '--keep-redundant-commits', `${carryFrom}..${tip}`]);
    if (!pick.ok) {
      // Back out completely: the old branch still holds everything, untouched.
      await git(worktree, ['cherry-pick', '--abort']);
      await git(worktree, ['switch', branch]);
      await git(worktree, ['branch', '-D', to]);
      return {
        kind: 'blocked',
        message: `PR #${prNumber} is ${why}, and the ${carried} commit(s) made on ${branch} after it do not apply cleanly to ${baseRef}; the task stays on ${branch}. Rebase them by hand, then continue again.`,
      };
    }
  }
  return { kind: 'reforked', from: branch, to, base: baseRef, why, ...(prNumber !== undefined && why !== 'contained' ? { prNumber } : {}), carried, ...(leftBehind ? { leftBehind: true as const } : {}) };
}

/** What the agent is told at the top of its continue prompt. */
export function reforkPromptNote(outcome: Extract<ReforkOutcome, { kind: 'reforked' }>): string {
  const ended = outcome.why === 'contained'
    ? `The earlier work on ${outcome.from} is already in ${outcome.base}.`
    : outcome.why === 'merged'
      ? `The earlier pull request #${outcome.prNumber} (branch ${outcome.from}) has been merged.`
      : `The earlier pull request #${outcome.prNumber} (branch ${outcome.from}) was closed without merging; its commits stay on ${outcome.from}.`;
  const carried = outcome.carried ? ` The ${outcome.carried} commit(s) made on ${outcome.from} after that pull request were carried over.` : '';
  const behind = outcome.leftBehind ? ` ${outcome.from} had diverged from the merged pull request, so its commits were not carried over; they stay on ${outcome.from} if any are still needed.` : '';
  return `Note from cezar: ${ended} This task is now on a fresh branch, ${outcome.to}, created from ${outcome.base}.${carried}${behind} `
    + `${outcome.from} is kept unchanged. Do not push to it or reuse its pull request; open a new pull request from ${outcome.to} if this work needs one.`;
}
