import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatPreviewKept, githubReviewPrRef, parsePreviewKept, type GithubReviewThreads } from '@open-mercato/cezar-contract';
import type { ApprovedReview } from '../../managers/review-publish-receipts.ts';
import { workspaceConfigPath } from '../../paths.ts';
import { reviewPublishDir, RunStore } from '../../runs/store.ts';
import { createReviewPublishTask, matchesReviewPublishState, resolveReviewPublishTarget, reviewRemoteTargets, ReviewForgeHttpError, ReviewForgeNetworkError } from './review-publish-task.ts';

const prUrl = 'https://github.com/fixture-owner/review-fixture/pull/42';
const reviewUrl = `${prUrl}#pullrequestreview-88`;
const head = 'a'.repeat(40);
const report = 'review-project/review-run';
const endpoint = 'repos/fixture-owner/review-fixture/pulls/42';
const threadId = 'PRRT_selected';
const startedAt = '2026-12-03T10:00:00.000Z';
const approval: ApprovedReview = {
  receipt: {
    status: 'posting', action: 'request-changes', attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e',
    startedAt, prNumber: 42, prUrl, headSha: head, report, commentCount: 1, includesBody: false,
  },
  preview: {
    kind: 'review', prUrl, report, body: 'Summary the user skipped.',
    items: [{ id: 'one', file: 'sample.ts', line: 9, side: 'LEFT', body: 'Original draft.' }, { id: 'two', file: 'sample.ts', line: 15, body: 'Skipped draft.' }],
  },
  answer: [
    'Publish: Post selected',
    'Review draft edits: [{"id":"one","body":"Exact edited body."}]',
    `Resolve review threads: ${JSON.stringify({ report, prUrl, headSha: head, ids: [threadId] })}`,
    'Post items: one · skip: two · state: request-changes · body: skip',
  ].join('\n'),
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cez-review-post-'));
  vi.stubEnv('CEZ_DRY_RUN', '0');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, timeout: 5000 });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fixture-owner/review-fixture.git'], { cwd: dir, timeout: 5000 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

function fixture() {
  const dataDir = join(dir, '.ai', 'cezar');
  const store = RunStore.open(dataDir);
  const run = store.createRun({ id: 'review-run', title: 'Review fixture', task: `Review ${prUrl}`, workflow: 'review-pr', steps: [] });
  store.updateRun(run.id, { status: 'done', enforceReadOnly: true, graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head } } } });
  store.flush({ throwOnError: true });
  const task = { root: dir, dataDir, run };
  const approved = vi.fn(() => true);
  const authorized = vi.fn(async () => approved);
  let state = 'PENDING';
  let threadResolved = false;
  let threadHead = head;
  const request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string, body?: object): Promise<string> => {
    if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
    if (method === 'GET' && path === `${endpoint}/reviews/88`) return JSON.stringify({ id: 88, state, submitted_at: startedAt, commit_id: head, html_url: reviewUrl });
    if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88, html_url: reviewUrl });
    if (method === 'POST' && path === `${endpoint}/reviews/88/events`) {
      expect(body).toEqual({ event: 'REQUEST_CHANGES' });
      state = 'CHANGES_REQUESTED';
      return JSON.stringify({ id: 88, html_url: reviewUrl });
    }
    if (method === 'POST' && path === 'graphql') {
      if ((body as { query: string }).query.startsWith('query')) {
        return JSON.stringify({ data: { nodes: [
          { id: threadId, isResolved: threadResolved, pullRequest: { url: prUrl, headRefOid: threadHead } },
          { id: 'PRRT_unselected', isResolved: true, pullRequest: { url: prUrl, headRefOid: threadHead } },
        ] } });
      }
      threadResolved = true;
      return JSON.stringify({ data: { resolveReviewThread: { thread: { id: threadId, isResolved: true } } } });
    }
    throw new Error('Unexpected forge request');
  });
  const threads = vi.fn(async (): Promise<GithubReviewThreads> => ({
    available: true, prUrl, headSha: head, threads: [threadId, 'PRRT_unselected'].map((id) => ({
      id, path: 'sample.ts', line: 9, originalLine: 9, side: 'LEFT', outdated: false, resolved: false,
      canResolve: true, moreReplies: false, comments: [{ author: 'fixture', fromPrAuthor: false, body: 'Prior comment.' }],
    })),
  }));
  return {
    task, authorized, approved, request, threads,
    posting: createReviewPublishTask(request, threads),
    posts: () => request.mock.calls.filter(([, method, path, body]) =>
      method === 'POST' && !(path === 'graphql' && (body as { query: string }).query.startsWith('query'))),
    confirmed: () => { state = 'CHANGES_REQUESTED'; },
    confirmThread: (sha: string) => { threadResolved = true; threadHead = sha; },
  };
}

describe('user-approved review posting action', () => {
  it('shares one exact-body claim across standalone and task-backed approvals in a project', async () => {
    const { task, authorized, request, posting, posts } = fixture();
    const standalone = {
      ...approval,
      receipt: { ...approval.receipt, action: 'approve', projectId: 'review-project', commentCount: 0, report: undefined },
      answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
    } satisfies ApprovedReview;
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
      if (method === 'GET' && path === `${endpoint}/reviews/88`) return JSON.stringify({
        id: 88, state: 'APPROVED', commit_id: head, body: null, submitted_at: startedAt, html_url: reviewUrl,
      });
      if (method === 'GET' && path === `${endpoint}/reviews/88/comments?per_page=100`) return '[]';
      throw new Error('Unexpected forge request');
    });
    const project = { root: task.root, dataDir: task.dataDir, projectId: 'review-project' };
    await expect(posting.run(project, standalone, authorized)).resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    await expect(posting.reconcile(project, standalone.receipt)).resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    // A second copy of the same review on this commit shows the one GitHub has, never a duplicate.
    const copy = { ...standalone, receipt: { ...standalone.receipt, attemptId: '9b1f2e3d-4c5a-4b6c-8d7e-0f1a2b3c4d5e' } };
    await expect(posting.run(project, copy, authorized)).resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    expect(posts()).toEqual([['github.com', 'POST', `${endpoint}/reviews`, { commit_id: head, event: 'APPROVE' }]]);
  });

  it('verifies its own journaled review across clock skew and paginated comments, with retries per request', async () => {
    const { task, authorized, request } = fixture();
    const sleep = vi.fn(async (_ms: number) => undefined);
    const posting = createReviewPublishTask(request, undefined, sleep);
    const items = Array.from({ length: 101 }, (_, index) => ({
      id: `note-${index}`, file: 'sample.ts', line: index + 1, side: 'RIGHT' as const, body: `Synthetic note ${index}`,
    }));
    const comments = items.map(({ file, line, side, body }) => ({ path: file, original_line: line, side, body }));
    const preview = { ...approval.preview, items };
    const chosen: ApprovedReview = {
      preview,
      answer: `Publish: Post selected\n${formatPreviewKept(preview, items.map(({ id }) => id), 'approve', 'skip')}`,
      receipt: { ...approval.receipt, action: 'approve', projectId: 'review-project', commentCount: items.length, report: undefined },
    };
    const submittedAt = '2026-12-03T09:30:00Z';
    const counts = new Map<string, number>();
    const review = `${endpoint}/reviews/88`;
    const commentsPage = `${review}/comments?per_page=100`;
    request.mockImplementation(async (host, method, path, body) => {
      expect(host).toBe('github.com');
      const count = (counts.get(path) ?? 0) + 1;
      counts.set(path, count);
      if (count < 3) {
        if (method === 'POST') throw new ReviewForgeHttpError('Rate limited', 429, 300);
        throw new ReviewForgeNetworkError('Read timed out');
      }
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'GET' && path === `${endpoint}/files?per_page=100&page=1`) {
        return JSON.stringify([{ filename: 'sample.ts', patch: `@@ -0,0 +1,101 @@\n${'+synthetic\n'.repeat(101)}` }]);
      }
      if (method === 'POST' && path === `${endpoint}/reviews`) {
        expect(body).toEqual({ commit_id: head, event: 'APPROVE', comments: comments.map(({ original_line, ...entry }) => ({ ...entry, line: original_line })) });
        return JSON.stringify({ id: 88 });
      }
      if (method === 'GET' && path === review) return JSON.stringify({ id: 88, commit_id: head, state: 'APPROVED', submitted_at: submittedAt, html_url: reviewUrl });
      if (method === 'GET' && path === commentsPage) return JSON.stringify(comments.slice(0, 100));
      if (method === 'GET' && path === `${commentsPage}&page=2`) return JSON.stringify(comments.slice(100));
      throw new Error('Unexpected forge request');
    });
    const project = { root: task.root, dataDir: task.dataDir, projectId: 'review-project' };
    await expect(posting.run(project, chosen, authorized)).resolves.toEqual({ reviewUrl, submittedAt });
    expect(counts).toEqual(new Map([[endpoint, 8], [`${endpoint}/files?per_page=100&page=1`, 5], [`${endpoint}/reviews`, 3], [review, 3], [commentsPage, 3], [`${commentsPage}&page=2`, 3]]));
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([250, 500, 250, 500, 300, 500, 250, 500, 250, 500, 250, 500]);
    await expect(posting.reconcile(project, chosen.receipt)).resolves.toEqual({ reviewUrl, submittedAt });
    expect(counts.get(`${endpoint}/reviews`)).toBe(3);
  });

  it('confirms inline comments GitHub lists per review without line or side by reading each one', async () => {
    const { task, authorized, request } = fixture();
    const posting = createReviewPublishTask(request);
    const items = [1, 2].map((index) => ({ id: `note-${index}`, file: 'sample.ts', line: index * 10, side: 'RIGHT' as const, body: `Synthetic note ${index}` }));
    const preview = { ...approval.preview, items };
    const chosen: ApprovedReview = {
      preview,
      answer: `Publish: Post selected\n${formatPreviewKept(preview, items.map(({ id }) => id), 'approve', 'skip')}`,
      receipt: { ...approval.receipt, action: 'approve', projectId: 'review-project', commentCount: items.length, report: undefined },
    };
    const review = `${endpoint}/reviews/88`;
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
      if (method === 'GET' && path === review) return JSON.stringify({ id: 88, commit_id: head, state: 'APPROVED', submitted_at: startedAt, html_url: reviewUrl });
      // As GitHub answers it: the per-review list carries no line, original_line or side.
      if (method === 'GET' && path === `${review}/comments?per_page=100`) {
        return JSON.stringify(items.map((item, index) => ({ id: 500 + index, path: item.file, line: null, original_line: null, side: null, body: item.body })));
      }
      const single = /^repos\/fixture-owner\/review-fixture\/pulls\/comments\/(50[01])$/.exec(path)
      if (method === 'GET' && single) {
        const item = items[Number(single[1]) - 500]!;
        return JSON.stringify({ id: Number(single[1]), pull_request_review_id: 88, path: item.file, line: item.line, original_line: item.line, side: item.side, body: item.body });
      }
      throw new Error('Unexpected forge request');
    });
    const project = { root: task.root, dataDir: task.dataDir, projectId: 'review-project' };
    await expect(posting.run(project, chosen, authorized)).resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    const failed = { ...chosen.receipt, status: 'failed' as const, error: 'GitHub has not confirmed review 88.', failure: 'ambiguous' as const, retryable: false, forgeReviewId: 88 };
    await expect(createReviewPublishTask(request).reconcile(project, failed)).resolves.toEqual({ reviewUrl, submittedAt: startedAt });
  });

  it('preserves older claims even when the new card has no reviewer task', async () => {
    const { task, authorized, posting, posts } = fixture();
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ reviewUrl });
    const standalone = {
      ...approval,
      receipt: { ...approval.receipt, attemptId: '9b1f2e3d-4c5a-4b6c-8d7e-0f1a2b3c4d5e', projectId: 'review-project', report: undefined },
      answer: approval.answer.split('\n').filter((line) => !line.startsWith('Resolve review threads')).join('\n'),
    } satisfies ApprovedReview;
    await expect(posting.run({ root: task.root, dataDir: task.dataDir }, standalone, authorized)).resolves.toMatchObject({ reviewUrl });
    expect(posts()).toHaveLength(3);
  });

  it('uses the exact edited draft, pending ID and approved thread, with independent readback', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    await expect(posting.run(task, approval, authorized)).resolves.toEqual({ reviewUrl, submittedAt: startedAt, threads: { resolved: [threadId], unconfirmed: [] } });
    expect(posts()).toEqual([
      ['github.com', 'POST', `${endpoint}/reviews`, {
        commit_id: head, comments: [{ path: 'sample.ts', line: 9, side: 'LEFT', body: 'Exact edited body.' }],
      }],
      ['github.com', 'POST', `${endpoint}/reviews/88/events`, { event: 'REQUEST_CHANGES' }],
      ['github.com', 'POST', 'graphql', { query: expect.stringContaining('resolveReviewThread'), variables: { id: threadId } }],
    ]);
    expect(request.mock.calls.findIndex(([, method, path]) => method === 'GET' && path.endsWith('/reviews/88')))
      .toBeLessThan(request.mock.calls.findIndex(([, , path]) => path === 'graphql'));
    const restarted = createReviewPublishTask(request);
    await expect(restarted.reconcile(task, approval.receipt)).resolves.toEqual({ reviewUrl, submittedAt: startedAt, threads: { resolved: [threadId], unconfirmed: [] } });
    await expect(posting.run(task, approval, authorized)).resolves.toEqual({ reviewUrl, submittedAt: startedAt, threads: { resolved: [threadId], unconfirmed: [] } });
    expect(posts()).toHaveLength(3);
  });

  it('never recreates a pending review after an ambiguous submit and checks only that review ID', async () => {
    const { task, authorized, posting, posts, request, confirmed } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[2].endsWith('/events')) return Promise.reject(new Error('Synthetic connection loss'));
      return fallback(...args);
    });
    await expect(posting.run(task, approval, authorized)).resolves.toEqual({
      error: 'Pending review 88. GitHub could not complete the request.', failure: 'ambiguous', retryable: false, forgeReviewId: 88,
    });
    await expect(posting.reconcile(task, approval.receipt)).resolves.toBeUndefined();
    const concurrent = { ...approval, receipt: { ...approval.receipt, attemptId: 'bd6a518a-9eba-4cab-b57e-d6f58a9138c1' } };
    await expect(posting.run(task, concurrent, authorized)).resolves.toMatchObject({ failure: 'transient', error: expect.stringContaining('pending review') });
    expect(posts()).toHaveLength(2);
    confirmed();
    await expect(posting.reconcile(task, approval.receipt)).resolves.toEqual({ reviewUrl, submittedAt: startedAt, threads: { resolved: [], unconfirmed: [threadId] } });
    await expect(posting.reconcile(task, concurrent.receipt)).resolves.toBeUndefined();
  });

  it('reconciles an exact selected thread after a lost response using only reads', async () => {
    const { task, authorized, posting, posts, request, confirmThread } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      const [,, path, body] = args;
      if (path === 'graphql' && (body as { query: string }).query.startsWith('mutation')) {
        return Promise.reject(new Error('Synthetic lost thread response'));
      }
      return fallback(...args);
    });
    expect(await posting.run(task, approval, authorized)).toEqual({ reviewUrl, submittedAt: startedAt, threads: { resolved: [], unconfirmed: [threadId] } });
    confirmThread('b'.repeat(40));
    expect(await posting.reconcile(task, approval.receipt)).toMatchObject({ threads: { resolved: [], unconfirmed: [threadId] } });
    confirmThread(head);
    expect(await posting.reconcile(task, approval.receipt)).toMatchObject({ threads: { resolved: [threadId], unconfirmed: [] } });
    expect(request).toHaveBeenLastCalledWith('github.com', 'POST', 'graphql', {
      query: expect.stringMatching(/^query/), variables: { ids: [threadId] },
    });
    expect(posts()).toHaveLength(3);
  });

  it('keeps the authoritative ID from a partial response and never repeats the write', async () => {
    const { task, authorized, posting, posts, request, confirmed } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'POST' && args[2].endsWith('/events')) {
        confirmed();
        return Promise.resolve(JSON.stringify({ id: 88 }));
      }
      return fallback(...args);
    });
    expect(await posting.run(task, approval, authorized)).toMatchObject({ reviewUrl });
    expect(await posting.reconcile(task, approval.receipt)).toMatchObject({ reviewUrl });
    expect(posts().filter(([, , path]) => path.endsWith('/reviews') || path.endsWith('/events'))).toHaveLength(2);
  });

  it('can reconcile the receipt’s known review ID if the journal stage update was lost', async () => {
    const { task, authorized, posting, posts, request, confirmed } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[2].endsWith('/events')) return Promise.reject(new Error('Synthetic connection loss'));
      return fallback(...args);
    });
    const result = await posting.run(task, approval, authorized);
    expect(result).toHaveProperty('forgeReviewId', 88);
    const directory = reviewPublishDir(task.dataDir, task.run.id);
    const file = join(directory, readdirSync(directory)[0]!);
    const { pendingId: _pending, ...claim } = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    // The durable claim survived but the later stage did not.
    writeFileSync(file, JSON.stringify(claim));
    confirmed();
    await expect(posting.reconcile(task, { ...approval.receipt, status: 'failed', error: 'Synthetic response loss', retryable: false, forgeReviewId: 88 }))
      .resolves.toMatchObject({ reviewUrl });
    expect(posts()).toHaveLength(2);
  });

  it.each(['withdrawn', 'head moved'] as const)('checks the exact approval and target after pending creation (%s)', async (change) => {
    const { task, authorized, approved, posting, posts, request, confirmed } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'POST' && args[2] === `${endpoint}/reviews` && change === 'withdrawn') approved.mockReturnValue(false);
      if (args[1] === 'GET' && args[2] === endpoint && change === 'head moved' && posts().length) {
        return Promise.resolve(JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: 'b'.repeat(40) } }));
      }
      return fallback(...args);
    });
    if (change === 'head moved') {
      expect(await posting.run(task, approval, authorized)).toMatchObject({ reviewUrl, threads: { resolved: [], unconfirmed: [threadId] } });
      expect(posts().map(([, , path]) => path)).toEqual([`${endpoint}/reviews`, `${endpoint}/reviews/88/events`]);
      return;
    }
    expect(await posting.run(task, approval, authorized)).toMatchObject({ retryable: false, forgeReviewId: 88, error: expect.stringContaining('Pending review 88') });
    expect(posts().map(([, , path]) => path)).toEqual([`${endpoint}/reviews`]);
    expect(await posting.reconcile(task, approval.receipt)).toBeUndefined();
    confirmed();
    expect(await posting.reconcile(task, approval.receipt)).toMatchObject({ reviewUrl, submittedAt: startedAt });
    expect(posts()).toHaveLength(1);
  });

  it.each(['withdrawn', 'head moved'] as const)('rechecks authority and target before each selected thread write (%s)', async (change) => {
    const { task, authorized, approved, posting, posts, request } = fixture();
    const another = 'PRRT_unselected';
    const selected = { ...approval, answer: approval.answer.replace(JSON.stringify([threadId]), JSON.stringify([threadId, another])) };
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[2] === 'graphql' && (args[3] as { variables: { id: string } }).variables.id === threadId && change === 'withdrawn') {
        approved.mockReturnValue(false);
      }
      if (args[1] === 'GET' && args[2] === endpoint && change === 'head moved' && posts().length === 3) {
        return Promise.resolve(JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: 'b'.repeat(40) } }));
      }
      return fallback(...args);
    });
    expect(await posting.run(task, selected, authorized)).toMatchObject({
      reviewUrl, threads: { resolved: [threadId], unconfirmed: [another] },
    });
    expect(posts()).toHaveLength(3);
  });

  it.each(['direct create', 'pending submission', 'selected thread'] as const)(
    'reads the live head after awaited local preparation for %s',
    async (stage) => {
      const { task, approved, authorized, posting, posts, request } = fixture();
      const before = { 'direct create': 0, 'pending submission': 1, 'selected thread': 2 }[stage];
      let liveHead = head;
      authorized.mockImplementation(async () => {
        await Promise.resolve();
        if (posts().length === before) liveHead = 'b'.repeat(40);
        return approved;
      });
      const fallback = request.getMockImplementation()!;
      request.mockImplementation((...args) => args[1] === 'GET' && args[2] === endpoint
        ? Promise.resolve(JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: liveHead } }))
        : fallback(...args));
      const direct = { ...approval, requireCurrentHead: true as const, receipt: { ...approval.receipt, action: 'approve' as const }, answer: 'Publish: Post selected\nPost items: one · state: approve · body: skip' };
      const result = await posting.run(task, stage === 'direct create' ? direct : approval, authorized);
      if (stage === 'direct create') expect(result).toMatchObject({ retryable: true, redoHeadSha: 'b'.repeat(40), error: expect.stringContaining('while your computer was offline') });
      if (stage === 'pending submission') expect(result).toMatchObject({ reviewUrl, threads: { resolved: [], unconfirmed: [threadId] } });
      if (stage === 'selected thread') expect(result).toMatchObject({ reviewUrl, threads: { resolved: [], unconfirmed: [threadId] } });
      expect(posts()).toHaveLength(stage === 'pending submission' ? 2 : before);
    },
  );

  it.each(['direct create', 'pending submission', 'selected thread'] as const)(
    'checks current authority synchronously after the live head read for %s',
    async (stage) => {
      const { task, approved, authorized, posting, posts, request } = fixture();
      const before = { 'direct create': 0, 'pending submission': 1, 'selected thread': 2 }[stage];
      const fallback = request.getMockImplementation()!;
      request.mockImplementation(async (...args) => {
        if (args[1] === 'GET' && args[2] === endpoint && posts().length === before) {
          await Promise.resolve();
          // The exact linked ask closed while the forge read was outstanding.
          approved.mockReturnValue(false);
        }
        return fallback(...args);
      });
      const direct = { ...approval, receipt: { ...approval.receipt, action: 'approve' as const }, answer: 'Publish: Post selected\nPost items: one · state: approve · body: skip' };
      const result = await posting.run(task, stage === 'direct create' ? direct : approval, authorized);
      if (stage === 'direct create') expect(result).toMatchObject({ retryable: true, error: expect.stringContaining('approval expired') });
      if (stage === 'pending submission') expect(result).toMatchObject({ retryable: false, forgeReviewId: 88, error: expect.stringContaining('approval expired') });
      if (stage === 'selected thread') expect(result).toMatchObject({ reviewUrl, threads: { resolved: [], unconfirmed: [threadId] } });
      expect(posts()).toHaveLength(before);
    },
  );

  it.each(['bare', 'quoted', 'multi-ID'] as const)('sends the exact empty or explicit none payload (%s)', async (wire) => {
    const { task, authorized, posting, posts, request } = fixture();
    const item = { id: 'none', file: 'sample.ts', line: 9, side: 'LEFT' as const, body: 'Original legacy draft.' };
    const other = { id: 'other', file: 'sample.ts', line: 19, body: 'Other draft.' };
    const preview = { ...approval.preview, items: wire === 'multi-ID' ? [item, other] : [item] };
    const ids = wire === 'bare' ? 'none' : wire === 'quoted' ? '"none"' : 'none, other';
    const selection = `Post items: ${ids} · state: approve · body: skip`;
    const answer = `Publish: Post selected\nReview draft edits: [{"id":"none","body":"Edited legacy draft."}]\n${selection}`;
    const chosen = { receipt: { ...approval.receipt, action: 'approve' as const, commentCount: preview.items.length - Number(wire === 'bare') }, preview, answer };
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => args[2] === `${endpoint}/reviews/88`
      ? Promise.resolve(JSON.stringify({ id: 88, state: 'APPROVED', submitted_at: startedAt, commit_id: head, html_url: reviewUrl }))
      : fallback(...args));
    expect((await posting.run(task, chosen, authorized))).toMatchObject({ reviewUrl });
    const comments = [
      { path: 'sample.ts', line: 9, side: 'LEFT', body: 'Edited legacy draft.' },
      { path: 'sample.ts', line: 19, side: 'RIGHT', body: 'Other draft.' },
    ];
    expect(posts()[0]?.[3]).toEqual({
      commit_id: head, event: 'APPROVE', ...(wire === 'bare' ? {} : { comments: comments.slice(0, preview.items.length) }),
    });
    expect(formatPreviewKept(preview, ['none'], 'approve', 'skip')).toContain('Post items: "none"');
    expect(parsePreviewKept(formatPreviewKept(preview, [], 'approve', 'skip')!)?.kept).toEqual([]);
  });

  it('requires the exact linked question to be open in both live and saved views', () => {
    const { task } = fixture();
    const target = githubReviewPrRef(prUrl)!;
    const live = { ...task.run, asks: [{ requestId: 'original', askedAt: startedAt, questions: [] }] };
    const saved = structuredClone(live);
    expect(matchesReviewPublishState([live, saved], task.run, target, head, 'original')).toBe(true);
    const closed = {
      ...saved, asks: [{ ...saved.asks[0]!, closed: { reason: 'replaced' as const, at: startedAt, replacedByRequestId: 'successor' } },
        { requestId: 'successor', askedAt: startedAt, questions: [] }],
    };
    expect(matchesReviewPublishState([live, closed], task.run, target, head, 'original')).toBe(false);
    expect(matchesReviewPublishState([closed, live], task.run, target, head, 'original')).toBe(false);
    expect(matchesReviewPublishState([live, undefined], task.run, target, head, 'original')).toBe(false);
  });

  it('resolves an unpinned task to the live head and posts a bodyless approval', async () => {
    const { task, authorized, request, posting, posts } = fixture();
    const unpinned = { ...task, run: { ...task.run, graphState: undefined, referencedPullRequestUrl: prUrl, prNumber: 42 } };
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
      if (method === 'GET' && path === `${endpoint}/reviews/88`) return JSON.stringify({
        id: 88, state: 'APPROVED', commit_id: head, body: null, submitted_at: startedAt, html_url: reviewUrl,
      });
      if (method === 'GET' && path === `${endpoint}/reviews/88/comments?per_page=100`) return '[]';
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
    await expect(resolveReviewPublishTarget(unpinned, 42, prUrl)).resolves.toEqual({ target: githubReviewPrRef(prUrl) });
    await expect(posting.bindTask(unpinned, { number: 42, url: prUrl })).resolves.toEqual({
      prUrl, headSha: head, liveHead: true, projectId: undefined,
    });
    const standalone = {
      ...approval,
      receipt: {
        ...approval.receipt, action: 'approve', projectId: 'review-project', commentCount: 0, report: undefined,
        liveHead: true as const,
      },
      answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
    } satisfies ApprovedReview;
    await expect(posting.run({ ...unpinned, projectId: 'review-project' }, standalone, authorized))
      .resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    expect(posts()).toEqual([['github.com', 'POST', `${endpoint}/reviews`, { commit_id: head, event: 'APPROVE' }]]);
  });

  it('uses the selected web host for the fork and upstream on the same SSH alias', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, timeout: 5000 });
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture', '--allow-empty');
    git('remote', 'set-url', 'origin', 'git@enterprise-ssh:contributor/widget.git');
    git('remote', 'add', 'upstream', 'git@enterprise-ssh:example/widget.git');
    git('remote', 'add', 'public', 'git@github.com:example/tools.git');
    const home = join(dir, '.test-home');
    mkdirSync(home);
    vi.stubEnv('CEZ_HOME', home);
    writeFileSync(workspaceConfigPath(), JSON.stringify({
      projects: [{ root: realpathSync(dir), forge: { kind: 'github', host: 'github.example.test' } }],
    }));
    expect((await reviewRemoteTargets(dir, 42)).map((target) => target.url).sort()).toEqual([
      'https://github.com/example/tools/pull/42',
      'https://github.example.test/contributor/widget/pull/42',
      'https://github.example.test/example/widget/pull/42',
    ]);
  });

  it('publishes to the PR’s own repository whatever the project’s remotes say (item-2d27cf)', async () => {
    const { task, authorized, request, posting, posts } = fixture();
    const target = githubReviewPrRef(prUrl);
    const unpinned = { ...task, run: { ...task.run, graphState: undefined, referencedPullRequestUrl: prUrl, prNumber: 42 } };
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, timeout: 5000 });
    // Another repo (the task ran in the wrong project), an SSH host alias, a fork, and no remote at all.
    for (const remote of ['https://github.com/fixture-owner/other-repo.git', 'git@github-work:fixture-owner/review-fixture.git',
      'git@github.com:someone-else/review-fixture.git', undefined]) {
      git('remote', 'remove', 'origin');
      if (remote) git('remote', 'add', 'origin', remote);
      await expect(resolveReviewPublishTarget(task, 42, prUrl), String(remote)).resolves.toEqual({ target, headSha: head });
      await expect(resolveReviewPublishTarget(unpinned, 42, prUrl), String(remote)).resolves.toEqual({ target });
      if (!remote) git('remote', 'add', 'origin', 'https://github.com/fixture-owner/other-repo.git');
    }
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
      if (method === 'GET' && path === `${endpoint}/reviews/88`) return JSON.stringify({
        id: 88, state: 'APPROVED', commit_id: head, body: null, submitted_at: startedAt, html_url: reviewUrl,
      });
      if (method === 'GET' && path === `${endpoint}/reviews/88/comments?per_page=100`) return '[]';
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
    await expect(posting.bindTask(unpinned, { number: 42, url: prUrl })).resolves.toEqual({ prUrl, headSha: head, liveHead: true, projectId: undefined });
    const approve = {
      ...approval,
      receipt: { ...approval.receipt, action: 'approve', commentCount: 0, report: undefined, liveHead: true as const },
      answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
    } satisfies ApprovedReview;
    await expect(posting.run(unpinned, approve, authorized)).resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    // The write goes to the PR's owner/repo on its host, never to a repo derived from the project.
    expect(posts()).toEqual([['github.com', 'POST', 'repos/fixture-owner/review-fixture/pulls/42/reviews', { commit_id: head, event: 'APPROVE' }]]);
  });

  it('refuses another repository, reviewed head or thread ID before any write', async () => {
    const { task, authorized, posting, posts } = fixture();
    await expect(resolveReviewPublishTarget(task, 42, prUrl.replace('review-fixture', 'different-fixture'))).resolves.toHaveProperty('error');
    await expect(posting.run(task, { ...approval, receipt: { ...approval.receipt, headSha: 'b'.repeat(40) } }, authorized))
      .resolves.toMatchObject({ error: expect.stringContaining('commit changed'), retryable: true });
    const anotherThread = { ...approval, answer: approval.answer.replace(threadId, 'PRRT_unknown') };
    await expect(posting.run(task, anotherThread, authorized)).resolves.toMatchObject({ error: expect.stringContaining('threads') });
    expect(posts()).toHaveLength(0);
  });
});

const newHead = 'b'.repeat(40);
const base = 'c'.repeat(40);
const commentEndpoint = 'repos/fixture-owner/review-fixture/issues/42/comments';
const commentRead = 'repos/fixture-owner/review-fixture/issues/comments/72';
const commentUrl = `${prUrl}#issuecomment-72`;
const movedApproval: ApprovedReview = {
  ...approval,
  receipt: { ...approval.receipt, commentCount: 2, includesBody: true },
  answer: 'Publish: Post selected\nReview draft edits: [{"id":"one","body":"Exact edited body."}]\nPost items: one, two · state: request-changes · body: keep',
};
const movedBody = 'Summary the user skipped.';
const movedRead = { html_url: reviewUrl, id: 88, state: 'CHANGES_REQUESTED', submitted_at: startedAt, commit_id: head, body: movedBody };
const movedComments = [
  { path: 'sample.ts', original_line: 9, side: 'LEFT', body: 'Exact edited body.' },
  { path: 'sample.ts', original_line: 15, side: 'RIGHT', body: 'Skipped draft.' },
];

describe('moved and closed pull requests', () => {
  it.each([true, false])('uses the pinned commit and verifies the unchanged inline selection (inline returned: %s)', async (readbackComplete) => {
    const { task, authorized, request, posting, posts } = fixture();
    request.mockImplementation(async (_host, method, path, body) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', merged: false, head: { sha: newHead }, base: { sha: base } });
      if (method === 'GET' && path.endsWith('/reviews/88')) return JSON.stringify(movedRead);
      if (method === 'GET' && path.endsWith('/reviews/88/comments?per_page=100')) {
        return JSON.stringify(readbackComplete ? movedComments : []);
      }
      expect(path).toBe(`${endpoint}/reviews`);
      expect(body).toEqual({ commit_id: head, event: 'REQUEST_CHANGES',
        comments: movedComments.map(({ original_line, ...entry }) => ({ ...entry, line: original_line })), body: movedBody });
      return JSON.stringify({ id: 88 });
    });
    const result = await posting.run(task, movedApproval, authorized);
    if (readbackComplete) {
      expect(result).toEqual({ reviewUrl, submittedAt: startedAt });
      expect(await posting.reconcile(task, movedApproval.receipt)).toEqual(result);
    } else {
      expect(result).toMatchObject({ failure: 'ambiguous', retryable: false, forgeReviewId: 88 });
      expect(await posting.reconcile(task, movedApproval.receipt)).toBeUndefined();
    }
    await posting.run(task, movedApproval, authorized);
    expect(posts()).toHaveLength(1);
  });

  it('preflights live-head inline comments against the current diff and refuses a moved head', async () => {
    const { task, authorized, request, posting, posts } = fixture();
    const unpinned = { ...task, run: { ...task.run, graphState: undefined, referencedPullRequestUrl: prUrl, prNumber: 42 } };
    const live = {
      ...approval,
      receipt: { ...approval.receipt, liveHead: true as const, report: undefined, projectId: 'review-project' },
      answer: approval.answer.replace(`\nResolve review threads: ${JSON.stringify({ report, prUrl, headSha: head, ids: [threadId] })}`, ''),
    };
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'GET' && path.startsWith(`${endpoint}/files`)) {
        return JSON.stringify([{ filename: 'sample.ts', patch: '@@ -7,3 +7,3 @@\n unchanged\n-old\n+Exact edited body.' }]);
      }
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
    await expect(posting.run({ ...unpinned, projectId: 'review-project' }, live, authorized))
      .resolves.toMatchObject({ error: expect.stringContaining('sample.ts:9'), failure: 'refused' });
    expect(posts()).toHaveLength(0);
    let views = 0;
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) {
        views += 1;
        return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: views > 1 ? newHead : head } });
      }
      if (method === 'GET' && path.startsWith(`${endpoint}/files`)) {
        return JSON.stringify([{ filename: 'sample.ts', patch: '@@ -9,1 +9,1 @@\n-old\n+Exact edited body.' }]);
      }
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
    await expect(posting.run({ ...unpinned, projectId: 'review-project' }, live, authorized))
      .resolves.toMatchObject({ failure: 'moved', error: expect.stringContaining('changed while preparing the reviewed diff') });
    expect(posts()).toHaveLength(0);
  });

  it('surfaces an inline refusal without moving selected comments into the body', async () => {
    const { task, authorized, request, posting, posts } = fixture();
    request.mockImplementation(async (_host, method, path, value) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', merged: false, head: { sha: newHead } });
      expect(path).toBe(`${endpoint}/reviews`);
      expect(value).toHaveProperty('comments');
      throw new ReviewForgeHttpError('The inline line could not be resolved.', 422);
    });
    await expect(posting.run(task, movedApproval, authorized)).resolves.toMatchObject({ failure: 'moved', redoHeadSha: newHead, retryable: true });
    expect(posts()).toHaveLength(1);
  });

  it('only offers redo for the verified moved PR and fences continuation of the same task', async () => {
    const { task, authorized, request, posting, posts } = fixture();
    let liveUrl = prUrl;
    request.mockImplementation(async () => JSON.stringify({ html_url: liveUrl, state: 'open', head: { sha: newHead }, base: { sha: base } }));
    const failed = await posting.run(task, { ...movedApproval, requireCurrentHead: true }, authorized);
    expect(failed).toMatchObject({ failure: 'moved', redoHeadSha: newHead, retryable: true });
    const receipt = { ...movedApproval.receipt, status: 'failed' as const, error: 'Synthetic refusal', retryable: true, redoHeadSha: newHead };
    const resume = vi.fn(() => undefined);
    liveUrl = prUrl.replace('review-fixture', 'different-fixture');
    await expect(posting.redo(task, receipt, authorized, resume)).resolves.toHaveProperty('error');
    expect(resume).not.toHaveBeenCalled();
    liveUrl = prUrl;
    await expect(posting.redo(task, receipt, authorized, resume)).resolves.toEqual({ headSha: newHead });
    expect(resume).toHaveBeenCalledExactlyOnceWith({ prUrl, headSha: newHead, fromHeadSha: movedApproval.receipt.headSha });
    // Revise again after a failed revision: the same attempt continues the task again.
    await expect(posting.redo(task, receipt, authorized, resume)).resolves.toEqual({ headSha: newHead });
    expect(resume).toHaveBeenCalledTimes(2);
    // Another attempt on this commit still meets the redo claim.
    await expect(posting.redo(task, { ...receipt, attemptId: 'bd6a518a-9eba-4cab-b57e-d6f58a9138c1' }, authorized, resume)).resolves.toHaveProperty('error');
    expect(resume).toHaveBeenCalledTimes(2);
    expect(posts()).toHaveLength(0);
  });

  it.each([false, true, undefined])('distinguishes closed from merged or unverified state (%s)', async (merged) => {
    const { posting, task, authorized, request, posts } = fixture();
    request.mockImplementation(async (_host, method, path, body) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'closed', merged, head: { sha: newHead } });
      if (method === 'GET' && path === commentRead) return JSON.stringify({
        id: 72, html_url: commentUrl, created_at: startedAt,
        body: 'Summary the user skipped.\n\nOn sample.ts:9 (outdated)\n\nExact edited body.\n\nOn sample.ts:15 (outdated)\n\nSkipped draft.',
      });
      expect(path).toBe(commentEndpoint);
      expect(body).toEqual({ body: 'Summary the user skipped.\n\nOn sample.ts:9 (outdated)\n\nExact edited body.\n\nOn sample.ts:15 (outdated)\n\nSkipped draft.' });
      return JSON.stringify({ id: 72 });
    });
    const result = await posting.run(task, movedApproval, authorized);
    expect(result).toMatchObject({ failure: merged === true ? 'merged' : merged === false ? 'closed' : 'unverified' });
    expect(result).not.toHaveProperty('redoHeadSha');
    expect(posts()).toHaveLength(0);
    if (merged !== false) {
      expect(result).not.toHaveProperty('canPostComment');
      return;
    }
    expect(result).toHaveProperty('canPostComment', true);
    const approvedComment = { ...movedApproval, receipt: { ...movedApproval.receipt,
      attemptId: '012ecc4b-d0e2-459b-8887-ba543069162e', publication: 'pr-comment' as const } };
    expect(await posting.run(task, approvedComment, authorized)).toEqual({ reviewUrl: commentUrl, submittedAt: startedAt });
    expect(await posting.reconcile(task, approvedComment.receipt)).toEqual({ reviewUrl: commentUrl, submittedAt: startedAt });
    await posting.run(task, approvedComment, authorized);
    expect(posts()).toHaveLength(1);
  });

  it.each(['read-network', 'write-rate-limit', 'write-network', 'write-server-error'] as const)('retries only proven-safe failures (%s)', async (failure) => {
    const { task, authorized, request, posts } = fixture();
    const sleep = vi.fn(async (_ms: number) => undefined);
    const posting = createReviewPublishTask(request, undefined, sleep);
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) {
        if (failure === 'read-network') throw new ReviewForgeNetworkError('Synthetic network error');
        return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      }
      if (method === 'GET' && path.startsWith(`${endpoint}/files`)) return JSON.stringify([{ filename: 'sample.ts', patch: '@@ -9,1 +15,1 @@\n-old\n+new' }]);
      if (failure === 'write-rate-limit') throw new ReviewForgeHttpError('Synthetic rate limit', 429, 300);
      if (failure === 'write-server-error') throw new ReviewForgeHttpError('Synthetic gateway failure', 502);
      throw new ReviewForgeNetworkError('Synthetic lost write response');
    });
    const chosen = { ...movedApproval, receipt: { ...movedApproval.receipt, action: 'approve' as const }, answer: movedApproval.answer.replace('request-changes', 'approve') };
    const outcome = await posting.run(task, chosen, authorized);
    if (failure === 'read-network' || failure === 'write-rate-limit') {
      expect(outcome).toMatchObject({ failure: 'transient', retryable: true });
      expect(sleep.mock.calls).toEqual([[failure === 'read-network' ? 250 : 300], [500]]);
      expect(request.mock.calls.filter(([, method]) => method === (failure === 'read-network' ? 'GET' : 'POST'))).toHaveLength(3);
      if (failure === 'read-network') expect(posts()).toHaveLength(0);
    } else {
      expect(outcome).toMatchObject({ failure: 'ambiguous', retryable: false });
      expect(sleep).not.toHaveBeenCalled();
      await posting.run(task, chosen, authorized);
      expect(posts()).toHaveLength(1);
    }
  });
});

describe('an earlier try’s claim on the same commit never dead-ends a card (item-99a08a)', () => {
  const other = '9b1f2e3d-4c5a-4b6c-8d7e-0f1a2b3c4d5e';
  const claimFile = (dataDir: string, runId: string) => join(reviewPublishDir(dataDir, runId),
    `${createHash('sha256').update(JSON.stringify([prUrl.toLowerCase(), head])).digest('hex')}.json`);
  const leaveClaim = (dataDir: string, runId: string, claim: object, ageMs: number) => {
    const file = claimFile(dataDir, runId);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(claim));
    const at = new Date(Date.now() - ageMs);
    utimesSync(file, at, at);
    return file;
  };

  it('posts when the earlier try wrote nothing and GitHub has no review from it', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === 'user') return Promise.resolve(JSON.stringify({ login: 'fixture-user' }));
      if (args[1] === 'GET' && args[2].startsWith(`${endpoint}/reviews?`)) return Promise.resolve('[]');
      return fallback(...args);
    });
    leaveClaim(task.dataDir, task.run.id, { attemptId: other }, 15 * 60_000);
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ reviewUrl });
    expect(posts().filter(([, , path]) => path === `${endpoint}/reviews`)).toHaveLength(1);
  });

  it('shows the review GitHub accepted from a try that lost its answer, without posting again', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === 'user') return Promise.resolve(JSON.stringify({ login: 'fixture-user' }));
      if (args[1] === 'GET' && args[2].startsWith(`${endpoint}/reviews?`)) {
        return Promise.resolve(JSON.stringify([{ id: 77, state: 'CHANGES_REQUESTED', commit_id: head, submitted_at: new Date().toISOString(), user: { login: 'fixture-user' } }]));
      }
      return fallback(...args);
    });
    leaveClaim(task.dataDir, task.run.id, { attemptId: other }, 15 * 60_000);
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ reviewUrl: `${prUrl}#pullrequestreview-77` });
    expect(posts()).toHaveLength(0);
  });

  it('a claim GitHub no longer knows is cleared; a fresh one is another copy still posting', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    const fallback = request.getMockImplementation()!;
    let gone = false;
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === `${endpoint}/reviews/88` && gone) {
        gone = false;
        return Promise.reject(new ReviewForgeHttpError('Not Found', 404));
      }
      return fallback(...args);
    });
    const file = leaveClaim(task.dataDir, task.run.id, { attemptId: other }, 1_000);
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ failure: 'transient', retryable: true, error: expect.stringContaining('Another copy') });
    expect(posts()).toHaveLength(0);
    writeFileSync(file, JSON.stringify({ attemptId: other, reviewId: 88 }));
    gone = true;
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ reviewUrl });
    expect(posts().filter(([, , path]) => path === `${endpoint}/reviews`)).toHaveLength(1);
  });

  it('a claim whose write may still be waiting out a rate limit stays busy', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === 'user') return Promise.resolve(JSON.stringify({ login: 'fixture-user' }));
      if (args[1] === 'GET' && args[2].startsWith(`${endpoint}/reviews?`)) return Promise.resolve('[]');
      return fallback(...args);
    });
    // Two rate-limit waits of up to two minutes each can delay that try's write past three minutes.
    leaveClaim(task.dataDir, task.run.id, { attemptId: other }, 4 * 60_000);
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ failure: 'transient', error: expect.stringContaining('Another copy') });
    expect(posts()).toHaveLength(0);
  });

  it('a re-review claim from another copy still fences the old commit', async () => {
    const { task, authorized, posting, posts } = fixture();
    const file = leaveClaim(task.dataDir, task.run.id, { attemptId: other, kind: 'redo' }, 60 * 60_000);
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ retryable: true, error: expect.stringContaining('re-review') });
    expect(posts()).toHaveLength(0);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ attemptId: other, kind: 'redo' });
  });

  it.each([true, false])('a pull request comment claim settles on the comment GitHub has (landed: %s)', async (landed) => {
    const { task, authorized, posting, posts, request } = fixture();
    const body = 'Summary the user skipped.\n\nOn sample.ts:9 (outdated)\n\nExact edited body.\n\nOn sample.ts:15 (outdated)\n\nSkipped draft.';
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'closed', merged: false, head: { sha: newHead } });
      if (method === 'GET' && path === 'user') return JSON.stringify({ login: 'fixture-user' });
      if (method === 'GET' && path.startsWith(`${commentEndpoint}?since=`)) {
        return JSON.stringify(landed ? [{ id: 72, html_url: commentUrl, created_at: new Date().toISOString(), body, user: { login: 'fixture-user' } }] : []);
      }
      if (method === 'GET' && path === commentRead) return JSON.stringify({ id: 72, html_url: commentUrl, created_at: startedAt, body });
      expect(path).toBe(commentEndpoint);
      return JSON.stringify({ id: 72 });
    });
    const content = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    // That try's POST timed out after GitHub may have accepted it.
    leaveClaim(task.dataDir, task.run.id, { attemptId: other, kind: 'comment', content }, 15 * 60_000);
    const comment = { ...movedApproval, receipt: { ...movedApproval.receipt, attemptId: '012ecc4b-d0e2-459b-8887-ba543069162e', publication: 'pr-comment' as const } };
    await expect(posting.run(task, comment, authorized)).resolves.toMatchObject({ reviewUrl: commentUrl });
    expect(posts()).toHaveLength(landed ? 0 : 1);
  });

  it('a written claim GitHub still has is posted even when its readback no longer matches', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === `${endpoint}/reviews/88`) {
        return Promise.resolve(JSON.stringify({ id: 88, state: 'DISMISSED', submitted_at: startedAt, commit_id: newHead, html_url: reviewUrl }));
      }
      return fallback(...args);
    });
    leaveClaim(task.dataDir, task.run.id, { attemptId: other, reviewId: 88 }, 15 * 60_000);
    await expect(posting.run(task, approval, authorized)).resolves.toMatchObject({ reviewUrl: `${prUrl}#pullrequestreview-88` });
    expect(posts()).toHaveLength(0);
  });

  it('two copies settling the same abandoned claim post once', async () => {
    const { task, authorized, posting, posts, request } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === 'user') return Promise.resolve(JSON.stringify({ login: 'fixture-user' }));
      if (args[1] === 'GET' && args[2].startsWith(`${endpoint}/reviews?`)) return Promise.resolve('[]');
      return fallback(...args);
    });
    leaveClaim(task.dataDir, task.run.id, { attemptId: other }, 15 * 60_000);
    const second = { ...approval, receipt: { ...approval.receipt, attemptId: 'bd6a518a-9eba-4cab-b57e-d6f58a9138c1' } };
    await Promise.all([posting.run(task, approval, authorized), posting.run(task, second, authorized)]);
    expect(posts().filter(([, , path]) => path === `${endpoint}/reviews`)).toHaveLength(1);
  });

  it('Check status on a card an old claim blocked offers Post again, or Re-review once the head moved', async () => {
    const { task, posting, request } = fixture();
    const blocked = { ...approval.receipt, status: 'failed' as const, error: 'Synthetic blocked text.', failure: 'ambiguous' as const, retryable: false };
    const fallback = request.getMockImplementation()!;
    // GitHub not answering the search keeps the card uncertain: only an answer proves nothing landed.
    request.mockImplementation(async () => { throw new ReviewForgeHttpError('Server Error', 500); });
    await expect(posting.reconcile(task, { ...blocked, attemptId: other })).resolves.toBeUndefined();
    request.mockImplementation((...args) => {
      if (args[1] === 'GET' && args[2] === 'user') return Promise.resolve(JSON.stringify({ login: 'fixture-user' }));
      if (args[1] === 'GET' && args[2].startsWith(`${endpoint}/reviews?`)) return Promise.resolve('[]');
      return fallback(...args);
    });
    await expect(posting.reconcile(task, blocked)).resolves.toMatchObject({ failure: 'transient', retryable: true, error: expect.stringContaining('Nothing was posted') });
    const moved = 'b'.repeat(40);
    request.mockImplementation(async (_host, method, path) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: moved } });
      throw new Error('Unexpected forge request');
    });
    await expect(posting.reconcile(task, blocked)).resolves.toMatchObject({ failure: 'moved', retryable: true, redoHeadSha: moved });
    // A card that may have written keeps its readback: a known review ID is never offered as not posted.
    await expect(posting.reconcile(task, { ...blocked, forgeReviewId: 88 })).resolves.toBeUndefined();
  });
});

describe('hosted credentials check', () => {
  const read = (answer: () => string) => createReviewPublishTask(vi.fn(async () => answer()), undefined, async () => undefined);
  const live = () => JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });

  it('reports whether this process can read the exact pull request', async () => {
    expect(await read(live).canRead(prUrl)).toBe(true);
    expect(await read(() => { throw new ReviewForgeHttpError('not found', 404); }).canRead(prUrl)).toBe(false);
    expect(await read(() => JSON.stringify({ html_url: 'https://github.com/other-owner/other/pull/1', head: { sha: head } })).canRead(prUrl)).toBe(false);
    expect(await read(live).canRead(undefined)).toBe(false);
    expect(await read(live).canRead('https://example.invalid/not-a-pr')).toBe(false);
  });

  it('never reaches GitHub in dry-run mode', async () => {
    vi.stubEnv('CEZ_DRY_RUN', '1');
    const request = vi.fn(async () => live());
    expect(await createReviewPublishTask(request).canRead(prUrl)).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
