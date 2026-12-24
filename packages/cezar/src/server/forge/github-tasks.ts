import { promisify } from 'node:util';
import { execFile } from '../../core/process-launch.ts';
import { ghEnv } from '../../core/gh-env.ts';
import { isSafeGitRef } from '../../git-refs.ts';
import {
  commentOnIssue,
  commentOnPr,
  createDraftPr,
  fetchPrEndState,
  fetchPrHeadChecks,
  fetchPrHeadSha,
  fetchPrRoutingInfo,
  fetchPrWatchFingerprint,
  fetchPrWatchView,
  findBranchPr,
  peekPrHeadSha,
  resolvePrTarget,
  resolveRepoHandle,
  updatePr,
} from './github.ts';
import type { ForgeTasks } from './types.ts';

const exec = promisify(execFile);

/** What a task does with its pull request, through `gh`. */
export function createGithubTasks(repoRoot: string): ForgeTasks {
  return {
    kind: 'github',
    createPR: (input) => createDraftPr({ ...input, repoRoot }),
    updatePR: (pr, changes) => updatePr(repoRoot, pr, changes),
    comment: (kind, number, body) => (kind === 'pr' ? commentOnPr : commentOnIssue)(repoRoot, number, body),
    resolvePrTarget: (run) => resolvePrTarget(repoRoot, run),
    findBranchPr: (target) => findBranchPr(repoRoot, target),
    branchHasOpenPr: (branch) => branchHasOpenPr(repoRoot, branch),
    repoHandle: () => resolveRepoHandle(repoRoot),
    prEndState: (number) => fetchPrEndState(repoRoot, number),
    prHeadChecks: (number, sha) => fetchPrHeadChecks(repoRoot, number, sha),
    prWatchView: (number) => fetchPrWatchView(repoRoot, number),
    prWatchFingerprint: (number) => fetchPrWatchFingerprint(repoRoot, number),
    prRoutingInfo: (number) => fetchPrRoutingInfo(repoRoot, number),
    prHeadSha: (number) => fetchPrHeadSha(repoRoot, number),
    peekPrHeadSha: (number) => peekPrHeadSha(repoRoot, number),
    prHeadRef: (number) => `refs/pull/${number}/head`,
  };
}

async function branchHasOpenPr(repoRoot: string, branch: string): Promise<boolean | null> {
  if (process.env.CEZ_DRY_RUN === '1' || !isSafeGitRef(branch)) return null;
  try {
    const { stdout } = await exec('gh', ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--limit', '1'], {
      cwd: repoRoot, env: ghEnv(), timeout: 20_000,
    });
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed.length > 0 : null;
  } catch {
    return null;
  }
}
