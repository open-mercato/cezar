import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovedReview } from '../../managers/review-publish-receipts.ts';
import { RunStore } from '../../runs/store.ts';
import { createReviewPublishTask, reviseStaleCommentsRequest, ReviewForgeHttpError, unresolvedReviewComments } from './review-publish-task.ts';

const prUrl = 'https://github.com/fixture-owner/review-fixture/pull/42';
const reviewUrl = `${prUrl}#pullrequestreview-88`;
const head = 'a'.repeat(40);
const newHead = 'b'.repeat(40);
const endpoint = 'repos/fixture-owner/review-fixture/pulls/42';
const startedAt = '2026-12-03T10:00:00.000Z';
// Right side lines 10–13: 10 context, 11–12 added, 13 context. Left side 10–12.
const patch = '@@ -10,3 +10,4 @@\n context one\n-removed line\n+added one\n+added two\n context two';

describe('unresolvedReviewComments', () => {
  const patches = new Map<string, string | undefined>([
    ['src/kept.ts', patch],
    ['src/gone.ts', '@@ -1,2 +0,0 @@\n-first\n-second'],
    ['assets/logo.png', undefined],
  ]);
  it('resolves added and context lines on the right and removed lines on the left', () => {
    expect(unresolvedReviewComments([
      { path: 'src/kept.ts', line: 10, side: 'RIGHT' },
      { path: 'src/kept.ts', line: 12, side: 'RIGHT' },
      { path: 'src/kept.ts', line: 13, side: 'RIGHT' },
      { path: 'src/kept.ts', line: 11, side: 'LEFT' },
    ], patches)).toEqual([]);
  });
  it('names a line outside every hunk and a line on the wrong side', () => {
    expect(unresolvedReviewComments([
      { path: 'src/kept.ts', line: 40, side: 'RIGHT' },
      { path: 'src/kept.ts', line: 14, side: 'LEFT' },
    ], patches)).toEqual(['src/kept.ts:40', 'src/kept.ts:14']);
  });
  it('names right-side comments on a deleted file, a file outside the diff and a file without a patch', () => {
    expect(unresolvedReviewComments([
      { path: 'src/gone.ts', line: 1, side: 'RIGHT' },
      { path: 'src/gone.ts', line: 2, side: 'LEFT' },
      { path: 'src/elsewhere.ts', line: 3, side: 'RIGHT' },
      { path: 'assets/logo.png', line: 1, side: 'RIGHT' },
    ], patches)).toEqual(['src/gone.ts:1', 'src/elsewhere.ts:3', 'assets/logo.png:1']);
  });
  it('checks both ends of a multi-line range', () => {
    expect(unresolvedReviewComments([
      { path: 'src/kept.ts', line: 12, startLine: 10, side: 'RIGHT' },
      { path: 'src/kept.ts', line: 12, startLine: 2, side: 'RIGHT' },
    ], patches)).toEqual(['src/kept.ts:12']);
  });
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cez-review-stale-'));
  vi.stubEnv('CEZ_DRY_RUN', '0');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, timeout: 5000 });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fixture-owner/review-fixture.git'], { cwd: dir, timeout: 5000 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

const approval = (items: { id: string; file: string; line: number; side?: 'LEFT' | 'RIGHT' }[], body: 'keep' | 'skip' = 'skip'): ApprovedReview => ({
  receipt: {
    status: 'posting', action: 'comment', attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e',
    startedAt, prNumber: 42, prUrl, headSha: head, report: 'review-project/review-run', commentCount: items.length, includesBody: body === 'keep',
  },
  preview: { kind: 'review', prUrl, body: 'Synthetic summary.', items: items.map((item) => ({ ...item, body: `Synthetic note ${item.id}.` })) },
  answer: `Publish: Post selected\nPost items: ${items.map(({ id }) => id).join(', ')} · state: comment · body: ${body}`,
});

function fixture(liveHead = head, postError?: Error) {
  const dataDir = join(dir, '.ai', 'cezar');
  const store = RunStore.open(dataDir);
  const run = store.createRun({ id: 'review-run', title: 'Review fixture', task: `Review ${prUrl}`, workflow: 'review-pr', steps: [] });
  store.updateRun(run.id, { status: 'done', enforceReadOnly: true, graphState: { loops: {}, taken: [], outputs: { checkout: { number: 42, head } } } });
  store.flush({ throwOnError: true });
  const task = { root: dir, dataDir, run };
  const authorized = vi.fn(async () => () => true);
  const request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string, _body?: object): Promise<string> => {
    if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', merged: false, head: { sha: liveHead }, base: { sha: 'c'.repeat(40) } });
    if (method === 'GET' && path.startsWith(`${endpoint}/files`)) return JSON.stringify([{ filename: 'src/kept.ts', patch }]);
    if (method === 'POST' && path === `${endpoint}/reviews`) {
      if (postError) throw postError;
      return JSON.stringify({ id: 88 });
    }
    if (method === 'GET' && path === `${endpoint}/reviews/88`) {
      return JSON.stringify({ id: 88, state: 'COMMENTED', commit_id: head, body: 'Synthetic summary.', submitted_at: startedAt, html_url: reviewUrl });
    }
    if (method === 'GET' && path === `${endpoint}/reviews/88/comments?per_page=100`) {
      return JSON.stringify([{ path: 'src/kept.ts', original_line: 12, side: 'RIGHT', body: 'Synthetic note in.' }]);
    }
    throw new Error(`Unexpected forge request ${method} ${path}`);
  });
  const posts = () => request.mock.calls.filter(([, method]) => method === 'POST');
  return { task, authorized, request, posts, posting: createReviewPublishTask(request) };
}

describe('stale review comments', () => {
  it('posts a review whose selected comments all resolve, exactly as before', async () => {
    const { task, authorized, posting, posts } = fixture();
    await expect(posting.run(task, approval([{ id: 'in', file: 'src/kept.ts', line: 12 }], 'keep'), authorized))
      .resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    expect(posts()).toEqual([['github.com', 'POST', `${endpoint}/reviews`, {
      commit_id: head, event: 'COMMENT', body: 'Synthetic summary.',
      comments: [{ path: 'src/kept.ts', line: 12, side: 'RIGHT', body: 'Synthetic note in.' }],
    }]]);
  });

  it('posts nothing when one selected comment sits outside the diff and names it', async () => {
    const { task, authorized, posting, posts } = fixture();
    const result = await posting.run(task, approval([
      { id: 'in', file: 'src/kept.ts', line: 12 }, { id: 'out', file: 'src/kept.ts', line: 40 }, { id: 'deleted', file: 'src/gone.ts', line: 3 },
    ]), authorized);
    expect(result).toMatchObject({
      failure: 'refused', retryable: true, staleComments: ['src/kept.ts:40', 'src/gone.ts:3'], redoHeadSha: head,
      error: expect.stringContaining('src/kept.ts:40, src/gone.ts:3'),
    });
    expect(result).not.toHaveProperty('headMoved');
    expect(posts()).toEqual([]);
  });

  it('flags a moved head and offers the revise at the current head', async () => {
    const { task, authorized, posting, posts } = fixture(newHead);
    await expect(posting.run(task, approval([{ id: 'out', file: 'src/kept.ts', line: 40 }]), authorized)).resolves.toMatchObject({
      staleComments: ['src/kept.ts:40'], headMoved: true, redoHeadSha: newHead,
      error: expect.stringContaining('The pull request changed since this review.'),
    });
    expect(posts()).toEqual([]);
  });

  it('turns GitHub’s 422 line refusal into the same suggestion, naming every selected comment', async () => {
    const refusal = new ReviewForgeHttpError('HTTP 422', 422, undefined, false, 'Unprocessable Entity Line could not be resolved');
    const { task, authorized, posting, posts } = fixture(head, refusal);
    await expect(posting.run(task, approval([{ id: 'in', file: 'src/kept.ts', line: 12 }]), authorized)).resolves.toMatchObject({
      staleComments: ['src/kept.ts:12'], retryable: true, error: expect.stringContaining('src/kept.ts:12'),
    });
    expect(posts()).toHaveLength(1);
  });

  it('keeps an unrelated 422 as the plain failure', async () => {
    const refusal = new ReviewForgeHttpError('HTTP 422', 422, undefined, false, 'Unprocessable Entity Can not approve your own pull request');
    const { task, authorized, posting } = fixture(head, refusal);
    const result = await posting.run(task, approval([{ id: 'in', file: 'src/kept.ts', line: 12 }]), authorized);
    expect(result).toMatchObject({ error: 'Unprocessable Entity Can not approve your own pull request' });
    expect(result).not.toHaveProperty('staleComments');
  });

  it('revises at the same head through the review task and releases the commit’s claim', async () => {
    const { task, authorized, posting, posts } = fixture();
    const failed = await posting.run(task, approval([{ id: 'out', file: 'src/kept.ts', line: 40 }]), authorized);
    if (!('staleComments' in failed)) throw new Error('expected a stale-comments failure');
    const receipt = { ...approval([]).receipt, commentCount: 1, ...failed, status: 'failed' as const, retryable: true };
    const resume = vi.fn((_head: { prUrl: string; headSha: string; staleComments?: string[] }) => undefined);
    await expect(posting.redo(task, receipt, authorized, resume)).resolves.toEqual({ headSha: head });
    expect(resume).toHaveBeenCalledExactlyOnceWith({ prUrl, headSha: head, staleComments: ['src/kept.ts:40'] });
    // The revised drafts can still post at this commit.
    await expect(posting.run(task, { ...approval([{ id: 'in', file: 'src/kept.ts', line: 12 }], 'keep'),
      receipt: { ...approval([{ id: 'in', file: 'src/kept.ts', line: 12 }], 'keep').receipt, attemptId: 'bd6a518a-9eba-4cab-b57e-d6f58a9138c1' } }, authorized))
      .resolves.toEqual({ reviewUrl, submittedAt: startedAt });
    expect(posts()).toHaveLength(1);
  });

  it('asks the task to re-ask on the same card with only still-valid drafts and to post nothing', () => {
    const text = reviseStaleCommentsRequest({ prUrl, headSha: newHead, staleComments: ['src/kept.ts:40'], cardId: 'synthetic-card' });
    expect(text).toContain('src/kept.ts:40');
    expect(text).toContain('SAME card id "synthetic-card"');
    expect(text).toContain('Do not post anything to GitHub.');
  });
});
