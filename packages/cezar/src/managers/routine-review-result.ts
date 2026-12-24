import { join } from 'node:path';
import { reviewRunPrPin } from '@open-mercato/cezar-contract';
import { readEventsTail } from '../runs/event-history.ts';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { forgeReviews } from '../server/forge/index.ts';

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
  const result = await forgeReviews(join(dataDir, '..', '..')).findPosted(run, text, {
    number: pin.number, headSha: pin.headSha, since, finishedAt: run.finishedAt,
  });
  const current = store.getRun(run.id);
  if (!result || !current || current.finishedAt !== run.finishedAt || !['review', 'done'].includes(current.status) ||
    reviewRunPrPin(current)?.headSha.toLowerCase() !== pin.headSha.toLowerCase()) return;
  const previous = current.routineResults ?? [];
  if (previous.some((entry) => entry.kind === 'review-posted' && entry.url === result.url)) return;
  store.updateRun(run.id, { routineResults: [...previous, result] });
}
