import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatPreviewKept, parsePreviewKept, type GithubReviewThreads } from '@open-mercato/cezar-contract';
import type { ApprovedReview } from '../../managers/review-publish-receipts.ts';
import { reviewPublishDir, RunStore } from '../../runs/store.ts';
import { createReviewPublishTask, resolveReviewPublishTarget } from './review-publish-task.ts';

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
  const authorized = vi.fn(async () => true);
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
    task, authorized, request, threads,
    posting: createReviewPublishTask(request, threads),
    posts: () => request.mock.calls.filter(([, method, path, body]) =>
      method === 'POST' && !(path === 'graphql' && (body as { query: string }).query.startsWith('query'))),
    confirmed: () => { state = 'CHANGES_REQUESTED'; },
    confirmThread: (sha: string) => { threadResolved = true; threadHead = sha; },
  };
}

describe('user-approved review posting action', () => {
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
      error: 'Pending review 88. Synthetic connection loss', retryable: false, forgeReviewId: 88,
    });
    await expect(posting.reconcile(task, approval.receipt)).resolves.toBeUndefined();
    const concurrent = { ...approval, receipt: { ...approval.receipt, attemptId: 'bd6a518a-9eba-4cab-b57e-d6f58a9138c1' } };
    await expect(posting.run(task, concurrent, authorized)).resolves.toMatchObject({ retryable: false });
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
    const { task, authorized, posting, posts, request, confirmed } = fixture();
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[1] === 'POST' && args[2] === `${endpoint}/reviews` && change === 'withdrawn') authorized.mockResolvedValue(false);
      if (args[1] === 'GET' && args[2] === endpoint && change === 'head moved' && posts().length) {
        return Promise.resolve(JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: 'b'.repeat(40) } }));
      }
      return fallback(...args);
    });
    expect(await posting.run(task, approval, authorized)).toMatchObject({ retryable: false, forgeReviewId: 88, error: expect.stringContaining('Pending review 88') });
    expect(posts().map(([, , path]) => path)).toEqual([`${endpoint}/reviews`]);
    expect(await posting.reconcile(task, approval.receipt)).toBeUndefined();
    confirmed();
    expect(await posting.reconcile(task, approval.receipt)).toMatchObject({ reviewUrl, submittedAt: startedAt });
    expect(posts()).toHaveLength(1);
  });

  it.each(['withdrawn', 'head moved'] as const)('rechecks authority and target before each selected thread write (%s)', async (change) => {
    const { task, authorized, posting, posts, request } = fixture();
    const another = 'PRRT_unselected';
    const selected = { ...approval, answer: approval.answer.replace(JSON.stringify([threadId]), JSON.stringify([threadId, another])) };
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => {
      if (args[2] === 'graphql' && (args[3] as { variables: { id: string } }).variables.id === threadId && change === 'withdrawn') {
        authorized.mockResolvedValue(false);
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

  it.each(['legacy', 'quoted'] as const)('posts an exact selected comment with ID none (%s)', async (wire) => {
    const { task, authorized, posting, posts, request } = fixture();
    const preview = { ...approval.preview, items: [
      { id: 'none', file: 'sample.ts', line: 9, side: 'LEFT' as const, body: 'Original legacy draft.' },
      ...approval.preview.items!.slice(1),
    ] };
    const selection = formatPreviewKept(preview, ['none'], 'approve', 'skip')!;
    const answer = `Publish: Post selected\nReview draft edits: [{"id":"none","body":"Edited legacy draft."}]\n${wire === 'legacy' ? selection.replace('"none"', 'none') : selection}`;
    const chosen = { receipt: { ...approval.receipt, action: 'approve' as const }, preview, answer };
    const fallback = request.getMockImplementation()!;
    request.mockImplementation((...args) => args[2] === `${endpoint}/reviews/88`
      ? Promise.resolve(JSON.stringify({ id: 88, state: 'APPROVED', submitted_at: startedAt, commit_id: head, html_url: reviewUrl }))
      : fallback(...args));
    expect(await posting.run(task, chosen, authorized)).toMatchObject({ reviewUrl });
    expect(posts()[0]?.[3]).toEqual({
      commit_id: head, event: 'APPROVE', comments: [{ path: 'sample.ts', line: 9, side: 'LEFT', body: 'Edited legacy draft.' }],
    });
    expect(selection).toContain('Post items: "none"');
    const empty = formatPreviewKept(preview, [], 'approve', 'skip')!;
    expect(parsePreviewKept(empty, preview)?.kept).toEqual([]);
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
