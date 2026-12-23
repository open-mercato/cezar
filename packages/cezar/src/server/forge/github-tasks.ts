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
  ghTarget,
  peekPrHeadSha,
  resolvePrTarget,
  resolveRepoHandle,
  updatePr,
} from './github.ts';
import { changeHeadRef } from './closed.ts';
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
    prHeadRef: (number) => changeHeadRef('github', number),
  };
}

async function branchHasOpenPr(repoRoot: string, branch: string): Promise<boolean | null> {
  if (process.env.CEZ_DRY_RUN === '1' || !isSafeGitRef(branch)) return null;
  try {
    const target = await ghTarget(repoRoot, ['pr', 'list', '--head', branch, '--state', 'open', '--json', 'number', '--limit', '1']);
    const { stdout } = await exec('gh', target.args, {
      cwd: repoRoot, env: { ...ghEnv(), ...target.env }, timeout: 20_000,
    });
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed.length > 0 : null;
  } catch {
    return null;
  }
}
