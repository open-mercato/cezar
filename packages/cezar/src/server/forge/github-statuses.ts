import {
  fetchGithubBranchPrs,
  fetchGithubRefStatus,
  fetchGithubReviewComments,
  forgetExactPrStatus,
  forgetRefStatus,
  readCachedGithubBranchPrs,
  readCachedPrEnds,
  readCachedPrStatus,
  readCachedRefStatuses,
  readExactPrStatus,
  replyToReviewComment,
  resolveGithubProjectRepo,
} from './github.ts';
import { fetchGithubReviewThreads } from './github-review-threads.ts';
import { findPostedReview } from './review-publish-result.ts';
import type { ForgeReviews, ForgeStatuses } from './types.ts';

/** The pull request states goals, question cards and the attention list read, through `gh`. */
export function createGithubStatuses(repoRoot: string): ForgeStatuses {
  return {
    kind: 'github',
    projectRepo: () => resolveGithubProjectRepo(repoRoot),
    refreshExact: (numbers, repo, opts) => fetchGithubRefStatus(repoRoot, { prs: numbers }, repo, opts?.checkedAfter, opts?.acceptAgeMs),
    exact: (pr) => readExactPrStatus(repoRoot, pr),
    forgetExact: (pr) => forgetExactPrStatus(repoRoot, pr),
    branchPrs: (branches) => fetchGithubBranchPrs(repoRoot, branches),
    cachedBranchPrs: (branch) => readCachedGithubBranchPrs(repoRoot, branch),
    cachedPr: (number) => readCachedPrStatus(repoRoot, number),
    cachedRefs: (numbers) => readCachedRefStatuses(repoRoot, numbers),
    cachedPrEnds: (numbers) => readCachedPrEnds(repoRoot, numbers),
    forgetRef: (number) => forgetRefStatus(repoRoot, number),
  };
}

export function createGithubReviews(repoRoot: string): ForgeReviews {
  return {
    kind: 'github',
    comments: (number, opts) => fetchGithubReviewComments(repoRoot, number, opts?.refresh, opts?.head),
    reply: (number, commentId, body) => replyToReviewComment(repoRoot, number, commentId, body),
    threads: (run, prUrl) => fetchGithubReviewThreads(repoRoot, run, prUrl),
    findPosted: (run, text, attempt) => findPostedReview(repoRoot, run, text, attempt),
  };
}
