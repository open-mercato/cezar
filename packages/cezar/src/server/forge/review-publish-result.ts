import { promisify } from 'node:util';
import { z } from 'zod';
import { githubReviewPrRef, type ReviewPublishReceipt } from '@open-mercato/cezar-contract';
import { ghCommand, ghEnv } from '../../core/gh-env.ts';
import { execFile } from '../../core/process-launch.ts';
import { isGithubHost } from '../../github-hosts.ts';

const exec = promisify(execFile);
const review = z.object({
  id: z.number().int().positive(),
  state: z.string(),
  commit_id: z.string().optional(),
  submitted_at: z.iso.datetime({ offset: true }),
  html_url: z.string(),
});
const STATES = { approve: 'APPROVED', comment: 'COMMENTED', 'request-changes': 'CHANGES_REQUESTED' };
const REVIEW_FRAGMENT = /^pullrequestreview-([1-9]\d*)$/i;

/** Verify the exact review reported by the posting turn. Never search for an approximate match. */
export async function readPublishedReview(
  receipt: Exclude<ReviewPublishReceipt, { status: 'discarded' }>,
  url: string,
  read: (host: string, endpoint: string) => Promise<string> = async (host, endpoint) => {
    const { stdout } = await exec(...ghCommand(['api', '--method', 'GET', '--hostname', host, endpoint]), {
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
  if (!target || !match || match[0] !== fragment || extra !== undefined || !isGithubHost(target.host) || target.number !== receipt.prNumber) return undefined;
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
