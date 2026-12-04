import { promisify } from 'node:util';
import { z } from 'zod';
import {
  githubReviewPrRef, githubReviewThreadSchema, reviewRunPrPin,
  type GithubReviewThread, type GithubReviewThreads, type RunRecord,
} from '@open-mercato/cezar-contract';
import { ghEnv } from '../../core/gh-env.ts';
import { execFile } from '../../core/process-launch.ts';
import { parseRemote } from '../../git-remotes.ts';
import { isGithubHost } from '../../github-hosts.ts';
import { prRemoteMatch } from '../../workflows/pr-checkout.ts';
import { getRepoInfo } from '../git.ts';
import { githubReadsMocked } from './github.ts';

const exec = promisify(execFile);
const MAX_PAGES = 3;
const QUERY = `query($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      url headRefOid author { login }
      reviewThreads(first: 20, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id path line originalLine diffSide isOutdated isResolved viewerCanResolve
          comments(first: 10) {
            pageInfo { hasNextPage }
            nodes { author { login } body pullRequestReview { state } }
          }
        }
      }
    }
  }
}`;
const author = z.object({ login: z.string() }).nullable();
const threadPage = z.object({
  data: z.object({ repository: z.object({ pullRequest: z.object({
    url: z.string(),
    headRefOid: z.string().regex(/^[a-f0-9]{40}$/i),
    author,
    reviewThreads: z.object({
      pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
      nodes: z.array(z.object({
        id: z.string(),
        path: z.string(),
        line: z.number().int().positive().nullable(),
        originalLine: z.number().int().positive().nullable(),
        diffSide: z.enum(['LEFT', 'RIGHT']),
        isOutdated: z.boolean(),
        isResolved: z.boolean(),
        viewerCanResolve: z.boolean(),
        comments: z.object({
          pageInfo: z.object({ hasNextPage: z.boolean() }),
          nodes: z.array(z.object({ author, body: z.string(), pullRequestReview: z.object({ state: z.string() }).nullable() })),
        }),
      })),
    }),
  }) }) }),
});

type Target = NonNullable<ReturnType<typeof githubReviewPrRef>>;
const unavailable = (reason: string) => ({ available: false as const, reason });

export async function reviewThreadTarget(repoRoot: string, run: RunRecord, requestedUrl?: string) {
  if (run.archived) return unavailable('This review task is archived.');
  const pin = reviewRunPrPin(run);
  const checkoutUrl = run.workflow === 'review-pr' ? run.graphState?.outputs?.checkout?.reviewedPrUrl : undefined;
  const knownUrl = (typeof checkoutUrl === 'string' ? checkoutUrl : undefined) ?? run.referencedPullRequestUrl ?? run.pullRequestUrl;
  const known = githubReviewPrRef(knownUrl);
  const number = pin?.number ?? known?.number ?? run.prNumber;
  const remote = requestedUrl || knownUrl ? undefined : parseRemote((await getRepoInfo(repoRoot))?.remote ?? '');
  const fallback = remote && number ? `https://${remote.host}/${remote.owner}/${remote.repo}/pull/${number}` : undefined;
  const target = githubReviewPrRef(requestedUrl ?? knownUrl ?? fallback);
  if (!target || !isGithubHost(target.host) || (number !== undefined && number !== target.number)
      || (knownUrl && known?.url.toLowerCase() !== target.url.toLowerCase())
      || (pin && 'repo' in pin && pin.repo && pin.repo.toLowerCase() !== `${target.owner}/${target.repo}`.toLowerCase())) {
    return unavailable('The review’s GitHub pull request could not be verified.');
  }
  const match = await prRemoteMatch(repoRoot, target);
  if (!match || match.viaAlias) return unavailable('The review’s GitHub repository does not match a remote in this project.');
  return { available: true as const, target, headSha: pin?.headSha };
}

export async function fetchGithubReviewThreads(repoRoot: string, run: RunRecord, requestedUrl?: string): Promise<GithubReviewThreads> {
  if (githubReadsMocked()) return unavailable('Earlier threads are unavailable in dry-run mode.');
  const resolved = await reviewThreadTarget(repoRoot, run, requestedUrl);
  if (!resolved.available) return resolved;
  const { target, headSha } = resolved;
  return readGithubReviewThreads(target, headSha, async (after) => {
    const { stdout } = await exec('gh', [
      'api', 'graphql', '--hostname', target.host, '-f', `query=${QUERY}`,
      '-f', `owner=${target.owner}`, '-f', `repo=${target.repo}`, '-F', `number=${target.number}`,
      ...(after ? ['-f', `after=${after}`] : []),
    ], { cwd: repoRoot, env: { ...ghEnv(), GH_PROMPT_DISABLED: '1' }, timeout: 6000, maxBuffer: 2 * 1024 * 1024 });
    return stdout;
  });
}

/** Read-only pages from one PR and head. Old or clipped conversations can still be read. */
export async function readGithubReviewThreads(target: Target, expectedHead: string | undefined, read: (after?: string) => Promise<string>): Promise<GithubReviewThreads> {
  const threads = new Map<string, GithubReviewThread>();
  const reasons = new Set<string>();
  let headSha: string | undefined;
  let after: string | undefined;
  try {
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = threadPage.safeParse(JSON.parse(await read(after)));
      if (!result.success) return unavailable('GitHub did not return review threads for this pull request.');
      const pr = result.data.data.repository.pullRequest;
      if (githubReviewPrRef(pr.url)?.url.toLowerCase() !== target.url.toLowerCase() || (headSha && headSha !== pr.headRefOid)) {
        return unavailable('The pull request changed while loading its earlier threads.');
      }
      headSha = pr.headRefOid;
      const changedHead = expectedHead !== undefined && headSha.toLowerCase() !== expectedHead.toLowerCase();
      if (changedHead) reasons.add('The pull request head changed since this review. Earlier threads are read-only here.');
      const prAuthor = pr.author?.login.toLowerCase();
      for (const row of pr.reviewThreads.nodes) {
        const [root] = row.comments.nodes;
        if (!root?.pullRequestReview || root.pullRequestReview.state === 'PENDING') continue;
        const comments = row.comments.nodes.filter((comment) => comment.pullRequestReview?.state !== 'PENDING').map((comment) => {
          if (comment.body.length > 8000) reasons.add('Some earlier comments were shortened.');
          return {
            author: comment.author?.login ?? null,
            fromPrAuthor: prAuthor !== undefined && comment.author?.login.toLowerCase() === prAuthor,
            body: comment.body.length > 8000 ? `${comment.body.slice(0, 8000)}…` : comment.body,
          };
        });
        const thread = githubReviewThreadSchema.safeParse({
          id: row.id, path: row.path, line: row.line, originalLine: row.originalLine, side: row.diffSide,
          outdated: row.isOutdated, resolved: row.isResolved,
          canResolve: row.viewerCanResolve && !row.isResolved && !changedHead,
          comments, moreReplies: row.comments.pageInfo.hasNextPage,
        });
        if (thread.success) threads.set(thread.data.id, thread.data);
        else reasons.add('GitHub returned an earlier thread that could not be shown.');
      }
      const { hasNextPage, endCursor } = pr.reviewThreads.pageInfo;
      if (!hasNextPage) break;
      if (page + 1 === MAX_PAGES || !endCursor || endCursor === after) {
        reasons.add('Only the first pages of earlier review threads are shown.');
        break;
      }
      after = endCursor;
    }
  } catch (error) {
    const failure = error as { stderr?: string; code?: string };
    const detail = failure.stderr?.split('\n').find((line) => line.trim())?.trim().slice(0, 350)
      ?? (failure.code === 'ENOENT' ? 'GitHub CLI is not installed.' : 'The GitHub request failed.');
    return unavailable(detail);
  }
  return { available: true, prUrl: target.url, headSha: headSha!, threads: [...threads.values()], ...(reasons.size ? { reason: [...reasons].join(' ') } : {}) };
}
