import { promisify } from 'node:util';
import { z } from 'zod';
import { githubReviewPrRef, routineResultSchema, type ReviewPublishReceipt, type RoutineResult } from '@open-mercato/cezar-contract';
import { ghEnv } from '../../core/gh-env.ts';
import { execFile } from '../../core/process-launch.ts';
import { isKnownGithubHost } from '../../workspace/forge-setting.ts';
import type { RunRecord } from '../../runs/store.ts';
import { reviewThreadTarget } from './github-review-threads.ts';
import type { ReviewAttempt } from './types.ts';

const exec = promisify(execFile);
const review = z.object({
  id: z.number().int().positive(),
  state: z.string(),
  commit_id: z.string().optional(),
  submitted_at: z.iso.datetime({ offset: true }),
  html_url: z.string(),
});
const STATES = { approve: 'APPROVED', comment: 'COMMENTED', 'request-changes': 'CHANGES_REQUESTED' };
const REVIEW_LINK = /https:\/\/[a-z\d.-]+\/[a-z\d_.-]+\/[a-z\d_.-]+\/pull\/[1-9]\d*#pullrequestreview-([1-9]\d*)\b/gi;
const postedReview = z.object({
  id: z.number().int().positive(),
  state: z.enum(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED']),
  commit_id: z.string().regex(/^[a-f0-9]{40}$/i),
  submitted_at: z.iso.datetime({ offset: true }),
  html_url: z.string(),
});
const REVIEW_FRAGMENT = /^pullrequestreview-([1-9]\d*)$/i;

/** Verify the exact review reported by the posting turn. Never search for an approximate match. */
export async function readPublishedReview(
  receipt: Exclude<ReviewPublishReceipt, { status: 'discarded' }>,
  url: string,
  read: (host: string, endpoint: string) => Promise<string> = async (host, endpoint) => {
    const { stdout } = await exec('gh', ['api', '--method', 'GET', '--hostname', host, endpoint], {
      env: { ...ghEnv(), GH_PROMPT_DISABLED: '1' },
      timeout: 10_000,
      maxBuffer: 256 * 1024,
    });
    return stdout;
  },
  options: { expectedCommit?: string | undefined; allowTrialReadback?: boolean; createdReviewId?: number | undefined } = {},
): Promise<{ reviewUrl: string; submittedAt: string } | undefined> {
  if (process.env.CEZ_DRY_RUN === '1' && !options.allowTrialReadback) return undefined;
  const [prUrl, fragment, extra] = url.split('#');
  const target = githubReviewPrRef(prUrl);
  const match = fragment && REVIEW_FRAGMENT.exec(fragment);
  if (!target || !match || match[0] !== fragment || extra !== undefined || !isKnownGithubHost(target.host) || target.number !== receipt.prNumber) return undefined;
  const reviewId = match[1]!;
  if (!receipt.prUrl || target.url.toLowerCase() !== receipt.prUrl.toLowerCase()) return undefined;
  const raw = await read(target.host, `repos/${target.owner}/${target.repo}/pulls/${target.number}/reviews/${reviewId}`);
  const result = review.safeParse(JSON.parse(raw));
  if (!result.success || String(result.data.id) !== reviewId || result.data.state !== STATES[receipt.action]
    || (options.expectedCommit !== undefined && result.data.commit_id?.toLowerCase() !== options.expectedCommit.toLowerCase())
    || result.data.html_url.toLowerCase() !== url.toLowerCase()) return undefined;
  // A journaled ID from this attempt's creation response is stronger evidence than
  // comparing GitHub's clock with the cockpit's. An external link still needs freshness.
  const earliest = Math.floor(Date.parse(receipt.startedAt) / 1000) * 1000;
  if (result.data.id !== options.createdReviewId && Date.parse(result.data.submitted_at) < earliest) return undefined;
  return { reviewUrl: result.data.html_url, submittedAt: result.data.submitted_at };
}

export async function verifyPublishedReview(...args: Parameters<typeof readPublishedReview>) {
  return (await readPublishedReview(...args))?.reviewUrl;
}

type Evidence = Extract<RoutineResult, { kind: 'review-posted' }>;
type Target = NonNullable<ReturnType<typeof githubReviewPrRef>>;

/** One exact submitted review, checked against the PR, reviewed commit, and this attempt's time. */
export async function verifyRoutineReviewResult(
  text: string,
  pr: Target,
  headSha: string,
  since: string,
  finishedAt: string,
  read: (host: string, endpoint: string) => Promise<string>,
): Promise<Evidence | undefined> {
  const links = new Map([...text.matchAll(REVIEW_LINK)].flatMap(([url, id]) =>
    url!.split('#')[0]!.toLowerCase() === pr.url.toLowerCase() ? [[id!, url!] as const] : []));
  if (links.size !== 1) return undefined;
  const [id, url] = links.entries().next().value!;
  const raw = await read(pr.host, `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews/${id}`);
  const result = postedReview.safeParse(JSON.parse(raw));
  if (!result.success) return undefined;
  const review = result.data;
  const submitted = Date.parse(review.submitted_at);
  // GitHub timestamps have second precision.
  const earliest = Math.floor(Date.parse(since) / 1000) * 1000;
  if (String(review.id) !== id || review.html_url.toLowerCase() !== url.toLowerCase() ||
      review.commit_id.toLowerCase() !== headSha.toLowerCase() || !(submitted >= earliest && submitted <= Date.parse(finishedAt))) return undefined;
  const evidence = routineResultSchema.safeParse({ kind: 'review-posted', url: review.html_url, at: review.submitted_at, headSha });
  return evidence.success && evidence.data.kind === 'review-posted' ? evidence.data : undefined;
}

/** The review a routine task's own text links, read from GitHub once its PR is known. */
export async function findPostedReview(root: string, run: RunRecord, text: string, attempt: ReviewAttempt): Promise<Evidence | undefined> {
  if (text.matchAll(REVIEW_LINK).next().done) return undefined;
  const target = await reviewThreadTarget(root, run);
  if (!target.available || target.target.number !== attempt.number) return undefined;
  return verifyRoutineReviewResult(text, target.target, attempt.headSha, attempt.since, attempt.finishedAt, async (host, endpoint) => {
    const { stdout } = await exec('gh', ['api', '--method', 'GET', '--hostname', host, endpoint], {
      cwd: root, env: { ...ghEnv(), GH_PROMPT_DISABLED: '1' }, timeout: 10_000, maxBuffer: 256 * 1024,
    });
    return stdout;
  });
}
