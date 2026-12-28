import { describe, expect, it, vi } from 'vitest';
import { githubReviewPrRef, githubReviewThreadsQuerySchema, githubReviewThreadsSchema } from '@open-mercato/cezar-contract';
import { readGithubReviewThreads } from './github-review-threads.ts';

const url = 'https://github.com/acme/widget/pull/42';
const target = githubReviewPrRef(url)!;
const head = 'a'.repeat(40);
const root = { author: { login: 'reviewer' }, body: 'Check the timeout.', pullRequestReview: { state: 'COMMENTED' } };
const reply = { author: { login: 'Author' }, body: 'Added a timeout check.', pullRequestReview: { state: 'COMMENTED' } };
const thread = {
  id: 'PRRT_first', path: 'src/thing.ts', line: 42, originalLine: 30, diffSide: 'RIGHT',
  isOutdated: false, isResolved: false, viewerCanResolve: true,
  comments: { nodes: [root, reply], pageInfo: { hasNextPage: false } },
};
function payload(nodes: unknown[], options: { url?: string; headSha?: string; more?: boolean; cursor?: string } = {}) {
  return JSON.stringify({ data: { repository: { pullRequest: {
    url: options.url ?? url, headRefOid: options.headSha ?? head, author: { login: 'author' },
    reviewThreads: { nodes, pageInfo: { hasNextPage: options.more ?? false, endCursor: options.cursor ?? null } },
  } } } });
}

describe('earlier review threads', () => {
  it.each([
    'https://github.com/./widget/pull/42',
    'https://github.com/../widget/pull/42',
    'https://github.com/acme/./pull/42',
    'https://github.com/acme/../pull/42',
    'https://github.com/acme/%2e%2e/pull/42',
    'https://github.com/acme/feature%2fother/pull/42',
    'https://github.com/acme/widget/pull/9007199254740992',
    'https://github.com/acme/widget/pull/42\n',
  ])('refuses an invalid review PR URL %j at both parser and query boundary', (prUrl) => {
    expect(githubReviewPrRef(prUrl)).toBeUndefined();
    expect(githubReviewThreadsQuerySchema.safeParse({ prUrl }).success).toBe(false);
  });

  it.each([
    ['https://github.com/Acme-Tools/.github/pull/42/', 'github.com', 'Acme-Tools', '.github'],
    ['https://Fixture.GHE.Com/Org/service.v2_beta/pull/42', 'fixture.ghe.com', 'Org', 'service.v2_beta'],
    ['https://git.fixture.invalid/Org/host-tools/pull/42', 'git.fixture.invalid', 'Org', 'host-tools'],
  ])('accepts a pinned review PR URL %s', (prUrl, host, owner, repo) => {
    expect(githubReviewPrRef(prUrl)).toEqual({ host, owner, repo, number: 42, url: prUrl.replace(/\/$/, '') });
    expect(githubReviewThreadsQuerySchema.safeParse({ prUrl }).success).toBe(true);
  });

  it('returns exact IDs and positions, author replies and permission, excluding pending review content', async () => {
    const read = vi.fn(async () => payload([
      thread,
      { ...thread, id: 'PRRT_resolved', isResolved: true },
      { ...thread, id: 'PRRT_outdated', isOutdated: true, line: null, viewerCanResolve: false },
      { ...thread, id: 'PRRT_pending', comments: { ...thread.comments, nodes: [{ ...root, pullRequestReview: { state: 'PENDING' } }] } },
    ]));
    const data = githubReviewThreadsSchema.parse(await readGithubReviewThreads(target, head, read));
    expect(data).toMatchObject({
      available: true, headSha: head, prUrl: url,
      threads: [
        { id: 'PRRT_first', line: 42, side: 'RIGHT', canResolve: true, comments: [
          { author: 'reviewer', fromPrAuthor: false, body: root.body }, { author: 'Author', fromPrAuthor: true, body: reply.body },
        ] },
        { id: 'PRRT_resolved', resolved: true, canResolve: false },
        { id: 'PRRT_outdated', outdated: true, line: null, originalLine: 30, canResolve: false },
      ],
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it('does not place a resolve action on a newer head or accept a response from another repository', async () => {
    const advanced = await readGithubReviewThreads(target, 'b'.repeat(40), async () => payload([thread]));
    expect(advanced).toMatchObject({ available: true, reason: expect.stringContaining('head changed'), threads: [{ canResolve: false }] });
    const wrong = await readGithubReviewThreads(target, head, async () => payload([thread], { url: 'https://github.com/else/widget/pull/42' }));
    expect(wrong.available).toBe(false);
  });

  it('stops pagination after three requests and preserves an actionable GitHub refusal', async () => {
    const read = vi.fn(async (after?: string) => payload([thread], { more: true, cursor: `next-${after ?? 'first'}` }));
    const bounded = await readGithubReviewThreads(target, head, read);
    expect(bounded).toMatchObject({ available: true, reason: expect.stringContaining('Only the first pages') });
    expect(read).toHaveBeenCalledTimes(3);
    const unavailable = await readGithubReviewThreads(target, head, async () => {
      throw Object.assign(new Error('Command failed: gh'), { stderr: 'gh: Resource not accessible by integration\n' });
    });
    expect(unavailable).toEqual({ available: false, reason: 'gh: Resource not accessible by integration' });
  });
});
