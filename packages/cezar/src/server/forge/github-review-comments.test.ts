import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { githubReviewCommentsDataSchema } from '@open-mercato/cezar-contract';

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFile: (...args: unknown[]) => execFileMock(...args) };
});

import {
  __clearRepoHandleCacheForTests,
  __clearReviewCommentsCacheForTests,
  fetchGithubReviewComments,
  replyToReviewComment,
} from './github.ts';
import {
  applyResolved,
  mockGithubReviewComments,
  normalizeReviewComments,
  parseReviewThreads,
  REVIEW_RECHECK_ACTIVE_MS,
  REVIEW_RECHECK_QUIET_MS,
  REVIEW_RECHECK_RECENT_MS,
  REVIEW_RECHECK_RETRY_MS,
  reviewCommentsRecheckAfter,
  REVIEW_COMMENT_CAP,
  REVIEW_COMMENT_MAX_PAGES,
} from './github-review-comments.ts';

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  user: { login: 'ada', avatar_url: 'https://a/1' },
  created_at: '2026-11-01T00:00:00Z',
  body: 'looks off',
  html_url: 'https://github.com/o/r/pull/7#discussion_r1',
  path: 'src/a.ts',
  side: 'RIGHT',
  line: 10,
  original_line: 10,
  start_line: null,
  original_start_line: null,
  position: 4,
  subject_type: 'line',
  diff_hunk: '@@ -1,1 +1,1 @@\n-a\n+b',
  ...over,
});

describe('normalizeReviewComments', () => {
  it('maps RIGHT to new and LEFT to old', () => {
    const { comments } = normalizeReviewComments([row(), row({ id: 2, side: 'LEFT', line: 3 })]);
    expect(comments.map((c) => [c.id, c.side, c.line])).toEqual([[1, 'new', 10], [2, 'old', 3]]);
    expect(comments[0]).toMatchObject({ author: 'ada', avatarUrl: 'https://a/1', outdated: false, subjectType: 'line' });
  });

  it('keeps an outdated comment with its original line', () => {
    const { comments } = normalizeReviewComments([row({ line: null, original_line: 8, position: null })]);
    expect(comments[0]).toMatchObject({ outdated: true, originalLine: 8 });
    expect(comments[0]!.line).toBeUndefined();
  });

  it('carries the start of a multi-line comment', () => {
    const { comments } = normalizeReviewComments([
      row({ start_line: 7, start_side: 'RIGHT', original_start_line: 7, line: 10 }),
    ]);
    expect(comments[0]).toMatchObject({ startLine: 7, startSide: 'new', originalStartLine: 7, line: 10 });
  });

  it('drops a start line equal to the line', () => {
    const { comments } = normalizeReviewComments([row({ start_line: 10, original_start_line: 10 })]);
    expect(comments[0]!.startLine).toBeUndefined();
    expect(comments[0]!.originalStartLine).toBeUndefined();
  });

  it('threads replies by inReplyTo and gives them the root anchor', () => {
    const { comments } = normalizeReviewComments([
      row({ id: 1, line: 10, start_line: 8 }),
      row({ id: 2, in_reply_to_id: 1, created_at: '2026-11-02T00:00:00Z', line: 99, side: 'LEFT', start_line: null }),
    ]);
    const reply = comments.find((c) => c.id === 2)!;
    expect(reply).toMatchObject({ inReplyTo: 1, side: 'new', line: 10, startLine: 8, path: 'src/a.ts' });
  });

  it('treats a file-level comment as current unless GitHub lost its position', () => {
    const { comments } = normalizeReviewComments([
      row({ id: 1, subject_type: 'file', line: null, original_line: null, position: 1 }),
      row({ id: 2, subject_type: 'file', line: null, original_line: null, position: null }),
    ]);
    expect(comments.map((c) => [c.subjectType, c.outdated, c.line])).toEqual([
      ['file', false, undefined],
      ['file', true, undefined],
    ]);
  });

  it('sorts oldest first, caps entries and flags the cut', () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      row({ id: i + 1, created_at: `2026-11-0${5 - i}T00:00:00Z` }),
    );
    const { comments, truncated } = normalizeReviewComments(rows, 3);
    expect(comments.map((c) => c.id)).toEqual([5, 4, 3]);
    expect(truncated).toBe(true);
    expect(REVIEW_COMMENT_CAP).toBeGreaterThan(100);
  });

  it('caps the body and keeps only the tail of the hunk', () => {
    const hunk = Array.from({ length: 40 }, (_, i) => `+line ${i}`).join('\n');
    const { comments } = normalizeReviewComments([row({ body: 'x'.repeat(9000), diff_hunk: hunk })]);
    expect(comments[0]!.body).toHaveLength(8000);
    expect(comments[0]!.diffHunk!.split('\n')).toHaveLength(12);
    expect(comments[0]!.diffHunk!.endsWith('+line 39')).toBe(true);
  });

  it('drops a malformed row without losing the rest', () => {
    const { comments } = normalizeReviewComments([{ id: 'nope' }, row({ id: 3 })]);
    expect(comments.map((c) => c.id)).toEqual([3]);
  });

  it('produces contract-valid output', () => {
    const { comments } = normalizeReviewComments([row(), row({ id: 2, line: null })]);
    expect(githubReviewCommentsDataSchema.safeParse({ available: true, comments, recheckAfterMs: null }).success).toBe(true);
  });
});

describe('resolved threads', () => {
  const graphql = (nodes: unknown[]) =>
    JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } });

  it('marks roots only', () => {
    const { comments } = normalizeReviewComments([row({ id: 1 }), row({ id: 2, in_reply_to_id: 1 }), row({ id: 3 })]);
    applyResolved(
      comments,
      parseReviewThreads(graphql([
        { isResolved: true, comments: { nodes: [{ databaseId: 1 }] } },
        { isResolved: false, comments: { nodes: [{ databaseId: 2 }] } },
      ])).resolved,
    );
    expect(comments.map((c) => [c.id, c.resolved])).toEqual([[1, true], [2, undefined], [3, undefined]]);
  });

  it('throws on a malformed answer', () => {
    expect(() => parseReviewThreads('{"data":{}}')).toThrow();
  });

  it('reads the PR state and last update beside the threads', () => {
    const info = parseReviewThreads(
      JSON.stringify({ data: { repository: { pullRequest: { state: 'MERGED', updatedAt: '2026-11-01T00:00:00Z', reviewThreads: { nodes: [] } } } } }),
    );
    expect(info).toMatchObject({ state: 'MERGED', updatedAt: '2026-11-01T00:00:00Z' });
  });
});

describe('reviewCommentsRecheckAfter', () => {
  const now = Date.parse('2026-11-10T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const at = (createdAt: string) => normalizeReviewComments([row({ created_at: createdAt })]).comments;

  it('stops once the PR is merged or closed', () => {
    expect(reviewCommentsRecheckAfter({ state: 'MERGED', updatedAt: ago(0) }, [], now)).toBeNull();
    expect(reviewCommentsRecheckAfter({ state: 'CLOSED', updatedAt: ago(0) }, [], now)).toBeNull();
  });

  it('asks sooner the more recent the activity', () => {
    expect(reviewCommentsRecheckAfter({ state: 'OPEN', updatedAt: ago(10 * 60_000) }, [], now)).toBe(REVIEW_RECHECK_ACTIVE_MS);
    expect(reviewCommentsRecheckAfter({ state: 'OPEN', updatedAt: ago(5 * 3_600_000) }, [], now)).toBe(REVIEW_RECHECK_RECENT_MS);
    expect(reviewCommentsRecheckAfter({ state: 'OPEN', updatedAt: ago(3 * 86_400_000) }, [], now)).toBe(REVIEW_RECHECK_QUIET_MS);
  });

  it('counts the newest comment as activity too', () => {
    expect(reviewCommentsRecheckAfter({ state: 'OPEN', updatedAt: ago(3 * 86_400_000) }, at(ago(60_000)), now))
      .toBe(REVIEW_RECHECK_ACTIVE_MS);
  });

  it('retries later when the PR state is unknown', () => {
    expect(reviewCommentsRecheckAfter(undefined, [], now)).toBe(REVIEW_RECHECK_RETRY_MS);
  });

  it('stays above the 60 s server cache, so a recheck is never answered from it', () => {
    expect(REVIEW_RECHECK_ACTIVE_MS).toBeGreaterThan(60_000);
  });
});

describe('mockGithubReviewComments', () => {
  it('is contract-valid and covers each case', () => {
    const data = mockGithubReviewComments();
    expect(githubReviewCommentsDataSchema.safeParse(data).success).toBe(true);
    const c = data.comments;
    expect(c.some((x) => x.outdated && x.line === undefined && x.originalLine)).toBe(true);
    expect(c.some((x) => x.inReplyTo !== undefined)).toBe(true);
    expect(c.some((x) => x.startLine !== undefined)).toBe(true);
    expect(c.some((x) => x.side === 'old')).toBe(true);
    expect(c.some((x) => x.path !== 'notes.md')).toBe(true);
  });
});

type Answer = (argv: string[]) => string | Error;
function answerGh(answer: Answer) {
  execFileMock.mockImplementation((...args: unknown[]) => {
    const cmd = args[0] as string;
    const argv = args[1] as string[];
    const cb = args[args.length - 1] as (e: unknown, r?: unknown) => void;
    if (cmd !== 'gh') return cb(new Error('not a git repo'));
    const out = answer(argv);
    if (out instanceof Error) cb(out);
    else cb(null, { stdout: out, stderr: '' });
  });
}
const restCalls = () =>
  execFileMock.mock.calls.filter((c) => c[0] === 'gh' && (c[1] as string[]).some((a) => a.includes('/comments?')));

describe('fetchGithubReviewComments', () => {
  beforeEach(() => {
    vi.stubEnv('CEZ_DRY_RUN', '');
    execFileMock.mockReset();
    __clearReviewCommentsCacheForTests();
    __clearRepoHandleCacheForTests();
  });
  afterEach(() => vi.unstubAllEnvs());

  const page = (from: number, count: number) =>
    JSON.stringify(Array.from({ length: count }, (_, i) => row({ id: from + i, created_at: `2026-11-01T00:00:${String(i % 60).padStart(2, '0')}Z` })));

  it('walks every page until a short one and fills resolved state', async () => {
    answerGh((argv) => {
      const n = /&page=(\d+)$/.exec(argv.find((a) => a.includes('/comments?')) ?? '')?.[1];
      if (n === '1') return page(1, 100);
      if (n === '2') return page(101, 3);
      if (argv[0] === 'repo') return 'o/r\n';
      if (argv[1] === 'graphql')
        return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [
          { isResolved: true, comments: { nodes: [{ databaseId: 1 }] } },
        ] } } } } });
      return '[]';
    });
    const data = await fetchGithubReviewComments('/repo/rc-a', 7);
    expect(data.available).toBe(true);
    expect(data.comments).toHaveLength(103);
    expect(data.truncated).toBeUndefined();
    expect(data.comments.find((c) => c.id === 1)!.resolved).toBe(true);
    // No PR state in this answer: the recheck falls back to the retry cadence.
    expect(data.recheckAfterMs).toBe(REVIEW_RECHECK_RETRY_MS);
    expect(restCalls()).toHaveLength(2);
    expect(restCalls()[0]![1]).toContain('repos/{owner}/{repo}/pulls/7/comments?per_page=100&page=1');
  });

  it('flags truncated when rows follow the cap', async () => {
    answerGh((argv) => (argv.some((a) => a.includes('/comments?')) ? page(1, 100) : new Error('no graphql')));
    const data = await fetchGithubReviewComments('/repo/rc-cap', 7);
    expect(data.available).toBe(true);
    expect(data.truncated).toBe(true);
    expect(data.comments).toHaveLength(REVIEW_COMMENT_CAP);
    expect(restCalls()).toHaveLength(REVIEW_COMMENT_MAX_PAGES);
  });

  it('does not flag exactly 300 comments: three full pages, then an empty one', async () => {
    answerGh((argv) => {
      const n = Number(/&page=(\d+)$/.exec(argv.find((a) => a.includes('/comments?')) ?? '')?.[1])
      if (n >= 1 && n <= 3) return page(n * 100, 100);
      if (n === 4) return '[]';
      return new Error('no graphql');
    });
    const data = await fetchGithubReviewComments('/repo/rc-300', 7);
    expect(data.comments).toHaveLength(300);
    expect(data.truncated).toBeUndefined();
    expect(restCalls()).toHaveLength(4);
  });

  const graphqlHead = (headRefName: string) =>
    JSON.stringify({ data: { repository: { pullRequest: { state: 'OPEN', headRefName, reviewThreads: { nodes: [] } } } } });

  it('checks the head first and fetches no comment for a declared PR on another branch', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return page(1, 3);
      if (argv[0] === 'repo') return 'o/r\n';
      if (argv[1] === 'graphql') return graphqlHead('feature/someone-else');
      return '[]';
    });
    const data = await fetchGithubReviewComments('/repo/rc-head-miss', 7, false, 'cez/review1');
    expect(data).toEqual({ available: true, comments: [], recheckAfterMs: null, headRef: 'feature/someone-else' });
    expect(restCalls()).toHaveLength(0);
  });

  it('fetches the comments once the declared PR head is the task branch', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return page(1, 3);
      if (argv[0] === 'repo') return 'o/r\n';
      if (argv[1] === 'graphql') return graphqlHead('cez/own1');
      return '[]';
    });
    const data = await fetchGithubReviewComments('/repo/rc-head-hit', 7, false, 'cez/own1');
    expect(data.comments).toHaveLength(3);
    expect(data.headRef).toBe('cez/own1');
    expect(restCalls()).toHaveLength(1);
  });

  it('fetches no comment when the declared PR head cannot be read', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return page(1, 3);
      if (argv[0] === 'repo') return 'o/r\n';
      return Object.assign(new Error('Command failed: gh api graphql'), { stderr: 'gh: HTTP 502: Bad Gateway\n' });
    });
    const data = await fetchGithubReviewComments('/repo/rc-head-err', 7, false, 'cez/own1');
    expect(data.available).toBe(false);
    expect(data.recheckAfterMs).toBe(REVIEW_RECHECK_RETRY_MS);
    expect(restCalls()).toHaveLength(0);
  });

  it('stops rechecking a declared PR that GitHub cannot resolve', async () => {
    answerGh((argv) => {
      if (argv[0] === 'repo') return 'o/r\n';
      return Object.assign(new Error('Command failed: gh api graphql'), {
        stderr: "GraphQL: Could not resolve to a PullRequest with the number of 7. (repository.pullRequest)\n",
      });
    });
    const data = await fetchGithubReviewComments('/repo/rc-head-gone', 7, false, 'cez/own1');
    expect(data).toEqual({ available: false, reason: 'pull request not found on GitHub', comments: [], recheckAfterMs: null });
    expect(restCalls()).toHaveLength(0);
  });

  it('caches a head-scoped answer apart from the unscoped one', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return page(1, 3);
      if (argv[0] === 'repo') return 'o/r\n';
      if (argv[1] === 'graphql') return graphqlHead('feature/someone-else');
      return '[]';
    });
    expect((await fetchGithubReviewComments('/repo/rc-head-cache', 7, false, 'cez/review1')).comments).toHaveLength(0);
    expect((await fetchGithubReviewComments('/repo/rc-head-cache', 7)).comments).toHaveLength(3);
    expect(restCalls()).toHaveLength(1);
  });

  it('leaves resolved absent when GraphQL fails', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return JSON.stringify([row()]);
      if (argv[0] === 'repo') return 'o/r\n';
      return new Error('HTTP 502');
    });
    const data = await fetchGithubReviewComments('/repo/rc-gql', 7);
    expect(data.available).toBe(true);
    expect(data.comments[0]!.resolved).toBeUndefined();
  });

  it('serves the cache inside the TTL and re-fetches on refresh', async () => {
    answerGh((argv) => (argv.some((a) => a.includes('/comments?')) ? JSON.stringify([row({ in_reply_to_id: 99 })]) : '[]'));
    const first = await fetchGithubReviewComments('/repo/rc-cache', 7);
    const calls = execFileMock.mock.calls.length;
    expect(await fetchGithubReviewComments('/repo/rc-cache', 7)).toBe(first);
    expect(execFileMock.mock.calls.length).toBe(calls);
    await fetchGithubReviewComments('/repo/rc-cache', 7, true);
    expect(execFileMock.mock.calls.length).toBeGreaterThan(calls);
  });

  it('degrades when gh is missing', async () => {
    answerGh(() => Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    const data = await fetchGithubReviewComments('/repo/rc-enoent', 7);
    expect(data).toEqual({ available: false, reason: expect.stringContaining('gh CLI not found'), comments: [], recheckAfterMs: null });
  });

  it('degrades on a 404', async () => {
    answerGh(() => Object.assign(new Error('Command failed: gh api …'), { stderr: 'gh: Not Found (HTTP 404)\n' }));
    const data = await fetchGithubReviewComments('/repo/rc-404', 7);
    expect(data.available).toBe(false);
    expect(data.reason).toMatch(/not found/i);
    expect(data.recheckAfterMs).toBeNull();
  });

  it('never reads the PR number in the command line as a 404', async () => {
    // Node's message starts with the command line, whose URL holds the PR number.
    answerGh(() =>
      Object.assign(
        new Error('Command failed: gh api -H Accept: application/vnd.github+json repos/{owner}/{repo}/pulls/404/comments?per_page=100&page=1\ngh: HTTP 502: Bad Gateway'),
        { stderr: 'gh: HTTP 502: Bad Gateway\n' },
      ),
    );
    const data = await fetchGithubReviewComments('/repo/rc-pr404', 404);
    expect(data.available).toBe(false);
    expect(data.reason).toBe('gh: HTTP 502: Bad Gateway');
    expect(data.recheckAfterMs).toBe(REVIEW_RECHECK_RETRY_MS);
  });

  it('retries a transient failure later', async () => {
    answerGh(() => new Error('HTTP 502: Bad Gateway'));
    const data = await fetchGithubReviewComments('/repo/rc-502', 7);
    expect(data.available).toBe(false);
    expect(data.recheckAfterMs).toBe(REVIEW_RECHECK_RETRY_MS);
  });

  it('stops rechecking once the PR is merged', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return JSON.stringify([row()]);
      if (argv[0] === 'repo') return 'o/r\n';
      return JSON.stringify({ data: { repository: { pullRequest: { state: 'MERGED', updatedAt: new Date().toISOString(), reviewThreads: { nodes: [] } } } } });
    });
    const data = await fetchGithubReviewComments('/repo/rc-merged', 7);
    expect(data.available).toBe(true);
    expect(data.recheckAfterMs).toBeNull();
  });

  it('asks again soon while an open PR is active', async () => {
    answerGh((argv) => {
      if (argv.some((a) => a.includes('/comments?'))) return JSON.stringify([row()]);
      if (argv[0] === 'repo') return 'o/r\n';
      return JSON.stringify({ data: { repository: { pullRequest: { state: 'OPEN', updatedAt: new Date().toISOString(), headRefName: 'cez/abc', reviewThreads: { nodes: [] } } } } });
    });
    const data = await fetchGithubReviewComments('/repo/rc-open', 7);
    expect(data.recheckAfterMs).toBe(REVIEW_RECHECK_ACTIVE_MS);
    // The head branch rides along, so the cockpit can tell a task's own PR from a reviewed one.
    expect(data.headRef).toBe('cez/abc');
    expect(githubReviewCommentsDataSchema.safeParse(data).success).toBe(true);
  });

  it('returns the fixture under CEZ_DRY_RUN without spawning gh', async () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    const data = await fetchGithubReviewComments('/repo/rc-dry', 7);
    expect(data.comments.length).toBeGreaterThan(0);
    expect(data.recheckAfterMs).toBeNull();
    expect(execFileMock).not.toHaveBeenCalled();
  });
});

describe('replyToReviewComment', () => {
  beforeEach(() => {
    vi.stubEnv('CEZ_DRY_RUN', '');
    execFileMock.mockReset();
    __clearReviewCommentsCacheForTests();
    __clearRepoHandleCacheForTests();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('posts to the thread replies endpoint with a raw body field and returns the reply', async () => {
    answerGh(() => JSON.stringify(row({ id: 55, in_reply_to_id: 1, body: '@file is not a path' })));
    const result = await replyToReviewComment('/repo/rp-ok', 7, 1, '@file is not a path');
    expect(result).toEqual({ ok: true, comment: expect.objectContaining({ id: 55, inReplyTo: 1, body: '@file is not a path' }) });
    const argv = execFileMock.mock.calls.map((call) => call[1] as string[]).find((a) => a.includes('POST'))!;
    expect(argv).toEqual(expect.arrayContaining(['-X', 'POST', 'repos/{owner}/{repo}/pulls/7/comments/1/replies', '-f', 'body=@file is not a path']));
    expect(argv).not.toContain('-F');
  });

  it('forgets the cached list, so the next read shows the reply', async () => {
    answerGh((argv) => (argv.some((a) => a.includes('/comments?')) ? JSON.stringify([row()]) : JSON.stringify(row({ id: 56, in_reply_to_id: 1 }))));
    await fetchGithubReviewComments('/repo/rp-cache', 7);
    const before = restCalls().length;
    await replyToReviewComment('/repo/rp-cache', 7, 1, 'thanks');
    await fetchGithubReviewComments('/repo/rp-cache', 7);
    expect(restCalls().length).toBe(before + 1);
  });

  it('answers 409 without gh and 502 with GitHub\'s own reason', async () => {
    answerGh(() => Object.assign(new Error('Command failed: gh api … body=ENOENT in the docs'), { stderr: 'gh: HTTP 500\n' }));
    expect(await replyToReviewComment('/repo/rp-text', 7, 1, 'ENOENT in the docs')).toMatchObject({ status: 502, error: 'gh: HTTP 500' });
    answerGh(() => Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }));
    expect(await replyToReviewComment('/repo/rp-enoent', 7, 1, 'x')).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('gh CLI not found') });
    answerGh(() => Object.assign(new Error('Command failed: gh api …'), { stderr: 'gh: Resource not accessible by integration (HTTP 403)\n' }));
    expect(await replyToReviewComment('/repo/rp-403', 7, 1, 'x')).toEqual({
      ok: false,
      status: 502,
      error: 'gh: Resource not accessible by integration (HTTP 403)',
    });
  });

  it('threads a dry-run reply under the root and lists it afterwards, without gh', async () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    const result = await replyToReviewComment('/repo/rp-dry', 7, 9002, 'on it');
    expect(result).toMatchObject({ ok: true, comment: { inReplyTo: 9001, path: 'notes.md', line: 1, body: 'on it' } });
    const listed = await fetchGithubReviewComments('/repo/rp-dry', 7);
    expect(listed.comments.at(-1)).toMatchObject({ inReplyTo: 9001, body: 'on it' });
    expect(githubReviewCommentsDataSchema.safeParse(listed).success).toBe(true);
    expect(execFileMock).not.toHaveBeenCalled();
  });
});
