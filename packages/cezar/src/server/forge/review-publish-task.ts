import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, link, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  githubReviewPrRef, hasReviewDraftBody, parseReviewDraftEdits, parseReviewThreadSelection, previewItemIds, reviewPublishChoice, reviewPublishThreadsSchema, reviewRunPrPin,
  type GithubReviewThreads, type ReviewPublishFailure, type RunRecord,
} from '@open-mercato/cezar-contract';
import { ghEnv } from '../../core/gh-env.ts';
import { reviewPublishDir } from '../../runs/store.ts';
import { isGithubHost } from '../../github-hosts.ts';
import { isReviewRun } from '../../managers/existing-work.ts';
import { parsePrUrls, prRemoteMatch } from '../../workflows/pr-checkout.ts';
import type { ApprovedReview, ReviewPostingOutcome } from '../../managers/review-publish-receipts.ts';
import { fetchGithubReviewThreads, reviewThreadTarget } from './github-review-threads.ts';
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
  errors: z.array(z.object({ message: z.string().optional() })).optional(),
});
const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const pullRequest = z.object({
  html_url: z.string(), state: z.enum(['open', 'closed']), merged: z.boolean().optional(),
  head: z.object({ sha }), base: z.object({ sha }).optional(),
});
const comparison = z.object({ files: z.array(z.object({ filename: z.string(), changes: z.number(), patch: z.string().optional() })) });
const publishedComments = z.array(z.object({
  path: z.string(), original_line: z.number(), side: z.enum(['LEFT', 'RIGHT']), body: z.string(),
}));
const publishedComment = z.object({ id: z.number(), html_url: z.string(), body: z.string(), created_at: z.iso.datetime({ offset: true }) });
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
    if (error.selfApproval) return 'GitHub does not allow approving your own pull request.';
    if (error.status === 401) return 'Sign in to GitHub CLI on this cockpit, then try again.';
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
    readonly secondaryLimit = false, readonly invalidInlineLocation = false, readonly selfApproval = false,
  ) { super(message); }
}
export class ReviewForgeNetworkError extends Error {}
class ReviewPreflightRefusal extends Error {
  constructor(message: string, readonly failure: ReviewPublishFailure = 'unverified') { super(message); }
}

function rateLimit(error: unknown): error is ReviewForgeHttpError {
  return error instanceof ReviewForgeHttpError
    && (error.status === 429 || (error.status === 403 && (error.retryAfterMs !== undefined || error.secondaryLimit)));
}

function refusedWrite(error: unknown) {
  return error instanceof ReviewForgeHttpError && [400, 401, 403, 404, 405, 410, 422, 429].includes(error.status);
}

function retryBudget(sleep: (ms: number) => Promise<unknown>) {
  let retries = 0;
  return async <T>(run: () => Promise<T>, read = false): Promise<T> => {
    for (;;) {
      try {
        return await run();
      } catch (error) {
        const limited = rateLimit(error);
        const transient = limited || (read && (error instanceof ReviewForgeNetworkError
          || (error instanceof ReviewForgeHttpError && error.status >= 500)));
        const backoff = 250 * 2 ** retries;
        const wait = limited ? Math.max(error.retryAfterMs ?? 60_000 * 2 ** retries, backoff) : backoff;
        if (!transient || retries >= 2 || wait > 120_000) throw error;
        retries++;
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

function rejectsInlineLocation(body: string): boolean {
  try {
    const parsed = z.object({ errors: z.array(z.object({
      resource: z.string(), field: z.string().optional(), code: z.string(), message: z.string().optional(),
    })) }).safeParse(JSON.parse(body));
    return parsed.success && parsed.data.errors.some(({ resource, field, code, message }) =>
      (resource === 'PullRequestReview' || resource === 'PullRequestReviewComment') &&
      ((code === 'invalid' && /(?:^|\.)(position|line)$/.test(field ?? '')) ||
        (code === 'custom' && /\b(?:line|position)\b.{0,60}\b(?:could not be resolved|is not part of the diff|does not exist)\b/i.test(message ?? ''))));
  } catch {
    return false;
  }
}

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
        if (response && Number(response[1]) >= 400) {
          const status = Number(response[1]);
          const body = stdout.slice(response[0].length);
          let selfApproval = false;
          if (status === 403 || status === 422) {
            try {
              const parsed = forgeErrorBody.safeParse(JSON.parse(body));
              if (parsed.success) {
                const reasons = [parsed.data.message, ...(parsed.data.errors ?? []).flatMap(({ message }) => message ? [message] : [])];
                selfApproval = reasons.some((reason) => /can\s?not approve your own pull request/i.test(reason));
              }
            } catch {
              // A non-JSON proxy response still has a useful status.
            }
          }
          reject(new ReviewForgeHttpError(detail, status, retryAfter(response[0]),
            status === 403 && /secondary rate limit/i.test(body), status === 422 && rejectsInlineLocation(body), selfApproval));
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

/** Match path, side and line in the reviewed commit's three-dot diff. A partial patch cannot
 * prove a line is absent. Context is commentable from the right side, deletions from the left. */
function patchLocation(patch: string, selected: Draft['comments'][number], changes: number) {
  let left = 0, right = 0, removals = 0, additions = 0, changed = 0;
  let mapped = false;
  for (const row of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (header) {
      if (removals || additions) break;
      left = Number(header[1]);
      removals = Number(header[2] ?? 1);
      right = Number(header[3]);
      additions = Number(header[4] ?? 1);
      continue;
    }
    if (row.startsWith('-')) {
      if (selected.side === 'LEFT' && selected.line === left && removals > 0) mapped = true;
      left++;
      removals--;
      changed++;
    } else if (row.startsWith('+') || row.startsWith(' ')) {
      if (selected.side === 'RIGHT' && selected.line === right && additions > 0) mapped = true;
      right++;
      additions--;
      if (row.startsWith(' ')) { left++; removals--; }
      else changed++;
    }
    if (removals < 0 || additions < 0) break;
  }
  if (mapped) return true;
  return !removals && !additions && changed === changes ? false : undefined;
}

function mapReviewedDraft(payload: Draft, raw: string): Draft {
  const { files } = comparison.parse(JSON.parse(raw));
  const kept: Draft['comments'] = [];
  const outdated: Draft['comments'] = [];
  for (const comment of payload.comments) {
    const file = files.find(({ filename }) => filename === comment.path);
    const mapped = file?.patch !== undefined ? patchLocation(file.patch, comment, file.changes)
      : file ? (file.changes === 0 ? false : undefined) : files.length < 300 ? false : undefined;
    if (mapped === undefined) throw new ReviewPreflightRefusal(`GitHub did not return a complete reviewed diff for ${comment.path}.`);
    (mapped ? kept : outdated).push(comment);
  }
  return outdated.length ? { body: bodyWithComments(payload.body, outdated), comments: kept } : payload;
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

async function hasLegacyClaim(project: ReviewPublishProject, receipt: Receipt) {
  if (!receipt.projectId && !project.projectId) return false;
  const runs = join(project.dataDir, 'runs');
  const directories = await readdir(runs, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const name = journalFilename(receipt);
  // Journals from before project-scoped claims still block a duplicate for this PR and commit.
  for (const directory of directories) {
    if (!directory.isDirectory() || directory.name === '.review-publish' || !directory.name.endsWith('.review-publish')) continue;
    try {
      await access(join(runs, directory.name, name));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return false;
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

export function matchingReviewers(runs: readonly RunRecord[], target: Target, headSha: string) {
  return runs.filter((run) => isReviewRun(run) && run.status !== 'failed' && run.status !== 'cancelled'
    && matchesReviewPublishPin(run, target, headSha))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export async function hasReviewPublishRemote(root: string, target: Target): Promise<boolean> {
  if (!isGithubHost(target.host)) return false;
  const remote = await prRemoteMatch(root, target);
  return !!remote && !remote.viaAlias;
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
export function createReviewPublishTask(
  request: ForgeRequest = forgeRequest, threads = fetchGithubReviewThreads, sleep: (ms: number) => Promise<unknown> = delay,
  allowTrialPublish = () => false,
) {
  // The local trial permits an explicit publication and its readback. A dry-run
  // fixture still stays offline, and redoing a review still follows dry-run mode.
  const publishingDisabled = () => process.env.CEZ_DRY_RUN === '1' && !allowTrialPublish();
  function pullEndpoint(target: Target) {
    return `repos/${target.owner}/${target.repo}/pulls/${target.number}`;
  }

  async function livePullRequest(target: Target, retry: ReturnType<typeof retryBudget>) {
    const live = pullRequest.safeParse(JSON.parse(await retry(() => request(target.host, 'GET', pullEndpoint(target)), true)));
    if (!live.success || githubReviewPrRef(live.data.html_url)?.url.toLowerCase() !== target.url.toLowerCase()) {
      throw new ReviewPreflightRefusal('GitHub did not verify the exact pull request.');
    }
    return live.data;
  }

  async function verify(receipt: Receipt, journal: Journal, retry: ReturnType<typeof retryBudget> = retryBudget(sleep)) {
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
        || Date.parse(result.created_at) < earliest || digest(result.body) !== journal.content) return undefined;
      return { reviewUrl: result.html_url, submittedAt: result.created_at };
    }
    if (journal.kind || receipt.publication) return undefined;
    const url = reviewLink(receipt, journal);
    if (!url) return undefined;
    let body: string | undefined;
    const verified = await readPublishedReview(receipt, url, async (host, endpoint) => {
      const raw = await read(host, endpoint);
      if (journal.content) body = z.object({ body: z.string().nullish() }).parse(JSON.parse(raw)).body ?? undefined;
      return raw;
    }, receipt.headSha, allowTrialPublish());
    if (!verified || !journal.content) return verified;
    const id = journal.reviewId ?? journal.pendingId ?? (receipt.status === 'failed' ? receipt.forgeReviewId : undefined);
    const comments = publishedComments.parse(JSON.parse(await read(target.host, `${pullEndpoint(target)}/reviews/${id}/comments?per_page=100`)));
    if (reviewDigest(body, comments.map(({ original_line, ...comment }) => ({ ...comment, line: original_line }))) !== journal.content) return undefined;
    return verified;
  }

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

  async function reconcile(project: ReviewPublishProject, receipt: Receipt): Promise<ReviewPostingOutcome | undefined> {
    const path = journalPath(project, receipt);
    let journal = path ? await readJournal(path) : undefined;
    if (journal?.attemptId !== receipt.attemptId && !receipt.projectId && project.run) {
      const legacy = join(reviewPublishDir(project.dataDir, project.run.id), journalFilename(receipt));
      if (legacy !== path) journal = await readJournal(legacy);
    }
    if (journal?.attemptId !== receipt.attemptId) return undefined;
    const verified = await verify(receipt, journal).catch(() => undefined);
    if (!verified) return undefined;
    if (journal.threads?.unconfirmed.length && journal.kind !== 'comment') {
      const confirmed: string[] = await resolvedThreads(receipt, journal.threads.unconfirmed).catch((): string[] => []);
      journal.threads.resolved.push(...confirmed);
      journal.threads.unconfirmed = journal.threads.unconfirmed.filter((id) => !confirmed.includes(id));
    }
    return { ...verified, ...(journal.threads ? { threads: journal.threads } : {}) };
  }

  return {
    reconcile,
    async redo(
      task: ReviewTask, receipt: Failed, prepareWrite: PrepareReviewWrite,
      continueTask: (head: { prUrl: string; headSha: string }) => { error: string } | undefined,
    ): Promise<{ headSha: string } | { error: string }> {
      if (process.env.CEZ_DRY_RUN === '1') return { error: 'Review continuation is unavailable in dry-run mode.' };
      if (!receipt.redoHeadSha || !receipt.retryable) return { error: 'The new review commit could not be verified. Open the pull request.' };
      const resolved = await resolveReviewPublishTarget(task, receipt.prNumber, receipt.prUrl);
      if ('error' in resolved) return resolved;
      const { target, headSha } = resolved;
      if (receipt.headSha?.toLowerCase() !== headSha.toLowerCase()) return { error: 'The review task changed. Open the latest card.' };
      const path = journalPath(task, receipt)!;
      const directory = journalDirectory(task, receipt)!;
      const journal: Journal = { attemptId: receipt.attemptId, kind: 'redo' };
      let claimed = false;
      let continuing = false;
      try {
        const stillApproved = await prepareWrite();
        if (!stillApproved) return { error: 'This review approval expired. Open the latest card.' };
        if (await hasLegacyClaim(task, receipt)) return { error: 'Check the existing review receipt before restarting.' };
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeJournal(path, journal, true);
        claimed = true;
        const live = await livePullRequest(target, retryBudget(sleep));
        if (prState(live) !== 'open' || live.head.sha.toLowerCase() === headSha.toLowerCase()) {
          return { error: 'GitHub did not verify an open pull request with a new head.' };
        }
        if (!stillApproved()) return { error: 'This review approval expired. Open the latest card.' };
        continuing = true;
        const result = continueTask({ prUrl: target.url, headSha: live.head.sha });
        if (result) {
          continuing = false;
          return result;
        }
        return { headSha: live.head.sha };
      } catch (error) {
        return { error: (error as NodeJS.ErrnoException).code === 'EEXIST'
          ? 'A review is already recorded for this commit. Check the receipt or GitHub.'
          : forgeReason(error) };
      } finally {
        if (claimed && !continuing) await rm(path, { force: true }).catch(() => undefined);
      }
    },
    async run(project: ReviewPublishProject, approved: ApprovedReview, prepareWrite: PrepareReviewWrite): Promise<ReviewPostingOutcome> {
      const { receipt, answer } = approved;
      if (publishingDisabled()) return fail('Review publishing is unavailable in dry-run mode.');
      const target = githubReviewPrRef(receipt.prUrl);
      const headSha = receipt.headSha;
      if (!target || target.number !== receipt.prNumber || !headSha || !sha.safeParse(headSha).success) {
        return fail('This card has no verified pull request and commit. Open the latest card.');
      }
      const { run } = project;
      if (run) {
        const resolved = await resolveReviewPublishTarget({ ...project, run }, receipt.prNumber, target.url);
        if ('error' in resolved) return fail(resolved.error);
        if (resolved.headSha.toLowerCase() !== headSha.toLowerCase()) return fail('The reviewed commit changed. Open the latest card.');
      } else if (!receipt.projectId || !await hasReviewPublishRemote(project.root, target)) {
        return fail('This pull request does not match the project’s GitHub repository.');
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
        if (await hasLegacyClaim(project, receipt)) {
          return fail('A review is already recorded for this commit. Check the receipt or GitHub.', 'ambiguous', false);
        }
        await mkdir(directory, { recursive: true, mode: 0o700 });
        // Claim before the first write. All cockpit processes and copies of the card share this fence.
        await writeJournal(path, journal, true);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          return await reconcile(project, receipt) ?? fail('A review is already recorded for this commit. Check the receipt or GitHub.', 'ambiguous', false);
        }
        return fail('The cockpit could not save a posting receipt. Check disk access and try again.');
      }
      const save = () => writeJournal(path, journal);
      const retry = retryBudget(sleep);
      let live: LivePullRequest | undefined;
      const moved = (pr: LivePullRequest) => pr.head.sha.toLowerCase() !== headSha.toLowerCase();

      const preflight = async (build: (pr: LivePullRequest) => Promise<{ path: string; body: object }>, sameHead = false) => {
        try {
          live = undefined;
          const stillApproved = await prepareWrite();
          if (!stillApproved) throw new ReviewPreflightRefusal('This review approval expired. Open the latest card.', 'refused');
          const pr = await livePullRequest(target, retry);
          live = pr;
          const state = prState(pr);
          if (state === 'merged') throw new ReviewPreflightRefusal('The pull request was merged.', 'merged');
          if (state === 'closed' && !asComment) throw new ReviewPreflightRefusal('The pull request is closed.', 'closed');
          if (state !== 'closed' && asComment) throw new ReviewPreflightRefusal('The pull request reopened. Approve a review for the open pull request.', 'refused');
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
          let submittedInline = false;
          const create = (inlineRejected = false) => writeApproved(async (pr) => {
            if (selection && run && !moved(pr)) {
              const earlier = await threads(project.root, run, target.url);
              if (!eligibleThreads(earlier, target.url, selection.headSha, selection.ids)) {
                throw new ReviewPreflightRefusal('The selected threads could not be verified.', 'refused');
              }
            }
            let draft = payload;
            if (moved(pr) && payload.comments.length) {
              if (inlineRejected) {
                draft = { body: bodyWithComments(payload.body, payload.comments), comments: [] };
              } else {
                if (!pr.base) throw new ReviewPreflightRefusal('GitHub did not identify the base commit for the reviewed diff.');
                const compare = `repos/${target.owner}/${target.repo}/compare/${pr.base.sha}...${headSha}`;
                draft = mapReviewedDraft(payload, await retry(() => request(target.host, 'GET', compare), true));
              }
            }
            const content = receipt.projectId || project.projectId || moved(pr) ? reviewDigest(draft.body, draft.comments) : undefined;
            if (content !== journal.content) {
              if (content) journal.content = content;
              else delete journal.content;
              await save();
            }
            if (moved(pr) || selection) {
              live = await livePullRequest(target, retry);
              const state = prState(live);
              if (state === 'closed') throw new ReviewPreflightRefusal('The pull request is closed.', 'closed');
              if (state === 'merged') throw new ReviewPreflightRefusal('The pull request was merged.', 'merged');
              if (pr.head.sha !== live.head.sha || pr.base?.sha !== live.base?.sha) {
                throw new ReviewPreflightRefusal('The pull request changed while preparing the reviewed diff.', 'moved');
              }
            }
            bodyless = !draft.body && event !== 'APPROVE';
            submittedInline = draft.comments.length > 0;
            return { path: reviewEndpoint, body: {
              commit_id: headSha,
              ...(draft.comments.length ? { comments: draft.comments } : {}),
              ...(draft.body ? { body: draft.body } : {}),
              ...(bodyless ? {} : { event }),
            } };
          });
          const created = forgeReview.parse(JSON.parse(await create().catch((error: unknown) => {
            if (!(error instanceof ReviewForgeHttpError) || error.status !== 422 || !error.invalidInlineLocation
              || !live || !moved(live) || !submittedInline) throw error;
            // GitHub refused this whole review. Keep its exact content and old commit even
            // when the forge will no longer accept the original inline positions.
            return create(true);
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
          const released = await rm(path, { force: true }).then(() => true, () => false);
          if (!released) return fail(detail, 'ambiguous', false);
          let failure = error instanceof ReviewPreflightRefusal ? error.failure : rateLimit(error) ? 'transient' : 'refused';
          if (error instanceof ReviewForgeHttpError && [404, 410, 422].includes(error.status)) {
            live = await livePullRequest(target, retry).catch(() => undefined);
            if (live) {
              if (live.merged === true) failure = 'merged';
              else if (!asComment && live.state === 'closed' && live.merged === false) failure = 'closed';
              else if (live.state === 'open' && moved(live)) failure = 'moved';
            }
          }
          return {
            ...fail(failure === 'closed' ? 'The pull request is closed.' : failure === 'merged' ? 'The pull request was merged.' : detail, failure, failure !== 'merged'),
            ...(run && ['moved', 'unverified', 'transient'].includes(failure) && live?.state === 'open' && moved(live) ? { redoHeadSha: live.head.sha } : {}),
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
      const verified = await verify(receipt, journal, retry).catch(() => undefined);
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
              const current = await livePullRequest(target, retry);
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

function threadsMatch(result: GithubReviewThreads, prUrl: string, head: string): result is Extract<GithubReviewThreads, { available: true }> {
  return result.available && result.headSha.toLowerCase() === head.toLowerCase()
    && githubReviewPrRef(result.prUrl)?.url.toLowerCase() === prUrl.toLowerCase();
}

function eligibleThreads(result: GithubReviewThreads, prUrl: string, head: string, ids: string[]) {
  return threadsMatch(result, prUrl, head) && ids.every((id) =>
    result.threads.some((thread) => thread.id === id && (thread.resolved || thread.canResolve)));
}
