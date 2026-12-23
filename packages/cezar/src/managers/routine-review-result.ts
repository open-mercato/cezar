import { join } from 'node:path';
import { promisify } from 'node:util';
import { githubReviewPrRef, reviewRunPrPin, routineResultSchema, type RoutineResult } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { ghCommand, ghEnv } from '../core/gh-env.ts';
import { execFile } from '../core/process-launch.ts';
import { readEventsTail } from '../runs/event-history.ts';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { reviewThreadTarget } from '../server/forge/github-review-threads.ts';

const exec = promisify(execFile);
const REVIEW_LINK = /https:\/\/[a-z\d.-]+\/[a-z\d_.-]+\/[a-z\d_.-]+\/pull\/[1-9]\d*#pullrequestreview-([1-9]\d*)\b/gi;
const postedReview = z.object({
  id: z.number().int().positive(),
  state: z.enum(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED']),
  commit_id: z.string().regex(/^[a-f0-9]{40}$/i),
  submitted_at: z.iso.datetime({ offset: true }),
  html_url: z.string(),
});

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

/** Record forge evidence from a settled routine task. Publishing and receipt delivery stay in their owners. */
export async function recordRoutineReviewResult(store: RunStore, run: RunRecord, requestedAt?: string): Promise<void> {
  if (process.env.CEZ_DRY_RUN === '1' || !run.finishedAt || !/^[\w-]+$/.test(run.id)) return;
  const pin = reviewRunPrPin(run);
  if (!pin) return;
  const since = [run.createdAt, run.startedAt, requestedAt]
    .filter((at): at is string => Boolean(at && Number.isFinite(Date.parse(at))))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  if (!since || run.asks?.some((ask) => ask.preview?.kind === 'review' && Date.parse(ask.askedAt) >= Date.parse(since)) ||
    run.routineResults?.some((result) => result.kind === 'review-posted' &&
    result.headSha.toLowerCase() === pin.headSha.toLowerCase() && Date.parse(result.at) >= Date.parse(since))) return;

  const dataDir = store.getDataDir();
  const { events } = await readEventsTail(join(dataDir, 'runs', `${run.id}.ndjson`), { afterSeq: 0, maxBytes: 512 * 1024 });
  const text = events.filter((event) => Date.parse(event.ts) >= Date.parse(since) && event.type === 'text' && typeof event.text === 'string')
    .map((event) => event.text).join('\n');
  if (text.matchAll(REVIEW_LINK).next().done) return;
  const root = join(dataDir, '..', '..');
  const target = await reviewThreadTarget(root, run);
  if (!target.available || target.target.number !== pin.number) return;
  const result = await verifyRoutineReviewResult(text, target.target, pin.headSha, since, run.finishedAt, async (host, endpoint) => {
    const { stdout } = await exec(...ghCommand(['api', '--method', 'GET', '--hostname', host, endpoint]), {
      cwd: root, env: { ...ghEnv(), GH_PROMPT_DISABLED: '1' }, timeout: 10_000, maxBuffer: 256 * 1024,
    });
    return stdout;
  });
  const current = store.getRun(run.id);
  if (!result || !current || current.finishedAt !== run.finishedAt || !['review', 'done'].includes(current.status) ||
    reviewRunPrPin(current)?.headSha.toLowerCase() !== pin.headSha.toLowerCase()) return;
  const previous = current.routineResults ?? [];
  if (previous.some((entry) => entry.kind === 'review-posted' && entry.url === result.url)) return;
  store.updateRun(run.id, { routineResults: [...previous, result] });
}
