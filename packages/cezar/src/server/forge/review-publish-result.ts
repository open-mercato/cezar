import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ReviewPublishReceipt } from '@open-mercato/cezar-contract';
import { ghEnv } from '../../core/gh-env.ts';
import { parsePrUrl } from '../../workflows/pr-checkout.ts';

const exec = promisify(execFile);
const review = z.object({
  id: z.number().int().positive(),
  state: z.string(),
  commit_id: z.string().optional(),
  submitted_at: z.iso.datetime({ offset: true }),
  html_url: z.string(),
});
const STATES = { approve: 'APPROVED', comment: 'COMMENTED', 'request-changes': 'CHANGES_REQUESTED' };
const REVIEW_LINK = /^https:\/\/[a-z\d.-]+\/[a-z\d_.-]+\/[a-z\d_.-]+\/pull\/[1-9]\d*#pullrequestreview-([1-9]\d*)$/i;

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
  expectedCommit?: string,
  allowTrialReadback = false,
): Promise<{ reviewUrl: string; submittedAt: string } | undefined> {
  if (process.env.CEZ_DRY_RUN === '1' && !allowTrialReadback) return undefined;
  const match = REVIEW_LINK.exec(url);
  const target = match ? parsePrUrl(url) : undefined;
  if (!target || target.number !== receipt.prNumber) return undefined;
  if (!receipt.prUrl || target.url.toLowerCase() !== receipt.prUrl.toLowerCase()) return undefined;
  const reviewId = match![1]!;
  const raw = await read(target.host, `repos/${target.owner}/${target.repo}/pulls/${target.number}/reviews/${reviewId}`);
  const result = review.safeParse(JSON.parse(raw));
  // GitHub timestamps have second precision. A stale link must never acknowledge a new approval.
  const earliest = Math.floor(Date.parse(receipt.startedAt) / 1000) * 1000;
  if (!result.success || String(result.data.id) !== reviewId || result.data.state !== STATES[receipt.action]
    || (expectedCommit !== undefined && result.data.commit_id?.toLowerCase() !== expectedCommit.toLowerCase())
    || Date.parse(result.data.submitted_at) < earliest || result.data.html_url.toLowerCase() !== url.toLowerCase()) return undefined;
  return { reviewUrl: result.data.html_url, submittedAt: result.data.submitted_at };
}

export async function verifyPublishedReview(...args: Parameters<typeof readPublishedReview>) {
  return (await readPublishedReview(...args))?.reviewUrl;
}
