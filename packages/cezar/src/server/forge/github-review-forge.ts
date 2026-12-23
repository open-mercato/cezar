import { z } from 'zod';
import { forgeTerms, githubReviewPrRef } from '@open-mercato/cezar-contract';
import { ghEnv } from '../../core/gh-env.ts';
import { execFile } from '../../core/process-launch.ts';
import { fetchPrFilePages, GH_PR_DIFF_FILE_CAP } from './github.ts';
import { readPublishedReview } from './review-publish-result.ts';
import {
  ReviewForgeHttpError, ReviewForgeNetworkError,
  type PostedReview, type ReviewForge, type ReviewLineComment, type ReviewTarget,
} from './review-forge.ts';

export type GithubReviewRequest = (host: string, method: 'GET' | 'POST', endpoint: string, body?: object) => Promise<string>;

const EVENTS = { approve: 'APPROVE', comment: 'COMMENT', 'request-changes': 'REQUEST_CHANGES' } as const;
const created = z.object({ id: z.number().int().positive() });
const forgeErrorBody = z.object({
  message: z.string(),
  errors: z.array(z.union([z.string(), z.object({ message: z.string().optional() })])).optional().catch(undefined),
});
const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const pullRequest = z.object({
  html_url: z.string(), state: z.enum(['open', 'closed']), merged: z.boolean().optional(),
  head: z.object({ sha }), base: z.object({ sha }).optional(),
});
const reviewFile = z.object({ filename: z.string(), patch: z.string().optional() });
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

const repoEndpoint = (target: ReviewTarget) => `repos/${target.owner}/${target.repo}`;
const pullEndpoint = (target: ReviewTarget) => `${repoEndpoint(target)}/pulls/${target.number}`;
const toReview = (review: z.infer<typeof landedReviewSchema>): PostedReview => ({
  id: review.id, pending: review.state === 'PENDING', author: review.user?.login,
  headSha: review.commit_id ?? undefined, submittedAt: review.submitted_at ?? undefined,
});
const toComment = (comment: z.infer<typeof publishedComment>) => ({
  id: comment.id, url: comment.html_url, body: comment.body, createdAt: comment.created_at,
});

/** `read` is one retried GET. The thread readback is a POST that only reads, so it retries too. */
export function createGithubReviewForge(
  request: GithubReviewRequest, retryRead: <T>(run: () => Promise<T>) => Promise<T>,
): ReviewForge {
  const terms = forgeTerms('github');
  if (!terms) throw new Error('This build has no GitHub wording.');
  const get = async (host: string, endpoint: string): Promise<unknown> =>
    JSON.parse(await retryRead(() => request(host, 'GET', endpoint)));

  return {
    terms,
    reviewUrl: (prUrl, id) => `${prUrl}#pullrequestreview-${id}`,

    async pullRequest(target) {
      const live = pullRequest.safeParse(await get(target.host, pullEndpoint(target)));
      if (!live.success || githubReviewPrRef(live.data.html_url)?.url.toLowerCase() !== target.url.toLowerCase()) return undefined;
      const { state, merged, head, base } = live.data;
      return { state, merged, headSha: head.sha, baseSha: base?.sha };
    },

    async patches(target) {
      const files = z.array(reviewFile).parse(await fetchPrFilePages((page) => retryRead(() => request(target.host, 'GET',
        `${pullEndpoint(target)}/files?per_page=100&page=${page}`))));
      return { patches: new Map(files.map(({ filename, patch }) => [filename, patch])), complete: files.length < GH_PR_DIFF_FILE_CAP };
    },

    viewer: async (host) => z.object({ login: z.string().min(1) }).parse(await get(host, 'user')).login,

    review: async (target, id) => toReview(landedReviewSchema.parse(await get(target.host, `${pullEndpoint(target)}/reviews/${id}`))),

    async reviews(target) {
      const found: PostedReview[] = [];
      for (let page = 1; page <= 3; page++) {
        const entries = z.array(landedReviewSchema).parse(await get(target.host, `${pullEndpoint(target)}/reviews?per_page=100&page=${page}`));
        found.push(...entries.map(toReview));
        if (entries.length < 100) break;
      }
      return found;
    },

    async publishedReview(receipt, url, { withBody, ...options }) {
      let body: string | undefined;
      const review = await readPublishedReview(receipt, url, async (host, endpoint) => {
        const raw = await retryRead(() => request(host, 'GET', endpoint));
        if (withBody) body = z.object({ body: z.string().nullish() }).parse(JSON.parse(raw)).body ?? undefined;
        return raw;
      }, options);
      return review && { review, body };
    },

    async reviewComments(target, id) {
      const comments: ReviewLineComment[] = [];
      const endpoint = `${pullEndpoint(target)}/reviews/${id}/comments?per_page=100`;
      for (let page = 1; page <= 10; page++) {
        const entries = publishedComments.parse(await get(target.host, page === 1 ? endpoint : `${endpoint}&page=${page}`));
        for (const entry of entries) {
          const full = entry.original_line != null && entry.side ? entry : entry.id === undefined ? undefined
            : publishedReviewComment.parse(await get(target.host, `${repoEndpoint(target)}/pulls/comments/${entry.id}`));
          if (!full || full.original_line == null || !full.side || ('pull_request_review_id' in full && full.pull_request_review_id !== id)) return undefined;
          comments.push({ path: full.path, line: full.original_line, side: full.side, body: full.body });
        }
        if (entries.length < 100) return comments;
      }
      return undefined;
    },

    async comment(target, id) {
      return toComment(publishedComment.parse(await get(target.host, `${repoEndpoint(target)}/issues/comments/${id}`)));
    },

    async findComment(target, since, matches) {
      const endpoint = `${repoEndpoint(target)}/issues/${target.number}/comments?since=${encodeURIComponent(since)}&per_page=100`;
      for (let page = 1; page <= 3; page++) {
        const entries = z.array(landedCommentSchema).parse(await get(target.host, `${endpoint}&page=${page}`));
        const found = entries.find((entry) => matches({ ...toComment(entry), author: entry.user?.login }));
        if (found) return toComment(found);
        if (entries.length < 100) return undefined;
      }
      throw new ReviewForgeNetworkError('Too many comments to check.');
    },

    async resolvedThreads(target, headSha, ids) {
      const raw = await retryRead(() => request(target.host, 'POST', 'graphql', { query: threadReadbackQuery, variables: { ids } }));
      const parsed = threadReadbackSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return [];
      return ids.filter((id) => parsed.data.data.nodes.some((node) =>
        node?.id === id && node.isResolved && node.pullRequest.headRefOid.toLowerCase() === headSha.toLowerCase()
          && githubReviewPrRef(node.pullRequest.url)?.url.toLowerCase() === target.url.toLowerCase(),
      ));
    },

    async createReview(target, { headSha, comments, body, action }) {
      return created.parse(JSON.parse(await request(target.host, 'POST', `${pullEndpoint(target)}/reviews`, {
        commit_id: headSha,
        ...(comments.length ? { comments } : {}),
        ...(body ? { body } : {}),
        ...(action ? { event: EVENTS[action] } : {}),
      }))).id;
    },

    async submitReview(target, id, action) {
      return created.parse(JSON.parse(await request(target.host, 'POST', `${pullEndpoint(target)}/reviews/${id}/events`, { event: EVENTS[action] }))).id;
    },

    async createComment(target, body) {
      return created.parse(JSON.parse(await request(target.host, 'POST', `${repoEndpoint(target)}/issues/${target.number}/comments`, { body }))).id;
    },

    async resolveThread(target, id) {
      const response = await request(target.host, 'POST', 'graphql', {
        query: 'mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { id isResolved } } }',
        variables: { id },
      });
      z.object({ data: z.object({ resolveReviewThread: z.object({
        thread: z.object({ id: z.literal(id), isResolved: z.literal(true) }),
      }) }) }).parse(JSON.parse(response));
    },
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

/** One `gh api` call, with its HTTP status and rate-limit headers read off a refusal. */
export function githubReviewRequest(host: string, method: 'GET' | 'POST', endpoint: string, body?: object): Promise<string> {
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
