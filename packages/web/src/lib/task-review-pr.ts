import type { ApiRun, GithubReviewCommentsData } from '@open-mercato/cezar-api-client'

import { prNumber } from './tasks-table'

/** The PR whose review comments may belong on this task's Changes diff. */
export interface TaskReviewPr {
  number: number
  /** Set for a PR the task only DECLARED (`CEZ:PR`): its comments count only when the PR's head
   *  branch is this one. A review task declares the PR it reviews the same way, and that PR's line
   *  numbers belong to a different diff. */
  requireHead?: string
}

/**
 * The PR the task opened (cezar recorded it), else the one it declared with `CEZ:PR` — the latter
 * only when the run has a branch to check it against. A PR it merely references is never one.
 */
export function taskReviewPr(run: Pick<ApiRun, 'pullRequestUrl' | 'markerRefs' | 'branch'>): TaskReviewPr | undefined {
  const created = run.pullRequestUrl ? Number(prNumber(run.pullRequestUrl)) : NaN
  if (Number.isInteger(created) && created > 0) return { number: created }
  const declared = run.markerRefs?.pr
  if (declared === undefined || !Number.isInteger(declared) || declared <= 0 || !run.branch) return undefined
  return { number: declared, requireHead: run.branch }
}

/** Does this answer belong on the task's diff? A declared PR needs GitHub to confirm its head. */
export function reviewCommentsBelong(pr: TaskReviewPr | undefined, data: GithubReviewCommentsData | undefined): boolean {
  if (!pr || !data) return false
  return pr.requireHead === undefined || data.headRef === pr.requireHead
}
