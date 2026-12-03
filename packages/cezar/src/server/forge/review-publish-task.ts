import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  githubReviewPrRef, hasReviewDraftBody, parseReviewDraftEdits, parseReviewThreadSelection, previewItemIds, reviewPublishChoice, reviewPublishThreadsSchema, reviewRunPrPin,
  type GithubReviewThreads, type RunRecord,
} from '@open-mercato/cezar-contract';
import { ghEnv } from '../../core/gh-env.ts';
import { reviewPublishDir } from '../../runs/store.ts';
import { parsePrUrls } from '../../workflows/pr-checkout.ts';
import type { ApprovedReview, ReviewPostingOutcome } from '../../managers/review-publish-receipts.ts';
import { fetchGithubReviewThreads, reviewThreadTarget } from './github-review-threads.ts';
import { readPublishedReview } from './review-publish-result.ts';

type ForgeRequest = (host: string, method: 'GET' | 'POST', endpoint: string, body?: object) => Promise<string>;
type Receipt = ApprovedReview['receipt'];
type ReviewTask = { root: string; dataDir: string; run: RunRecord };
type Target = NonNullable<ReturnType<typeof githubReviewPrRef>>;
/** Complete local async work and return the synchronous authority fence for this write. */
type PrepareReviewWrite = () => Promise<(() => boolean) | undefined>;
const EVENTS = { approve: 'APPROVE', comment: 'COMMENT', 'request-changes': 'REQUEST_CHANGES' } as const;
const forgeReview = z.object({ id: z.number().int().positive() });
const pullRequest = z.object({ html_url: z.string(), state: z.literal('open'), head: z.object({ sha: z.string() }) });
const threadReadbackQuery = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on PullRequestReviewThread {
      id
      isResolved
      pullRequest { url headRefOid }
    }
  }
}`;
const threadReadbackSchema = z.object({
  data: z.object({ nodes: z.array(z.object({
    id: z.string(),
    isResolved: z.boolean(),
    pullRequest: z.object({ url: z.string(), headRefOid: z.string() }),
  }).nullable()) }),
});
const journalSchema = z.object({
  attemptId: z.uuid(),
  reviewUrl: z.string().optional(),
  pendingId: z.number().int().positive().optional(),
  reviewId: z.number().int().positive().optional(),
  threads: reviewPublishThreadsSchema.optional(),
});

type Journal = z.infer<typeof journalSchema>;

/** Publish a complete journal atomically. A failed stage write never leaves an empty claim. */
async function writeJournal(path: string, journal: Journal, claim = false) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(journal), { flag: 'wx', mode: 0o600 });
    if (claim) await link(temp, path);
    else await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

function reviewLink(receipt: Receipt, journal: Journal) {
  const id = journal.reviewId ?? journal.pendingId ?? (receipt.status === 'failed' ? receipt.forgeReviewId : undefined);
  return id && receipt.prUrl ? `${receipt.prUrl}#pullrequestreview-${id}` : journal.reviewUrl;
}

const fail = (error: string, retryable = true, forgeReviewId?: number): ReviewPostingOutcome => ({ error, retryable, ...(forgeReviewId ? { forgeReviewId } : {}) });

class ForgeRefusal extends Error {}
class ReviewPreflightRefusal extends Error {}

function forgeRequest(host: string, method: 'GET' | 'POST', endpoint: string, body?: object): Promise<string> {
  const args = ['api', '--include', '--method', method, '--hostname', host, endpoint, ...(body ? ['--input', '-'] : [])];
  return new Promise((resolve, reject) => {
    const child = execFile('gh', args, {
      env: { ...ghEnv(), GH_PROMPT_DISABLED: '1' },
      timeout: 15_000, maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      const response = /^HTTP\/[\d.]+ (\d{3})[^\n]*\r?\n[\s\S]*?\r?\n\r?\n/.exec(stdout);
      if (error) {
        const detail = stderr.trim().slice(0, 500) || error.message;
        // An HTTP refusal is different from losing the connection during submission. Require a
        // response status, never a guess based on a line of command or review text.
        if (response && ['400', '401', '403', '404', '422'].includes(response[1]!)) reject(new ForgeRefusal(detail));
        else reject(new Error(detail));
      } else {
        resolve(response ? stdout.slice(response[0].length) : stdout);
      }
    });
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(body ? JSON.stringify(body) : undefined);
  });
}

export function selectedReviewDraft({ receipt, answer, preview }: ApprovedReview) {
  const choice = reviewPublishChoice(answer);
  if (!choice || choice.action === 'discard' || choice.action !== receipt.action) throw new Error('The saved review choice is invalid.');
  const ids = previewItemIds(preview);
  const kept = new Set(choice.selection.kept);
  const edits = parseReviewDraftEdits(answer);
  if (!edits) throw new Error('The review contains invalid or conflicting edits.');
  const replacements = new Map(edits.map(({ id, body }) => [id, body]));
  if (kept.size !== receipt.commentCount || [...kept].some((id) => !ids.includes(id)) ||
      replacements.size !== edits.length || edits.some(({ id }) => !ids.includes(id))) {
    throw new Error('The approved comment IDs do not match the saved drafts.');
  }
  const comments = (preview.items ?? []).flatMap((item, index) => {
    const id = ids[index]!;
    if (!kept.has(id)) return [];
    if (!item.file || !item.line) throw new Error(`The selected draft ${id} is missing its diff location.`);
    return [{ path: item.file, line: item.line, side: item.side ?? 'RIGHT', body: replacements.get(id) ?? item.body }];
  });
  const body = choice.selection.body !== 'skip' && hasReviewDraftBody(preview) ? preview.body : undefined;
  if (choice.selection.body === 'keep' && !body) throw new Error('The selected summary is missing from the saved draft.');
  if (receipt.action !== 'approve' && !body && !comments.length) throw new Error('Select a summary or at least one comment to publish.');
  return { body, comments };
}

function journalPath(task: ReviewTask, receipt: Receipt) {
  const identity = createHash('sha256').update(JSON.stringify([receipt.prUrl?.toLowerCase(), receipt.headSha?.toLowerCase()])).digest('hex');
  return join(reviewPublishDir(task.dataDir, task.run.id), `${identity}.json`);
}

async function readJournal(path: string) {
  try {
    return journalSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return undefined;
  }
}

function recordedReviewUrls(run: RunRecord, number: number) {
  const recordedUrl = run.referencedPullRequestUrl ?? run.pullRequestUrl;
  return recordedUrl ? [recordedUrl] : [
    ...(run.prRefs ?? []).flatMap((ref) => ref.number === number && ref.url ? [ref.url] : []),
    ...parsePrUrls(run.task).filter((ref) => ref.number === number).map((ref) => ref.url),
  ];
}

function matchesReviewPublishPin(run: RunRecord, target: Target, headSha: string) {
  const pin = reviewRunPrPin(run);
  const known = new Set(recordedReviewUrls(run, target.number).map((url) => githubReviewPrRef(url)?.url.toLowerCase()));
  return !run.archived && pin?.number === target.number && pin.headSha.toLowerCase() === headSha.toLowerCase()
    && known.size === 1 && known.has(target.url.toLowerCase())
    && (!('repo' in pin) || typeof pin.repo !== 'string' || pin.repo.toLowerCase() === `${target.owner}/${target.repo}`.toLowerCase());
}

/** Both the resident and durable views must still agree with the accepted approval. */
export function matchesReviewPublishState(
  views: readonly (RunRecord | undefined)[], task: RunRecord, target: Target, headSha: string, requestId?: string,
): boolean {
  return views.length > 0 && views.every((run) => run?.id === task.id && run.createdAt === task.createdAt
    && matchesReviewPublishPin(run, target, headSha)
    && (requestId === undefined || run.asks?.some((ask) => ask.requestId === requestId && !ask.closed) === true));
}

export async function resolveReviewPublishTarget(task: ReviewTask, number: number, requestedUrl?: string): Promise<
  { target: Target; headSha: string } | { error: string }
> {
  const pin = reviewRunPrPin(task.run);
  if (!pin || !/^[a-f0-9]{40}$/i.test(pin.headSha) || pin.number !== number) {
    return { error: 'The review task has no matching reviewed commit. Refresh the review drafts.' };
  }
  const exact = await reviewThreadTarget(task.root, task.run, requestedUrl ?? recordedReviewUrls(task.run, number)[0]);
  if (!exact.available) return { error: exact.reason };
  if (!matchesReviewPublishPin(task.run, exact.target, pin.headSha)) {
    return { error: 'The review task is pinned to a different or ambiguous pull request.' };
  }
  return { target: exact.target, headSha: pin.headSha };
}

/** User-authorized continuation of the review task. Only the approved review and selected thread
 * resolutions can reach the forge. The drafting workflow never receives a write capability. */
export function createReviewPublishTask(request: ForgeRequest = forgeRequest, threads = fetchGithubReviewThreads) {
  const verify = (receipt: Receipt, url: string) =>
    readPublishedReview(receipt, url, (host, endpoint) => request(host, 'GET', endpoint), receipt.headSha);
  async function resolvedThreads(receipt: Receipt, ids: string[]): Promise<string[]> {
    const target = githubReviewPrRef(receipt.prUrl);
    const head = receipt.headSha?.toLowerCase();
    if (!target || !head) return [];
    // GraphQL carries this query in an HTTP POST. It reads only the approved node IDs.
    const raw = await request(target.host, 'POST', 'graphql', { query: threadReadbackQuery, variables: { ids } });
    const parsed = threadReadbackSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return ids.filter((id) => parsed.data.data.nodes.some((node) =>
      node?.id === id && node.isResolved && node.pullRequest.headRefOid.toLowerCase() === head
        && githubReviewPrRef(node.pullRequest.url)?.url.toLowerCase() === target.url.toLowerCase(),
    ));
  }

  async function reconcile(task: ReviewTask, receipt: Receipt): Promise<ReviewPostingOutcome | undefined> {
    const path = journalPath(task, receipt);
    const journal = await readJournal(path);
    if (journal?.attemptId !== receipt.attemptId) return undefined;
    const url = reviewLink(receipt, journal);
    const verified = url && await verify(receipt, url).catch(() => undefined);
    if (!verified) return undefined;
    if (journal.threads?.unconfirmed.length) {
      const confirmed: string[] = await resolvedThreads(receipt, journal.threads.unconfirmed).catch((): string[] => []);
      journal.threads.resolved.push(...confirmed);
      journal.threads.unconfirmed = journal.threads.unconfirmed.filter((id) => !confirmed.includes(id));
    }
    return { ...verified, ...(journal.threads ? { threads: journal.threads } : {}) };
  }

  return {
    reconcile,
    async run(task: ReviewTask, approved: ApprovedReview, prepareWrite: PrepareReviewWrite): Promise<ReviewPostingOutcome> {
      const { receipt, answer } = approved;
      if (process.env.CEZ_DRY_RUN === '1') return fail('Review publishing is unavailable in dry-run mode.');
      const resolved = await resolveReviewPublishTarget(task, receipt.prNumber, receipt.prUrl);
      if ('error' in resolved) return fail(resolved.error);
      const { target, headSha } = resolved;
      if (receipt.headSha?.toLowerCase() !== headSha.toLowerCase()) return fail('The reviewed commit changed after approval. Refresh the review drafts.');
      const endpoint = `repos/${target.owner}/${target.repo}/pulls/${target.number}`;
      const selection = parseReviewThreadSelection(answer);
      if (selection === null || (selection && (selection.report !== receipt.report
        || githubReviewPrRef(selection.prUrl)?.url.toLowerCase() !== target.url.toLowerCase()
        || selection.headSha.toLowerCase() !== headSha.toLowerCase()))) {
        return fail('The selected threads do not match the reviewed pull request and commit.');
      }
      async function writeApproved(path: string, body: object) {
        try {
          const stillApproved = await prepareWrite();
          if (!stillApproved) throw new Error('The exact review approval is no longer active.');
          const live = pullRequest.safeParse(JSON.parse(await request(target.host, 'GET', endpoint)));
          if (!live.success || githubReviewPrRef(live.data.html_url)?.url.toLowerCase() !== target.url.toLowerCase()
            || live.data.head.sha.toLowerCase() !== headSha.toLowerCase()) {
            throw new Error('The pull request is closed or its head changed. Refresh the review drafts.');
          }
          if (!stillApproved()) throw new Error('The exact review approval is no longer active.');
        } catch (error) {
          throw new ReviewPreflightRefusal(error instanceof Error ? error.message : 'The approved target could not be verified.');
        }
        // Keep the last synchronous check and dispatch in the same turn. GitHub accepts commit_id
        // on create. Pending submission and thread resolution have no expected-head condition.
        return request(target.host, 'POST', path, body);
      }
      let payload: ReturnType<typeof selectedReviewDraft>;
      try {
        payload = selectedReviewDraft(approved);
        if (selection) {
          const earlier = await threads(task.root, task.run, target.url);
          if (!eligibleThreads(earlier, target.url, selection.headSha, selection.ids)) return fail('The selected threads could not be verified.');
        }
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'The approved review could not be prepared.');
      }

      const path = journalPath(task, receipt);
      const journal: Journal = {
        attemptId: receipt.attemptId,
        ...(selection ? { threads: { resolved: [], unconfirmed: selection.ids } } : {}),
      };
      try {
        await mkdir(reviewPublishDir(task.dataDir, task.run.id), { recursive: true, mode: 0o700 });
        // Claim before the first write. All cockpit processes and copies of the card share this fence.
        await writeJournal(path, journal, true);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          return await reconcile(task, receipt) ?? fail('A review was already sent or is being sent for this task and commit. Check its receipt or GitHub.', false);
        }
        return fail('The review could not be reserved on disk.');
      }
      const save = () => writeJournal(path, journal);

      const event = EVENTS[receipt.action];
      const bodyless = !payload.body && event !== 'APPROVE';
      const reviewEndpoint = `${endpoint}/reviews`;
      try {
        const created = forgeReview.parse(JSON.parse(await writeApproved(reviewEndpoint, {
          commit_id: headSha,
          ...(payload.comments.length ? { comments: payload.comments } : {}),
          ...(payload.body ? { body: payload.body } : {}),
          ...(bodyless ? {} : { event }),
        })));
        if (bodyless) {
          journal.pendingId = created.id;
          await save();
          const submitted = forgeReview.parse(JSON.parse(await writeApproved(`${reviewEndpoint}/${created.id}/events`, { event })));
          if (submitted.id !== created.id) return fail('The submitted review ID differed from the pending review.', false, created.id);
          journal.reviewId = submitted.id;
        } else {
          journal.reviewId = created.id;
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'The forge did not return a review.';
        // An explicit refusal to create a review leaves nothing to duplicate. After creation
        // every failed step is reconciled by ID and never creates another pending review.
        if ((error instanceof ForgeRefusal || error instanceof ReviewPreflightRefusal) && journal.pendingId === undefined && journal.reviewId === undefined) {
          const released = await rm(path, { force: true }).then(() => true, () => false);
          return fail(detail, released);
        }
        return fail(journal.pendingId ? `Pending review ${journal.pendingId}. ${detail}` : detail, false, journal.pendingId ?? journal.reviewId);
      }

      // A failure saving an already-created review cannot justify another write. The returned
      // ID can still be checked in this attempt, even if persisting it failed.
      const saved = await save().then(() => true, () => false);
      const url = reviewLink(receipt, journal);
      const verified = url && await verify(receipt, url).catch(() => undefined);
      if (!verified) {
        const id = journal.reviewId ?? journal.pendingId;
        return fail(`GitHub has not confirmed review ${id}. Check its status before posting again.`, false, id);
      }
      if (selection && journal.threads && saved) {
        const outcome = journal.threads;
        const markResolved = async (id: string) => {
          outcome.resolved.push(id);
          outcome.unconfirmed = outcome.unconfirmed.filter((pending) => pending !== id);
          await save().catch(() => undefined);
        };
        try {
          for (const id of selection.ids) {
            const earlier = await threads(task.root, task.run, target.url);
            if (!eligibleThreads(earlier, target.url, selection.headSha, [id]) || !earlier.available) throw new Error('The selected thread changed.');
            if (earlier.threads.find((thread) => thread.id === id)?.resolved) {
              await markResolved(id);
              continue;
            }
            const response = z.object({ data: z.object({ resolveReviewThread: z.object({
              thread: z.object({ id: z.literal(id), isResolved: z.literal(true) }),
            }) }) }).safeParse(JSON.parse(await writeApproved('graphql', {
              query: 'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id isResolved } } }',
              variables: { id },
            })));
            if (!response.success) throw new Error('GitHub did not confirm a thread resolution.');
            await markResolved(id);
          }
        } catch {
          // A lost response leaves that exact thread unconfirmed. Reconcile never resolves again.
        }
      }
      return { ...verified, ...(journal.threads ? { threads: journal.threads } : {}) };
    },
  };
}

function threadsMatch(result: GithubReviewThreads, prUrl: string, head: string): result is Extract<GithubReviewThreads, { available: true }> {
  return result.available && result.headSha.toLowerCase() === head.toLowerCase()
    && githubReviewPrRef(result.prUrl)?.url.toLowerCase() === prUrl.toLowerCase();
}

function eligibleThreads(result: GithubReviewThreads, prUrl: string, head: string, ids: string[]) {
  return threadsMatch(result, prUrl, head) && ids.every((id) =>
    result.threads.some((thread) => thread.id === id && (thread.resolved || thread.canResolve)));
}
