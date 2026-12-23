import { createHash, randomUUID } from 'node:crypto';
import { access, link, mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  githubReviewPrRef, hasReviewDraftBody, parseReviewDraftEdits, parseReviewThreadSelection, previewItemIds, reviewPublishChoice, staleCommentsMessage, reviewPublishThreadsSchema, reviewRunPrPin,
  type GithubReviewThreads, type ReviewPublishFailure, type RunRecord,
} from '@open-mercato/cezar-contract';
import { ghCommand, ghEnv } from '../../core/gh-env.ts';
import { execFile } from '../../core/process-launch.ts';
import { reviewPublishDir } from '../../runs/store.ts';
import { isGithubHost } from '../../github-hosts.ts';
import { parseRemote } from '../../git-remotes.ts';
import { isReviewRun } from '../../managers/existing-work.ts';
import { parsePrUrls, prRemoteMatch } from '../../workflows/pr-checkout.ts';
import type { ApprovedReview, ReviewBinding, ReviewPostingOutcome, ReviewTargetHint } from '../../managers/review-publish-receipts.ts';
import { fetchGithubReviewThreads, reviewThreadTarget } from './github-review-threads.ts';
import { fetchPrFilePages, GH_PR_DIFF_FILE_CAP } from './github.ts';
import { readPublishedReview } from './review-publish-result.ts';

type ForgeRequest = (host: string, method: 'GET' | 'POST', endpoint: string, body?: object) => Promise<string>;
type Receipt = ApprovedReview['receipt'];
type Failed = Extract<Receipt, { status: 'failed' }>;
export type ReviewPublishProject = { root: string; dataDir: string; projectId?: string; run?: RunRecord };
type ReviewTask = ReviewPublishProject & { run: RunRecord };
type Target = NonNullable<ReturnType<typeof githubReviewPrRef>>;
/** Complete local async work and return the synchronous authority fence for this write. */
export type PrepareReviewWrite = () => Promise<(() => boolean) | undefined>;
const EVENTS = { approve: 'APPROVE', comment: 'COMMENT', 'request-changes': 'REQUEST_CHANGES' } as const;
const forgeReview = z.object({ id: z.number().int().positive() });
const forgeErrorBody = z.object({
  message: z.string(),
  errors: z.array(z.union([z.string(), z.object({ message: z.string().optional() })])).optional().catch(undefined),
});
const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const pullRequest = z.object({
  html_url: z.string(), state: z.enum(['open', 'closed']), merged: z.boolean().optional(),
  head: z.object({ sha }), base: z.object({ sha }).optional(),
});
// GitHub's per-review comment list leaves line and side null; the single-comment read carries them.
const publishedComments = z.array(z.object({
  id: z.number().optional(), path: z.string(), original_line: z.number().nullish(), side: z.enum(['LEFT', 'RIGHT']).nullish(), body: z.string(),
}));
const publishedReviewComment = z.object({
  pull_request_review_id: z.number(), path: z.string(), original_line: z.number(), side: z.enum(['LEFT', 'RIGHT']), body: z.string(),
});
const publishedComment = z.object({ id: z.number(), html_url: z.string(), body: z.string(), created_at: z.iso.datetime({ offset: true }) });
const landedCommentSchema = publishedComment.extend({ user: z.object({ login: z.string() }).nullish() });
const landedReviewSchema = z.object({
  id: z.number().int().positive(), state: z.string(), commit_id: z.string().nullish(),
  submitted_at: z.iso.datetime({ offset: true }).nullish(), user: z.object({ login: z.string() }).nullish(),
});
const LANDED_RECHECK_MS = 10 * 60_000;
/**
 * A claim this young with nothing written yet may belong to a copy still posting: it outlasts one
 * attempt's longest write (two rate-limit waits of up to 2 min each, plus request timeouts).
 */
const CLAIM_BUSY_MS = 10 * 60_000;
const CLAIM_CLOCK_SLACK_MS = 60_000;
const CLAIM_BUSY = 'Another copy of this review is posting to this commit right now. Nothing more was sent. Wait a few seconds, then post again.';
const NOT_POSTED = 'Nothing was posted: an earlier try on this commit never reached GitHub.';
const REDONE = 'This review was replaced by a re-review of the new changes. Nothing was posted.';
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
  commentId: z.number().int().positive().optional(),
  content: z.string().optional(),
  kind: z.enum(['comment', 'redo']).optional(),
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

function forgeReason(error: unknown) {
  if (error instanceof ReviewPreflightRefusal) return error.message;
  if (rateLimit(error)) return 'GitHub is rate limiting requests. Try again shortly.';
  if (error instanceof ReviewForgeNetworkError) return 'GitHub did not answer. Check your connection.';
  if (error instanceof ReviewForgeHttpError) {
    if (error.forgeReason) return error.forgeReason;
    if (error.status === 401) return 'GitHub refused access. Check your GitHub CLI credentials.';
    if (error.status === 403) return 'GitHub refused access. Check the cockpit’s GitHub permissions.';
    if (error.status === 404 || error.status === 410) return 'GitHub could not find this pull request or review. Check access on GitHub.';
    if (error.status === 422) return 'GitHub rejected this review. Check the pull request and the selected comments.';
    if (error.status >= 500) return 'GitHub is temporarily unavailable.';
  }
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'Install GitHub CLI on this cockpit, then try again.';
  return 'GitHub could not complete the request.';
}

const fail = (error: string, failure: ReviewPublishFailure = 'refused', retryable = true) => ({ error, failure, retryable });
export class ReviewForgeHttpError extends Error {
  constructor(
    message: string, readonly status: number, readonly retryAfterMs?: number,
    readonly secondaryLimit = false, readonly forgeReason?: string,
  ) { super(message); }
}
export class ReviewForgeNetworkError extends Error {}
class ReviewPreflightRefusal extends Error {
  constructor(message: string, readonly failure: ReviewPublishFailure = 'unverified') { super(message); }
}
/** Selected comments that no longer resolve: the whole review stays unposted (task f3f1cd0b). */
class StaleCommentsRefusal extends ReviewPreflightRefusal {
  constructor(readonly stale: string[], readonly headMoved: boolean) {
    super(staleCommentsMessage(stale, headMoved), 'refused');
  }
}

export { staleCommentsMessage };

/**
 * `file:line` of each comment the diff does not resolve on its side. A file GitHub sent without a
 * patch (too large, binary) is unknown, and so is one missing from a capped list: GitHub's 422 decides those.
 */
export function unresolvedReviewComments(
  comments: readonly { path: string; line: number; side: 'LEFT' | 'RIGHT'; startLine?: number | undefined }[],
  patches: ReadonlyMap<string, string | undefined>,
  complete = true,
): string[] {
  return comments.filter(({ path, line, side, startLine }) => {
    if (!patches.has(path)) return complete;
    const patch = patches.get(path);
    if (patch === undefined) return false;
    return !hasPatchLine(patch, line, side) || (startLine !== undefined && !hasPatchLine(patch, startLine, side));
  }).map(({ path, line }) => `${path}:${line}`);
}

export type ReviseDraft = { id?: string | undefined; file?: string | undefined; line?: number | undefined; body: string };

/** Revise (item-c419f8): a quick re-review of only the diff since the reviewed head, re-asked on the same card. */
export function reviseStaleCommentsRequest({ prUrl, headSha, fromHeadSha, staleComments, cardId, drafts, workflowAsks }: {
  prUrl: string; headSha: string; fromHeadSha?: string | undefined; staleComments?: readonly string[] | undefined;
  cardId?: string | undefined; drafts?: readonly ReviseDraft[] | undefined;
  /** A new review task's objective: every step reads it, so it never mentions asking; the judge asks on its own. */
  workflowAsks?: true;
}) {
  const range = fromHeadSha && fromHeadSha.toLowerCase() !== headSha.toLowerCase();
  return [
    `Revise your review of ${prUrl} for the new changes, now at ${headSha}.`,
    range
      ? `This is a quick re-review of only the diff since the reviewed head: \`git diff ${fromHeadSha}..${headSha}\` in the refreshed pull request checkout. Do not redo the whole review.`
      : 'The drafts were written against an earlier commit. Use the refreshed pull request checkout and recheck them against the current diff only. Do not redo the whole review.',
    ...(staleComments?.length ? [`These selected comments no longer match the pull request diff, so nothing was posted: ${staleComments.join(', ')}.`] : []),
    ...(drafts?.length ? ['The card\'s current drafts:', ...drafts.map((draft) => `- ${draft.id ? `[${draft.id}] ` : ''}${draft.file ? `${draft.file}${draft.line ? `:${draft.line}` : ''}: ` : ''}${draft.body.replace(/\s+/g, ' ').slice(0, 240)}`)] : []),
    'Keep each comment that still applies, with its draft id. Move or edit one whose code changed, drop one the changes made obsolete, and add new comments only for problems in the new changes. Update the review body to match.',
    ...(workflowAsks ? [
      'Each reviewer reports findings only. The final verdict step writes the draft comments.',
      'Keep the review read-only. Do not post anything to GitHub.',
    ] : []),
  ].concat(workflowAsks ? [] : [
    `Then ask again on the SAME card id${cardId ? ` "${cardId}"` : ''}: end your reply with ONE line, outside any code block, of exactly this shape:`,
    ...reviewAskShape(prUrl, headSha, cardId),
  ]).join('\n');
}

function reviewAskShape(prUrl: string, headSha: string, cardId: string | undefined) {
  return [
    `CEZ:ASK ${JSON.stringify({
      ...(cardId ? { id: cardId } : {}),
      questions: [{ header: 'Review', question: `Post the revised review of ${prUrl}?`, multiSelect: false,
        options: [{ label: 'Post selected', description: 'Post the checked comments and body.' }, { label: 'Don’t post', description: 'Keep the drafts local.' }] }],
      preview: { kind: 'review', prUrl, reviewHeadSha: headSha, summary: '<one line>', recommendation: { state: 'comment', reason: '<why>' },
        body: '<review body>', items: [{ id: '<draft id>', file: '<path>', line: 1, side: 'RIGHT', body: '<comment>' }] },
    })}`,
    'Fill in the placeholders, pick the recommendation state (comment, approve or request-changes), and list every comment you keep or add in "items".',
    'Keep the review read-only. Do not post anything to GitHub.',
  ];
}

/** A Revise review that finished without asking: one turn to put its verdict's drafts on the card (item-c419f8). */
export function reviewDraftsAskRequest({ prUrl, headSha, cardId }: { prUrl: string; headSha: string; cardId?: string | undefined }) {
  return [
    `Put the draft comments from your verdict on ${prUrl} on the review card now. Do not review again.`,
    'End your reply with ONE line, outside any code block, of exactly this shape:',
    ...reviewAskShape(prUrl, headSha, cardId),
  ].join('\n');
}

const LINE_UNRESOLVED = /could not be resolved|pull_request_review_thread\.(?:line|start_line|path|position)|\bposition\b.*\binvalid\b/i;

function rateLimit(error: unknown): error is ReviewForgeHttpError {
  return error instanceof ReviewForgeHttpError
    && (error.status === 429 || (error.status === 403 && (error.retryAfterMs !== undefined || error.secondaryLimit)));
}

function refusedWrite(error: unknown) {
  return error instanceof ReviewForgeHttpError && [400, 401, 403, 404, 405, 410, 422, 429].includes(error.status);
}

function withForgeRetry(sleep: (ms: number) => Promise<unknown>) {
  return async <T>(run: () => Promise<T>, read = false): Promise<T> => {
    for (let retries = 0; ; retries++) {
      try {
        return await run();
      } catch (error) {
        const limited = rateLimit(error);
        const transient = limited || (read && (error instanceof ReviewForgeNetworkError
          || (error instanceof ReviewForgeHttpError && error.status >= 500)));
        const backoff = 250 * 2 ** retries;
        const wait = limited ? Math.max(error.retryAfterMs ?? 60_000 * 2 ** retries, backoff) : backoff;
        if (!transient || retries >= 2 || wait > 120_000) throw error;
        await sleep(wait);
      }
    }
  };
}

function retryAfter(headers: string) {
  const provided = /^retry-after:[ \t]*(.+)\r?$/im.exec(headers)?.[1]?.trim();
  const reset = /^x-ratelimit-remaining:[ \t]*0\s*$/im.test(headers)
    ? Number(/^x-ratelimit-reset:[ \t]*(\d+)/im.exec(headers)?.[1]) * 1000 : NaN;
  const retryAt = provided && /^\d+$/.test(provided) ? Date.now() + Number(provided) * 1000 : Date.parse(provided ?? '');
  const later = Math.max(Number.isFinite(retryAt) ? retryAt : 0, Number.isFinite(reset) ? reset : 0);
  return later ? Math.max(later - Date.now(), 0) : undefined;
}

function forgeRequest(host: string, method: 'GET' | 'POST', endpoint: string, body?: object): Promise<string> {
  const args = ['api', '--include', '--method', method, '--hostname', host, endpoint, ...(body ? ['--input', '-'] : [])];
  return new Promise((resolve, reject) => {
    const child = execFile(...ghCommand(args), {
      env: { ...ghEnv(), GH_PROMPT_DISABLED: '1' },
      timeout: 15_000, maxBuffer: 2 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      const response = /^HTTP\/[\d.]+ (\d{3})[^\n]*\r?\n[\s\S]*?\r?\n\r?\n/.exec(stdout);
      if (error) {
        const detail = stderr.trim().slice(0, 500) || error.message;
        if (response && Number(response[1]) >= 400) {
          const status = Number(response[1]);
          const body = stdout.slice(response[0].length);
          let reason: string | undefined;
          try {
            const parsed = forgeErrorBody.safeParse(JSON.parse(body));
            if (parsed.success) {
              const { message, errors } = parsed.data;
              const details = [message, ...(errors ?? []).map((item) => typeof item === 'string' ? item : item.message)];
              reason = [...new Set(details.filter(Boolean))].join(' ').replace(/\s+/g, ' ').trim().slice(0, 500) || undefined;
            }
          } catch {
            // A non-JSON proxy response still has a useful status.
          }
          reject(new ReviewForgeHttpError(detail, status, retryAfter(response[0]),
            status === 403 && /secondary rate limit/i.test(body), reason));
        } else if (/gh auth login|authentication required|set the GH_TOKEN environment variable/i.test(detail)) {
          reject(new ReviewForgeHttpError('GitHub sign-in is required.', 401));
        } else if (error.killed || /dial tcp|connection (?:reset|refused)|(?:unexpected )?EOF|timeout|no such host|network is unreachable/i.test(detail)) {
          reject(new ReviewForgeNetworkError(detail));
        } else reject(error);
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
  if (!choice || choice.action === 'discard' || choice.action !== receipt.action) throw new Error('The saved selection is invalid. Open the latest card.');
  const ids = previewItemIds(preview);
  const kept = new Set(choice.selection.kept);
  const edits = parseReviewDraftEdits(answer);
  if (!edits) throw new Error('The review contains invalid or conflicting edits.');
  const replacements = new Map(edits.map(({ id, body }) => [id, body]));
  if (kept.size !== receipt.commentCount || [...kept].some((id) => !ids.includes(id)) ||
      replacements.size !== edits.length || edits.some(({ id }) => !ids.includes(id))) {
    throw new Error('The selected comments changed. Open the latest card.');
  }
  const comments = (preview.items ?? []).flatMap((item, index) => {
    const id = ids[index]!;
    if (!kept.has(id)) return [];
    if (!item.file || !item.line) throw new Error('A selected comment is missing its diff location. Edit the selection.');
    return [{ path: item.file, line: item.line, side: item.side ?? 'RIGHT', body: replacements.get(id) ?? item.body }];
  });
  const body = choice.selection.body !== 'skip' && hasReviewDraftBody(preview) ? preview.body : undefined;
  if (choice.selection.body === 'keep' && !body) throw new Error('The selected summary is missing from the saved draft.');
  if (receipt.action !== 'approve' && !body && !comments.length) throw new Error('Select a summary or at least one comment to publish.');
  return { body, comments };
}

type Draft = ReturnType<typeof selectedReviewDraft>;
type LivePullRequest = z.infer<typeof pullRequest>;

function prState(live: LivePullRequest) {
  if (live.merged === true) return 'merged';
  if (live.state === 'open') return 'open';
  if (live.merged === false) return 'closed';
  throw new ReviewPreflightRefusal('GitHub did not confirm whether the pull request was merged.');
}

function bodyWithComments(body: string | undefined, comments: Draft['comments']) {
  return [body, ...comments.map((comment) => `On ${comment.path}:${comment.line} (outdated)\n\n${comment.body}`)]
    .filter((text) => text !== undefined).join('\n\n');
}

function digest(content: unknown) {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function reviewDigest(body: string | undefined, comments: Draft['comments']) {
  return digest([body ?? '', comments.map(({ path, line, side, body }) => JSON.stringify([path, line, side, body])).sort()]);
}

function journalDirectory(project: ReviewPublishProject, receipt: Receipt) {
  if (receipt.projectId || project.projectId) return join(project.dataDir, 'runs', '.review-publish');
  return project.run ? reviewPublishDir(project.dataDir, project.run.id) : undefined;
}

function journalFilename(receipt: Receipt) {
  const identity = createHash('sha256').update(JSON.stringify([receipt.prUrl?.toLowerCase(), receipt.headSha?.toLowerCase()])).digest('hex');
  return `${identity}.json`;
}

function journalPath(project: ReviewPublishProject, receipt: Receipt) {
  const directory = journalDirectory(project, receipt);
  return directory && join(directory, journalFilename(receipt));
}

/** The path of a pre-project-scoped claim for this PR and commit, if one exists. */
async function hasLegacyClaim(project: ReviewPublishProject, receipt: Receipt): Promise<string | undefined> {
  if (!receipt.projectId && !project.projectId) return undefined;
  const runs = join(project.dataDir, 'runs');
  const directories = await readdir(runs, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const name = journalFilename(receipt);
  // Journals from before project-scoped claims still block a duplicate for this PR and commit.
  for (const directory of directories) {
    if (!directory.isDirectory() || directory.name === '.review-publish' || !directory.name.endsWith('.review-publish')) continue;
    const path = join(runs, directory.name, name);
    try {
      await access(path);
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}

async function readJournal(path: string) {
  try {
    return journalSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch {
    return undefined;
  }
}

function recordedReviewUrls(run: RunRecord, number?: number) {
  const checkoutUrl = run.workflow === 'review-pr' ? run.graphState?.outputs?.checkout?.reviewedPrUrl : undefined;
  const recordedUrl = (typeof checkoutUrl === 'string' ? checkoutUrl : undefined) ?? run.referencedPullRequestUrl ?? run.pullRequestUrl;
  return recordedUrl ? [recordedUrl] : [
    ...(run.prRefs ?? []).flatMap((ref) => (number === undefined || ref.number === number) && ref.url ? [ref.url] : []),
    ...parsePrUrls(run.task).filter((ref) => number === undefined || ref.number === number).map((ref) => ref.url),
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
  views: readonly (RunRecord | undefined)[], task: RunRecord, target: Target, headSha: string, requestId?: string, legacy = false,
): boolean {
  const identity = (run: RunRecord) => JSON.stringify([run.prNumber, reviewRunPrPin(run), recordedReviewUrls(run, target.number)]);
  const ask = (run: RunRecord) => {
    const row = run.asks?.find((row) => row.requestId === requestId && !row.closed);
    return row && JSON.parse(JSON.stringify(row));
  };
  const expected = ask(task);
  return views.length > 0 && views.every((run) => run?.id === task.id && run.createdAt === task.createdAt
    && (legacy ? !run.archived && identity(run) === identity(task) : matchesReviewPublishPin(run, target, headSha))
    && (requestId === undefined || (ask(run) !== undefined && (!expected || isDeepStrictEqual(ask(run), expected)))));
}

/** Review tasks of this PR at any head and in any state, newest first: Revise continues one (item-c419f8). */
export function reviewRunsForPr(runs: readonly RunRecord[], target: Target) {
  return runs.filter((run) => isReviewRun(run) && !run.archived
    && recordedReviewUrls(run, target.number).some((url) => githubReviewPrRef(url)?.url.toLowerCase() === target.url.toLowerCase()))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export function matchingReviewers(runs: readonly RunRecord[], target: Target, headSha: string) {
  return runs.filter((run) => isReviewRun(run) && run.status !== 'failed' && run.status !== 'cancelled'
    && matchesReviewPublishPin(run, target, headSha))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

/** Routing only: the project holds this PR's repo, an SSH host alias included. Publishing never asks (item-2d27cf). */
export async function hasReviewPublishRemote(root: string, target: Target): Promise<boolean> {
  return isGithubHost(target.host) && !!await prRemoteMatch(root, target);
}

/** A numeric card identifies a repository only when all configured GitHub remotes agree. */
export async function reviewRemoteTargets(root: string, number: number): Promise<Target[]> {
  const urls = await new Promise<string[]>((resolve) => {
    execFile('git', ['config', '--get-regexp', '^remote\\..*\\.url$'], { cwd: root, timeout: 5000 }, (error, stdout) => {
      resolve(error ? [] : stdout.trim().split('\n').map((line) => line.replace(/^\S+\s+/, '')));
    });
  });
  const targets = new Map<string, Target>();
  for (const url of urls) {
    const remote = parseRemote(url);
    if (!remote || !isGithubHost(remote.host)) continue;
    const target = githubReviewPrRef(`https://${remote.host}/${remote.owner}/${remote.repo}/pull/${number}`);
    if (target) targets.set(target.url.toLowerCase(), target);
  }
  return [...targets.values()];
}

export async function resolveReviewPublishTarget(task: ReviewTask, number?: number, requestedUrl?: string): Promise<
  { target: Target; headSha?: string } | { error: string }
> {
  const { run } = task;
  if (run.archived) return { error: 'The review task is archived.' };
  const pin = reviewRunPrPin(run);
  const knownNumber = pin?.number ?? run.prNumber;
  const known = recordedReviewUrls(run, knownNumber ?? number).map(githubReviewPrRef);
  const requested = githubReviewPrRef(requestedUrl);
  let target = requested ?? known[0];
  if ((requestedUrl && !requested) || known.some((ref) => !ref || ref.url.toLowerCase() !== target?.url.toLowerCase())
    || (number !== undefined && knownNumber !== undefined && number !== knownNumber)) {
    return { error: 'The review card and task identify different or ambiguous pull requests.' };
  }
  if (!target && (knownNumber ?? number)) {
    const candidates = await reviewRemoteTargets(task.root, (knownNumber ?? number)!);
    if (candidates.length > 1) return { error: 'The review task’s pull request number matches more than one GitHub repository.' };
    target = candidates[0];
  }
  if (!target) return { error: 'The review task does not identify a GitHub pull request.' };
  if (target.number !== (knownNumber ?? target.number) || target.number !== (number ?? target.number)) {
    return { error: 'The review card and task identify different pull requests.' };
  }
  // The PR's own owner/repo addresses every gh call; the task's project remote is not consulted (item-2d27cf).
  if (!pin) return isGithubHost(target.host) ? { target } : { error: 'The review’s pull request is not on GitHub.' };
  const exact = await reviewThreadTarget(task.root, run, target.url);
  if (!exact.available) return { error: exact.reason };
  if (!sha.safeParse(pin.headSha).success || !matchesReviewPublishPin(run, exact.target, pin.headSha)) {
    return { error: 'The review task is pinned to a different or ambiguous pull request.' };
  }
  return { target: exact.target, headSha: pin.headSha };
}

/** User-authorized continuation of the review task. Only the approved review and selected thread
 * resolutions can reach the forge. The drafting workflow never receives a write capability. */
export function createReviewPublishTask(
  request: ForgeRequest = forgeRequest, threads = fetchGithubReviewThreads, sleep: (ms: number) => Promise<unknown> = delay,
  allowTrialPublish = () => false,
) {
  // The local trial permits an explicit publication and its readback. A dry-run
  // fixture still stays offline, and redoing a review still follows dry-run mode.
  const publishingDisabled = () => process.env.CEZ_DRY_RUN === '1' && !allowTrialPublish();
  const retry = withForgeRetry(sleep);
  function pullEndpoint(target: Target) {
    return `repos/${target.owner}/${target.repo}/pulls/${target.number}`;
  }

  async function livePullRequest(target: Target) {
    const live = pullRequest.safeParse(JSON.parse(await retry(() => request(target.host, 'GET', pullEndpoint(target)), true)));
    if (!live.success || githubReviewPrRef(live.data.html_url)?.url.toLowerCase() !== target.url.toLowerCase()) {
      throw new ReviewPreflightRefusal('GitHub did not verify the exact pull request.');
    }
    return live.data;
  }

  const reviewFile = z.object({ filename: z.string(), patch: z.string().optional() });
  /** Selected comments the current PR diff does not resolve. An unreadable diff leaves GitHub's own 422 to decide. */
  async function staleLocations(target: Target, comments: Draft['comments'], strict: boolean) {
    let files: z.infer<typeof reviewFile>[];
    try {
      files = z.array(reviewFile).parse(await fetchPrFilePages((page) => retry(() => request(target.host, 'GET',
        `${pullEndpoint(target)}/files?per_page=100&page=${page}`), true)));
    } catch (error) {
      if (strict) throw error;
      return undefined;
    }
    return unresolvedReviewComments(comments, new Map(files.map(({ filename, patch }) => [filename, patch])), files.length < GH_PR_DIFF_FILE_CAP);
  }

  async function verify(receipt: Receipt, journal: Journal) {
    const target = githubReviewPrRef(receipt.prUrl);
    if (!target || publishingDisabled()) return undefined;
    const read = (host: string, endpoint: string) => retry(() => request(host, 'GET', endpoint), true);
    if (journal.kind === 'comment' && receipt.publication === 'pr-comment') {
      const id = journal.commentId ?? (receipt.status === 'failed' ? receipt.forgeCommentId : undefined);
      if (!id || !journal.content) return undefined;
      const result = publishedComment.parse(JSON.parse(await read(target.host, `repos/${target.owner}/${target.repo}/issues/comments/${id}`)));
      const earliest = Math.floor(Date.parse(receipt.startedAt) / 1000) * 1000;
      const link = `${target.url}#issuecomment-${id}`;
      if (result.id !== id || result.html_url.toLowerCase() !== link.toLowerCase()
        || (id !== journal.commentId && Date.parse(result.created_at) < earliest) || digest(result.body) !== journal.content) return undefined;
      return { reviewUrl: result.html_url, submittedAt: result.created_at };
    }
    if (journal.kind || receipt.publication) return undefined;
    const url = reviewLink(receipt, journal);
    if (!url) return undefined;
    let body: string | undefined;
    const createdReviewId = journal.reviewId ?? journal.pendingId;
    const verified = await readPublishedReview(receipt, url, async (host, endpoint) => {
      const raw = await read(host, endpoint);
      if (journal.content) body = z.object({ body: z.string().nullish() }).parse(JSON.parse(raw)).body ?? undefined;
      return raw;
    }, { expectedCommit: receipt.headSha, allowTrialReadback: allowTrialPublish(), createdReviewId });
    if (!verified || !journal.content) return verified;
    const id = createdReviewId ?? (receipt.status === 'failed' ? receipt.forgeReviewId : undefined);
    if (!id) return undefined;
    const comments: Draft['comments'] = [];
    const endpoint = `${pullEndpoint(target)}/reviews/${id}/comments?per_page=100`;
    for (let page = 1; page <= 10; page++) {
      const entries = publishedComments.parse(JSON.parse(await read(target.host, page === 1 ? endpoint : `${endpoint}&page=${page}`)));
      for (const entry of entries) {
        const full = entry.original_line != null && entry.side ? entry : entry.id === undefined ? undefined
          : publishedReviewComment.parse(JSON.parse(await read(target.host, `repos/${target.owner}/${target.repo}/pulls/comments/${entry.id}`)));
        if (!full || full.original_line == null || !full.side || ('pull_request_review_id' in full && full.pull_request_review_id !== id)) return undefined;
        comments.push({ path: full.path, line: full.original_line, side: full.side, body: full.body });
      }
      if (entries.length < 100) return reviewDigest(body, comments) === journal.content ? verified : undefined;
    }
    return undefined;
  }

  async function resolvedThreads(receipt: Receipt, ids: string[]): Promise<string[]> {
    const target = githubReviewPrRef(receipt.prUrl);
    const head = receipt.headSha?.toLowerCase();
    if (!target || !head) return [];
    // GraphQL carries this query in an HTTP POST. It reads only the approved node IDs.
    const raw = await retry(() => request(target.host, 'POST', 'graphql', { query: threadReadbackQuery, variables: { ids } }), true);
    const parsed = threadReadbackSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return ids.filter((id) => parsed.data.data.nodes.some((node) =>
      node?.id === id && node.isResolved && node.pullRequest.headRefOid.toLowerCase() === head
        && githubReviewPrRef(node.pullRequest.url)?.url.toLowerCase() === target.url.toLowerCase(),
    ));
  }

  // A failed post GitHub may have accepted anyway: the user's own review at that head settles it.
  // Logins and misses are cached so a chat read does not ask GitHub again (item-e188be).
  const logins = new Map<string, Promise<string | undefined>>();
  type Landed = { reviewUrl: string; submittedAt?: string };
  const landedChecks = new Map<string, { at: number; result: Promise<{ found?: Landed; failed?: true }> }>();
  function viewer(host: string) {
    let login = logins.get(host);
    if (!login) {
      login = retry(() => request(host, 'GET', 'user'), true)
        .then((raw) => z.object({ login: z.string().min(1) }).parse(JSON.parse(raw)).login)
        .catch(() => { logins.delete(host); return undefined; });
      logins.set(host, login);
    }
    return login;
  }
  function landedReview(receipt: Receipt, strict = false): Promise<Landed | undefined> {
    return landedSearch(receipt, strict).then((answer) => answer.found);
  }
  /** A failed search is `failed`, never a miss: only a GitHub answer proves no review landed. */
  function landedSearch(receipt: Receipt, strict = false): Promise<{ found?: Landed; failed?: true }> {
    const target = githubReviewPrRef(receipt.prUrl);
    if (receipt.status !== 'failed' || receipt.retryable || receipt.publication || !receipt.headSha || !target
      || (receipt.failure !== 'ambiguous' && receipt.forgeReviewId === undefined) || publishingDisabled()) {
      return Promise.resolve({});
    }
    const cached = strict ? undefined : landedChecks.get(receipt.attemptId);
    if (cached && Date.now() - cached.at < LANDED_RECHECK_MS) return cached.result;
    const head = receipt.headSha.toLowerCase();
    const earliest = Math.floor(Date.parse(receipt.startedAt) / 1000) * 1000;
    const search = (async () => {
      const login = await viewer(target.host);
      if (!login) throw new ReviewForgeNetworkError('GitHub did not name the signed-in account.');
      const found: z.infer<typeof landedReviewSchema>[] = [];
      for (let page = 1; page <= 3; page++) {
        const entries = z.array(landedReviewSchema).parse(JSON.parse(await retry(() => request(target.host, 'GET',
          `${pullEndpoint(target)}/reviews?per_page=100&page=${page}`), true)));
        found.push(...entries.filter((review) => review.user?.login.toLowerCase() === login.toLowerCase()
          && review.commit_id?.toLowerCase() === head && review.state !== 'PENDING' && review.submitted_at
          && Date.parse(review.submitted_at) >= earliest));
        if (entries.length < 100) break;
      }
      const review = found.find((entry) => entry.id === receipt.forgeReviewId) ?? found[0];
      return review ? { found: { reviewUrl: `${target.url}#pullrequestreview-${review.id}`, ...(review.submitted_at ? { submittedAt: review.submitted_at } : {}) } } : {};
    })();
    if (strict) return search;
    const result = search.catch(() => ({ failed: true as const }));
    landedChecks.set(receipt.attemptId, { at: Date.now(), result });
    return result;
  }

  async function reconcile(project: ReviewPublishProject, receipt: Receipt): Promise<ReviewPostingOutcome | undefined> {
    const path = journalPath(project, receipt);
    let journal = path ? await readJournal(path) : undefined;
    if (journal?.attemptId !== receipt.attemptId && !receipt.projectId && project.run) {
      const legacy = join(reviewPublishDir(project.dataDir, project.run.id), journalFilename(receipt));
      if (legacy !== path) journal = await readJournal(legacy);
    }
    if (journal?.attemptId !== receipt.attemptId) {
      const landed = await landedSearch(receipt);
      // A search GitHub did not answer keeps the card uncertain rather than offering Post again.
      return landed.found ?? (landed.failed ? undefined : neverWritten(project, receipt));
    }
    const verified = await verify(receipt, journal).catch(() => undefined);
    if (!verified) return landedReview(receipt);
    if (journal.threads?.unconfirmed.length && journal.kind !== 'comment') {
      const confirmed: string[] = await resolvedThreads(receipt, journal.threads.unconfirmed).catch((): string[] => []);
      journal.threads.resolved.push(...confirmed);
      journal.threads.unconfirmed = journal.threads.unconfirmed.filter((id) => !confirmed.includes(id));
    }
    return { ...verified, ...(journal.threads ? { threads: journal.threads } : {}) };
  }

  /**
   * What an earlier attempt's claim on this PR and commit stands for (item-99a08a): the same review
   * GitHub shows, one still being written, or one that never reached GitHub and no longer blocks.
   */
  async function priorClaim(receipt: Receipt, path: string, content: string | undefined): Promise<
    { claim: 'posted'; outcome: { reviewUrl: string; submittedAt?: string } } | { claim: 'busy' | 'free' | 'pending' | 'redone' } | { claim: 'unknown'; reason: string }
  > {
    const [journal, age] = await Promise.all([
      readJournal(path),
      stat(path).then((info) => Date.now() - info.mtimeMs, () => undefined),
    ]);
    if (age === undefined) return { claim: 'free' };
    if (!journal) return { claim: 'free' };
    // A re-review continuing on a new head keeps this fence: the old review must not post, nor the task continue twice.
    if (journal.kind === 'redo') return { claim: 'redone' };
    const written = journal.reviewId ?? journal.pendingId ?? journal.commentId;
    const sameKind = (journal.kind === 'comment') === (receipt.publication === 'pr-comment');
    if (!written) {
      if (age < CLAIM_BUSY_MS) return { claim: 'busy' };
      // A different review or comment's claim: what it left on GitHub never makes this one posted.
      if (!sameKind || (journal.content && content && journal.content !== content)) return { claim: 'free' };
      // A write that died before its answer was saved: the user's own post since the claim settles it.
      const since = new Date(Date.now() - age - CLAIM_CLOCK_SLACK_MS).toISOString();
      try {
        const found = receipt.publication ? await landedComment(receipt, since, journal.content)
          : await landedReview({ ...receipt, status: 'failed', error: '', retryable: false, failure: 'ambiguous', startedAt: since }, true);
        return found ? { claim: 'posted', outcome: found } : { claim: 'free' };
      } catch (error) {
        return { claim: 'unknown', reason: forgeReason(error) };
      }
    }
    // A different review or comment already settled on this commit; it does not make this one posted.
    if (!sameKind || (journal.content && content && journal.content !== content)) return { claim: 'free' };
    try {
      const verified = await verify({ ...receipt, status: 'failed', error: '', retryable: false, startedAt: new Date(0).toISOString() }, journal);
      if (verified) return { claim: 'posted', outcome: verified };
      const target = githubReviewPrRef(receipt.prUrl);
      if (!target) return { claim: 'unknown', reason: 'The pull request address could not be read.' };
      // Readback can fail on a post GitHub still has (edited, dismissed, many comments): that one is posted, never repeated.
      if (journal.commentId) {
        const left = publishedComment.parse(JSON.parse(await retry(() => request(target.host, 'GET',
          `repos/${target.owner}/${target.repo}/issues/comments/${journal.commentId}`), true)));
        return { claim: 'posted', outcome: { reviewUrl: left.html_url, submittedAt: left.created_at } };
      }
      const id = journal.reviewId ?? journal.pendingId;
      const left = landedReviewSchema.parse(JSON.parse(await retry(() => request(target.host, 'GET',
        `${pullEndpoint(target)}/reviews/${id}`), true)));
      // GitHub keeps one pending review per author: a second one could never be created.
      if (left.state === 'PENDING') return { claim: 'pending' };
      return { claim: 'posted', outcome: { reviewUrl: `${target.url}#pullrequestreview-${id}`, ...(left.submitted_at ? { submittedAt: left.submitted_at } : {}) } };
    } catch (error) {
      if (error instanceof ReviewForgeHttpError && [404, 410].includes(error.status)) return { claim: 'free' };
      return { claim: 'unknown', reason: forgeReason(error) };
    }
  }

  /**
   * An uncertain failure whose attempt left no claim never wrote to GitHub: every write follows the claim.
   * Such a card, like one an earlier try's claim blocked, can post again (item-99a08a).
   */
  async function neverWritten(project: ReviewPublishProject, receipt: Receipt): Promise<ReviewPostingOutcome | undefined> {
    const target = githubReviewPrRef(receipt.prUrl);
    if (receipt.status !== 'failed' || receipt.retryable || (receipt.failure !== undefined && receipt.failure !== 'ambiguous')
      || receipt.forgeReviewId !== undefined || receipt.forgeCommentId !== undefined || !target || !receipt.headSha || publishingDisabled()) {
      return undefined;
    }
    const live = await livePullRequest(target).catch(() => undefined);
    const state = live ? prState(live) : undefined;
    if (state === 'merged') return fail('The pull request was merged. Nothing was posted from this card.', 'merged', false);
    if (state === 'closed' && !receipt.publication) return fail('The pull request is closed. Nothing was posted.', 'closed');
    if (live && state === 'open' && live.head.sha.toLowerCase() !== receipt.headSha.toLowerCase()) {
      return {
        ...fail('The pull request has new commits since this review. Nothing was posted. Re-review the new changes, or post this review on the commit it was written for.', 'moved'),
        ...(project.run || receipt.report || receipt.reviewer ? { redoHeadSha: live.head.sha } : {}),
      };
    }
    return fail(NOT_POSTED, 'transient');
  }

  /** Claim this PR and commit, settling an earlier attempt's claim first. Answers the outcome when this attempt must not write. */
  async function takeClaim(
    project: ReviewPublishProject, receipt: Receipt, directory: string, path: string, journal: Journal, content: string | undefined,
  ): Promise<ReviewPostingOutcome | undefined> {
    for (let round = 0; ; round++) {
      const legacy = await hasLegacyClaim(project, receipt);
      if (!legacy) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        try {
          await writeJournal(path, journal, true);
          return undefined;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      const held = legacy ?? path;
      if (round) return fail(CLAIM_BUSY, 'transient');
      const read = await readJournal(held);
      // This attempt's own claim: it may have written, so only a readback settles it.
      if (read?.attemptId === receipt.attemptId) {
        return await reconcile(project, receipt) ?? fail('GitHub has not confirmed this attempt yet. Check status in a minute.', 'ambiguous', false);
      }
      const prior = await priorClaim(receipt, held, content);
      if (prior.claim === 'posted') return prior.outcome;
      if (prior.claim === 'busy') return fail(CLAIM_BUSY, 'transient');
      if (prior.claim === 'redone') return fail(REDONE);
      if (prior.claim === 'pending') {
        return fail('An earlier try left a pending review on this pull request. Submit or delete it on GitHub, then post again.', 'transient');
      }
      if (prior.claim === 'unknown') {
        return fail(`Could not check GitHub for an earlier try on this commit: ${prior.reason} Nothing was posted. Try again.`, 'transient');
      }
      if (!await releaseClaim(held, read)) {
        return fail('The cockpit could not clear an earlier try on this commit. Check disk access and try again.', 'transient');
      }
    }
  }

  /** The viewer's own pull request comment with this content, created since the claim. */
  async function landedComment(receipt: Receipt, since: string, content: string | undefined): Promise<Landed | undefined> {
    const target = githubReviewPrRef(receipt.prUrl);
    if (!target || !content) throw new ReviewForgeNetworkError('The earlier comment could not be identified.');
    const login = await viewer(target.host);
    if (!login) throw new ReviewForgeNetworkError('GitHub did not name the signed-in account.');
    const endpoint = `repos/${target.owner}/${target.repo}/issues/${target.number}/comments?since=${encodeURIComponent(since)}&per_page=100`;
    for (let page = 1; page <= 3; page++) {
      const entries = z.array(landedCommentSchema).parse(JSON.parse(await retry(() => request(target.host, 'GET', `${endpoint}&page=${page}`), true)));
      const found = entries.find((entry) => entry.user?.login.toLowerCase() === login.toLowerCase()
        && Date.parse(entry.created_at) >= Date.parse(since) && digest(entry.body) === content);
      if (found) return { reviewUrl: found.html_url, submittedAt: found.created_at };
      if (entries.length < 100) return undefined;
    }
    throw new ReviewForgeNetworkError('Too many comments to check.');
  }

  /**
   * Drop a claim only while it is still the one that was read. The rename is atomic, so of two copies
   * releasing the same claim only one moves it, and a fresh claim moved by mistake is put back.
   */
  async function releaseClaim(path: string, read: Journal | undefined) {
    const moved = `${path}.${randomUUID()}.release`;
    try {
      await rename(path, moved);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
    const taken = await readJournal(moved);
    try {
      if (taken && read && taken.attemptId !== read.attemptId) {
        await link(moved, path).catch(() => undefined);
        return false;
      }
      return true;
    } finally {
      await rm(moved, { force: true }).catch(() => undefined);
    }
  }

  async function bindLiveHead(target: Target): Promise<{ headSha: string; liveHead: true } | { error: string }> {
    if (publishingDisabled()) return { error: 'Review publishing is unavailable in dry-run mode.' };
    try {
      const live = await livePullRequest(target);
      return { headSha: live.head.sha, liveHead: true };
    } catch (error) {
      return { error: forgeReason(error) };
    }
  }

  return {
    bindLiveHead,
    /** Whether this process's own GitHub credentials can read the exact pull request (the hosted fallback).
     * Write permission is left to GitHub: its refusal reaches the card like any other forge error. */
    async canRead(url: string | undefined): Promise<boolean> {
      const target = githubReviewPrRef(url);
      if (!target || publishingDisabled()) return false;
      try {
        await livePullRequest(target);
        return true;
      } catch {
        return false;
      }
    },
    async bindTask(task: ReviewTask, hint: ReviewTargetHint): Promise<ReviewBinding | { error: string }> {
      const resolved = await resolveReviewPublishTarget(task, hint.number, hint.url);
      if ('error' in resolved) return resolved;
      const pinned = resolved.headSha ?? hint.headSha;
      const binding = pinned ? { headSha: pinned } : await bindLiveHead(resolved.target);
      return 'error' in binding ? binding : { ...binding, prUrl: resolved.target.url, projectId: task.projectId };
    },
    reconcile,
    async redo(
      task: ReviewTask, receipt: Failed, prepareWrite: PrepareReviewWrite,
      continueTask: (head: { prUrl: string; headSha: string; fromHeadSha?: string; staleComments?: string[] }) => { error: string } | undefined,
    ): Promise<{ headSha: string } | { error: string }> {
      if (process.env.CEZ_DRY_RUN === '1') return { error: 'Review continuation is unavailable in dry-run mode.' };
      // The live read below verifies the new head; a project-path failure never recorded one (item-c419f8).
      if (!receipt.retryable) return { error: 'This review can no longer be revised. Open the latest card.' };
      const resolved = await resolveReviewPublishTarget(task, receipt.prNumber, receipt.prUrl);
      if ('error' in resolved) return resolved;
      const { target } = resolved;
      // The reviewed head: the task's own pin, else the commit the card was approved at.
      const headSha = resolved.headSha ?? receipt.headSha;
      if (!headSha || !receipt.headSha) return { error: 'The reviewed commit is unknown. Start a new review of the pull request.' };
      const path = journalPath(task, receipt)!;
      const directory = journalDirectory(task, receipt)!;
      const journal: Journal = { attemptId: receipt.attemptId, kind: 'redo' };
      let claimed = false;
      let continuing = false;
      // A revise at the same head must not keep this commit's claim, or the revised drafts could never post.
      let sameHead = false;
      try {
        const stillApproved = await prepareWrite();
        if (!stillApproved) return { error: 'This review approval expired. Open the latest card.' };
        // Revise again after a failed revision: this attempt's own redo claim is already held.
        const own = await readJournal(path);
        const held = own?.kind === 'redo' && own.attemptId === receipt.attemptId ? undefined
          : await takeClaim(task, receipt, directory, path, journal, undefined);
        if (held) return { error: 'reviewUrl' in held ? 'This review is already on GitHub for this commit. Check status to show it.' : held.error };
        claimed = true;
        const live = await livePullRequest(target);
        // Comments that no longer resolve are revised at the current head, moved or not.
        const revise = (receipt.staleComments?.length ?? 0) > 0;
        if (prState(live) !== 'open') return { error: `The pull request is ${prState(live)}; there is nothing to revise.` };
        if (!revise && live.head.sha.toLowerCase() === headSha.toLowerCase()) return { error: 'GitHub shows no new commit since the review.' };
        if (!stillApproved()) return { error: 'This review approval expired. Open the latest card.' };
        sameHead = live.head.sha.toLowerCase() === receipt.headSha.toLowerCase();
        continuing = true;
        const result = continueTask({
          prUrl: target.url, headSha: live.head.sha,
          ...(headSha.toLowerCase() !== live.head.sha.toLowerCase() ? { fromHeadSha: headSha } : {}),
          ...(revise ? { staleComments: receipt.staleComments! } : {}),
        });
        if (result) {
          continuing = false;
          return result;
        }
        return { headSha: live.head.sha };
      } catch (error) {
        return { error: forgeReason(error) };
      } finally {
        if (claimed && (!continuing || sameHead)) await rm(path, { force: true }).catch(() => undefined);
      }
    },
    async run(project: ReviewPublishProject, approved: ApprovedReview, prepareWrite: PrepareReviewWrite): Promise<ReviewPostingOutcome> {
      const { receipt, answer } = approved;
      if (publishingDisabled()) return fail('Review publishing is unavailable in dry-run mode.');
      const target = githubReviewPrRef(receipt.prUrl);
      const headSha = receipt.headSha;
      if (!target || target.number !== receipt.prNumber || !headSha || !sha.safeParse(headSha).success) {
        return fail('The review’s GitHub pull request or commit could not be verified.');
      }
      const { run } = project;
      if (run) {
        const resolved = await resolveReviewPublishTarget({ ...project, run }, receipt.prNumber, target.url);
        if ('error' in resolved) return fail(resolved.error);
        if (resolved.headSha && resolved.headSha.toLowerCase() !== headSha.toLowerCase()) {
          return fail('The reviewed commit changed.');
        }
      } else if (!receipt.projectId || !isGithubHost(target.host)) {
        return fail('The review’s GitHub pull request could not be verified.');
      }
      const endpoint = pullEndpoint(target);
      const selection = parseReviewThreadSelection(answer);
      if (selection === null || (selection && (!run || selection.report !== receipt.report
        || githubReviewPrRef(selection.prUrl)?.url.toLowerCase() !== target.url.toLowerCase()
        || selection.headSha.toLowerCase() !== headSha.toLowerCase()))) {
        return fail('The selected threads do not match the reviewed pull request and commit.');
      }
      let payload: Draft;
      try {
        payload = selectedReviewDraft(approved);
      } catch (error) {
        return fail(error instanceof Error ? error.message : 'The approved review could not be prepared.');
      }

      const asComment = receipt.publication === 'pr-comment';
      // A card the project path posts still names its review task, which a redo continues (item-c419f8).
      const redoable = Boolean(run || receipt.report || receipt.reviewer);
      const plainBody = bodyWithComments(payload.body, payload.comments);
      if (asComment && !plainBody.trim()) return fail('Select text before posting a pull request comment.');
      const path = journalPath(project, receipt)!;
      const directory = journalDirectory(project, receipt)!;
      const journal: Journal = {
        attemptId: receipt.attemptId,
        ...(asComment ? { kind: 'comment' as const, content: digest(plainBody) } : {}),
        ...(selection ? { threads: { resolved: [], unconfirmed: selection.ids } } : {}),
      };
      try {
        // Claim before the first write. All cockpit processes and copies of the card share this fence.
        const held = await takeClaim(project, receipt, directory, path, journal,
          asComment ? digest(plainBody) : reviewDigest(payload.body, payload.comments));
        if (held) return held;
      } catch {
        return fail('The cockpit could not save a posting receipt. Check disk access and try again.');
      }
      const save = () => writeJournal(path, journal);
      let live: LivePullRequest | undefined;
      const moved = (pr: LivePullRequest) => pr.head.sha.toLowerCase() !== headSha.toLowerCase();

      const preflight = async (build: (pr: LivePullRequest) => Promise<{ path: string; body: object }>, sameHead = false) => {
        try {
          live = undefined;
          const stillApproved = await prepareWrite();
          if (!stillApproved) throw new ReviewPreflightRefusal('This review approval expired. Open the latest card.', 'refused');
          const pr = await livePullRequest(target);
          live = pr;
          const state = prState(pr);
          if (state === 'merged') throw new ReviewPreflightRefusal('The pull request was merged.', 'merged');
          if (state === 'closed' && !asComment) throw new ReviewPreflightRefusal('The pull request is closed.', 'closed');
          if (state !== 'closed' && asComment) throw new ReviewPreflightRefusal('The pull request reopened. Approve a review for the open pull request.', 'refused');
          if (approved.requireCurrentHead && moved(pr)) throw new ReviewPreflightRefusal('The pull request changed while your computer was offline.', 'moved');
          if (receipt.liveHead && moved(pr)) throw new ReviewPreflightRefusal('The pull request head changed after approval. Check the current diff before posting again.', 'moved');
          if (sameHead && moved(pr)) throw new ReviewPreflightRefusal('The head changed before the selected thread could be resolved.', 'moved');
          return { write: await build(pr), stillApproved };
        } catch (error) {
          if (error instanceof ReviewPreflightRefusal) throw error;
          const failure = rateLimit(error) || error instanceof ReviewForgeNetworkError
            || (error instanceof ReviewForgeHttpError && error.status >= 500) ? 'transient' : 'unverified';
          throw new ReviewPreflightRefusal(forgeReason(error), failure);
        }
      };

      const writeApproved = (build: Parameters<typeof preflight>[0], sameHead = false) => {
        return retry(async () => {
          const { write, stillApproved } = await preflight(build, sameHead);
          // Keep the last synchronous authority check and dispatch in the same turn.
          if (!stillApproved()) throw new ReviewPreflightRefusal('This review approval expired. Open the latest card.', 'refused');
          // Refresh the claim's age before each write, so a rate-limited try never reads as abandoned.
          const now = new Date();
          await utimes(path, now, now).catch(() => undefined);
          return request(target.host, 'POST', write.path, write.body);
        });
      };

      const event = EVENTS[receipt.action];
      const reviewEndpoint = `${endpoint}/reviews`;
      try {
        if (asComment) {
          const commentPath = `repos/${target.owner}/${target.repo}/issues/${target.number}/comments`;
          const created = forgeReview.parse(JSON.parse(await writeApproved(async () => ({ path: commentPath, body: { body: plainBody } }))));
          journal.commentId = created.id;
        } else {
          let bodyless = false;
          const created = forgeReview.parse(JSON.parse(await writeApproved(async (pr) => {
            if (selection && run && !moved(pr)) {
              const earlier = await threads(project.root, run, target.url);
              if (!eligibleThreads(earlier, target.url, selection.headSha, selection.ids)) {
                throw new ReviewPreflightRefusal('The selected threads could not be verified.', 'refused');
              }
            }
            const content = receipt.projectId || project.projectId || moved(pr) ? reviewDigest(payload.body, payload.comments) : undefined;
            if (content !== journal.content) {
              if (content) journal.content = content;
              else delete journal.content;
              await save();
            }
            const stale = payload.comments.length ? await staleLocations(target, payload.comments, receipt.liveHead === true) : undefined;
            if (stale?.length) throw new StaleCommentsRefusal(stale, moved(pr));
            const checkLocations = stale !== undefined;
            if (moved(pr) || selection || checkLocations) {
              live = await livePullRequest(target);
              const state = prState(live);
              if (state === 'closed') throw new ReviewPreflightRefusal('The pull request is closed.', 'closed');
              if (state === 'merged') throw new ReviewPreflightRefusal('The pull request was merged.', 'merged');
              if (pr.head.sha !== live.head.sha || pr.base?.sha !== live.base?.sha) {
                throw new ReviewPreflightRefusal('The pull request changed while preparing the reviewed diff.', 'moved');
              }
            }
            bodyless = !payload.body && event !== 'APPROVE';
            return { path: reviewEndpoint, body: {
              commit_id: headSha,
              ...(payload.comments.length ? { comments: payload.comments } : {}),
              ...(payload.body ? { body: payload.body } : {}),
              ...(bodyless ? {} : { event }),
            } };
          })));
          if (bodyless) {
            journal.pendingId = created.id;
            await save();
            const submitted = forgeReview.parse(JSON.parse(await writeApproved(async () => ({
              path: `${reviewEndpoint}/${created.id}/events`, body: { event },
            }))));
            if (submitted.id !== created.id) return { ...fail('The submitted review ID differed from the pending review.', 'ambiguous', false), forgeReviewId: created.id };
            journal.reviewId = submitted.id;
          } else {
            journal.reviewId = created.id;
          }
        }
      } catch (error) {
        const detail = forgeReason(error);
        // Only a proved preflight failure or explicit HTTP refusal can release a fresh claim.
        // An unknown write result or a known pending review is always readback-only.
        if ((error instanceof ReviewPreflightRefusal || refusedWrite(error)) && !journal.pendingId && !journal.reviewId && !journal.commentId) {
          const released = await releaseClaim(path, journal);
          if (!released) return fail(detail, 'ambiguous', false);
          let failure = error instanceof ReviewPreflightRefusal ? error.failure : rateLimit(error) ? 'transient' : 'refused';
          if (error instanceof ReviewForgeHttpError && [404, 410, 422].includes(error.status)) {
            live = await livePullRequest(target).catch(() => undefined);
            if (live) {
              if (live.merged === true) failure = 'merged';
              else if (!asComment && live.state === 'closed' && live.merged === false) failure = 'closed';
              else if (live.state === 'open' && moved(live)) failure = 'moved';
            }
          }
          // GitHub names no comment in its 422, so every selected location is a suspect.
          const unresolved = error instanceof StaleCommentsRefusal ? error.stale
            : error instanceof ReviewForgeHttpError && error.status === 422 && !asComment && payload.comments.length
              && LINE_UNRESOLVED.test(`${error.forgeReason ?? ''} ${error.message}`)
              ? payload.comments.map(({ path, line }) => `${path}:${line}`) : undefined;
          if (unresolved && failure !== 'closed' && failure !== 'merged') {
            const headMoved = live ? moved(live) : false;
            const message = error instanceof StaleCommentsRefusal ? detail
              : `GitHub could not resolve the line of a selected comment (one of ${unresolved.join(', ')}).${headMoved ? ' The pull request changed since this review.' : ''} Nothing was posted.`;
            return {
              ...fail(message, failure),
              staleComments: unresolved,
              ...(headMoved ? { headMoved: true as const } : {}),
              ...(error instanceof StaleCommentsRefusal ? {} : { staleUnsure: true as const }),
              ...(redoable && live?.state === 'open' ? { redoHeadSha: live.head.sha } : {}),
            };
          }
          return {
            ...fail(failure === 'closed' ? 'The pull request is closed.' : failure === 'merged' ? 'The pull request was merged.' : detail, failure, failure !== 'merged'),
            ...(redoable && ['moved', 'unverified', 'transient'].includes(failure) && live?.state === 'open' && moved(live) ? { redoHeadSha: live.head.sha } : {}),
            ...(failure === 'closed' && !asComment && plainBody.trim() ? { canPostComment: true } : {}),
          };
        }
        const reviewId = journal.pendingId ?? journal.reviewId;
        const failure = error instanceof ReviewPreflightRefusal ? error.failure : rateLimit(error) ? 'transient' : 'ambiguous';
        return {
          ...fail(journal.pendingId ? `Pending review ${journal.pendingId}. ${detail}` : detail, failure, false),
          ...(reviewId ? { forgeReviewId: reviewId } : {}),
          ...(journal.commentId ? { forgeCommentId: journal.commentId } : {}),
        };
      }

      // A failure saving an already-created result cannot justify another write. The returned
      // ID can still be checked in this attempt, even if persisting it failed.
      const saved = await save().then(() => true, () => false);
      const verified = await verify(receipt, journal).catch(() => undefined);
      if (!verified) {
        const id = journal.commentId ?? journal.reviewId ?? journal.pendingId;
        return {
          ...fail(`GitHub has not confirmed ${asComment ? 'comment' : 'review'} ${id}. Check its status before posting again.`, 'ambiguous', false),
          ...(journal.commentId ? { forgeCommentId: journal.commentId } : id ? { forgeReviewId: id } : {}),
        };
      }
      if (!asComment && selection && run && journal.threads && saved) {
        const outcome = journal.threads;
        const markResolved = async (id: string) => {
          outcome.resolved.push(id);
          outcome.unconfirmed = outcome.unconfirmed.filter((pending) => pending !== id);
          await save().catch(() => undefined);
        };
        try {
          for (const id of selection.ids) {
            let alreadyResolved = false;
            const response = await writeApproved(async () => {
              const earlier = await threads(project.root, run, target.url);
              if (!eligibleThreads(earlier, target.url, selection.headSha, [id]) || !earlier.available) throw new Error('The selected thread changed.');
              if (earlier.threads.find((thread) => thread.id === id)?.resolved) {
                alreadyResolved = true;
                throw new ReviewPreflightRefusal('The selected thread is already resolved.');
              }
              const current = await livePullRequest(target);
              if (prState(current) !== 'open' || moved(current)) throw new ReviewPreflightRefusal('The selected thread changed.');
              return { path: 'graphql', body: {
                query: 'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id isResolved } } }',
                variables: { id },
              } };
            }, true).catch((error: unknown) => {
              if (alreadyResolved) return undefined;
              throw error;
            });
            if (response !== undefined) {
              z.object({ data: z.object({ resolveReviewThread: z.object({
                thread: z.object({ id: z.literal(id), isResolved: z.literal(true) }),
              }) }) }).parse(JSON.parse(response));
            }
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

function hasPatchLine(patch: string | undefined, line: number, side: 'LEFT' | 'RIGHT') {
  let left = 0;
  let right = 0;
  for (const row of patch?.split('\n') ?? []) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (header) {
      left = Number(header[1]);
      right = Number(header[2]);
    } else {
      const marker = row[0];
      if ((marker === ' ' || marker === '-') && left++ === line && side === 'LEFT') return true;
      if ((marker === ' ' || marker === '+') && right++ === line && side === 'RIGHT') return true;
    }
  }
  return false;
}

function threadsMatch(result: GithubReviewThreads, prUrl: string, head: string): result is Extract<GithubReviewThreads, { available: true }> {
  return result.available && result.headSha.toLowerCase() === head.toLowerCase()
    && githubReviewPrRef(result.prUrl)?.url.toLowerCase() === prUrl.toLowerCase();
}

function eligibleThreads(result: GithubReviewThreads, prUrl: string, head: string, ids: string[]) {
  return threadsMatch(result, prUrl, head) && ids.every((id) =>
    result.threads.some((thread) => thread.id === id && (thread.resolved || thread.canResolve)));
}
