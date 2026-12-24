import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGithubReviewForge, githubReviewRequest, type GithubReviewRequest } from './github-review-forge.ts';
import { ReviewForgeHttpError, ReviewForgeNetworkError } from './review-forge.ts';

const target = { host: 'github.com', owner: 'acme', repo: 'demo', number: 7, url: 'https://github.com/acme/demo/pull/7' };
const HEAD = 'a'.repeat(40);
const at = '2026-12-01T10:01:00Z';

/** `answers` by `METHOD endpoint`; an unexpected request fails the test. */
function setup(answers: Record<string, unknown>) {
  const request = vi.fn<GithubReviewRequest>(async (_host, method, endpoint) => {
    const key = `${method} ${endpoint}`;
    if (!(key in answers)) throw new Error(`unexpected ${key}`);
    return JSON.stringify(answers[key]);
  });
  const retried = vi.fn();
  const forge = createGithubReviewForge(request, (run) => { retried(); return run(); });
  return { forge, request, retried };
}

describe('createGithubReviewForge reads', () => {
  it('answers a pull request only when GitHub names the same one', async () => {
    const pull = { html_url: 'https://github.com/Acme/Demo/pull/7', state: 'open', merged: false, head: { sha: HEAD }, base: { sha: 'b'.repeat(40) } };
    expect(await setup({ 'GET repos/acme/demo/pulls/7': pull }).forge.pullRequest(target))
      .toEqual({ state: 'open', merged: false, headSha: HEAD, baseSha: 'b'.repeat(40) });
    expect(await setup({ 'GET repos/acme/demo/pulls/7': { ...pull, html_url: 'https://github.com/acme/other/pull/7' } }).forge.pullRequest(target)).toBeUndefined();
    expect(await setup({ 'GET repos/acme/demo/pulls/7': { message: 'odd' } }).forge.pullRequest(target)).toBeUndefined();
  });

  it('keeps a file sent without a patch', async () => {
    const { forge } = setup({ 'GET repos/acme/demo/pulls/7/files?per_page=100&page=1': [{ filename: 'a.ts', patch: '@@ -1 +1 @@' }, { filename: 'logo.png' }] });
    expect(await forge.patches(target)).toEqual({ patches: new Map([['a.ts', '@@ -1 +1 @@'], ['logo.png', undefined]]), complete: true });
  });

  it('reads the viewer and marks a pending review', async () => {
    const { forge, retried } = setup({
      'GET user': { login: 'reviewer' },
      'GET repos/acme/demo/pulls/7/reviews/17': { id: 17, state: 'PENDING', commit_id: HEAD, submitted_at: null, user: { login: 'reviewer' } },
      'GET repos/acme/demo/pulls/7/reviews?per_page=100&page=1': [{ id: 18, state: 'APPROVED', submitted_at: at }],
    });
    expect(await forge.viewer('github.com')).toBe('reviewer');
    expect(await forge.review(target, 17)).toEqual({ id: 17, pending: true, author: 'reviewer', headSha: HEAD, submittedAt: undefined });
    expect(await forge.reviews(target)).toEqual([{ id: 18, pending: false, author: undefined, headSha: undefined, submittedAt: at }]);
    expect(retried).toHaveBeenCalledTimes(3);
  });

  it('places a line comment through its own read when the list left it unplaced', async () => {
    const list = 'GET repos/acme/demo/pulls/7/reviews/17/comments?per_page=100';
    const single = { pull_request_review_id: 17, path: 'b.ts', original_line: 4, side: 'LEFT', body: 'Two' };
    const rows = [{ id: 1, path: 'a.ts', original_line: 3, side: 'RIGHT', body: 'One' }, { id: 2, path: 'b.ts', original_line: null, side: null, body: 'Two' }];
    expect(await setup({ [list]: rows, 'GET repos/acme/demo/pulls/comments/2': single }).forge.reviewComments(target, 17)).toEqual([
      { path: 'a.ts', line: 3, side: 'RIGHT', body: 'One' }, { path: 'b.ts', line: 4, side: 'LEFT', body: 'Two' },
    ]);
    expect(await setup({ [list]: rows, 'GET repos/acme/demo/pulls/comments/2': { ...single, pull_request_review_id: 18 } }).forge.reviewComments(target, 17)).toBeUndefined();
  });

  it('finds a comment by the caller’s own test', async () => {
    const row = (id: number, login: string) => ({ id, html_url: `${target.url}#issuecomment-${id}`, body: 'Done', created_at: at, user: { login } });
    const { forge } = setup({
      [`GET repos/acme/demo/issues/7/comments?since=${encodeURIComponent(at)}&per_page=100&page=1`]: [row(1, 'someone'), row(2, 'reviewer')],
    });
    expect(await forge.findComment(target, at, ({ author }) => author === 'reviewer'))
      .toEqual({ id: 2, url: `${target.url}#issuecomment-2`, body: 'Done', createdAt: at });
    expect(await forge.findComment(target, at, () => false)).toBeUndefined();
  });

  it('confirms only threads resolved on this pull request and head', async () => {
    const node = (id: string, over = {}) => ({ id, isResolved: true, pullRequest: { url: target.url, headRefOid: HEAD }, ...over });
    const { forge, retried } = setup({ 'POST graphql': { data: { nodes: [
      node('T1'), node('T2', { isResolved: false }), node('T3', { pullRequest: { url: target.url, headRefOid: 'b'.repeat(40) } }),
      node('T4', { pullRequest: { url: 'https://github.com/acme/other/pull/7', headRefOid: HEAD } }), null,
    ] } } });
    expect(await forge.resolvedThreads(target, HEAD, ['T1', 'T2', 'T3', 'T4', 'T5'])).toEqual(['T1']);
    expect(retried).toHaveBeenCalledTimes(1);
  });
});

describe('createGithubReviewForge writes', () => {
  it('sends exactly one request each, never through the read retry', async () => {
    const { forge, request, retried } = setup({
      'POST repos/acme/demo/pulls/7/reviews': { id: 17 },
      'POST repos/acme/demo/pulls/7/reviews/17/events': { id: 17 },
      'POST repos/acme/demo/issues/7/comments': { id: 70 },
      'POST graphql': { data: { resolveReviewThread: { thread: { id: 'T1', isResolved: true } } } },
    });
    const comments = [{ path: 'a.ts', line: 3, side: 'RIGHT' as const, body: 'One' }];
    expect(await forge.createReview(target, { headSha: HEAD, comments, body: 'Summary', action: 'request-changes' })).toBe(17);
    expect(await forge.createReview(target, { headSha: HEAD, comments: [] })).toBe(17);
    expect(await forge.submitReview(target, 17, 'approve')).toBe(17);
    expect(await forge.createComment(target, 'Hello')).toBe(70);
    await forge.resolveThread(target, 'T1');
    expect(request.mock.calls.map(([, , , body]) => body)).toEqual([
      { commit_id: HEAD, comments, body: 'Summary', event: 'REQUEST_CHANGES' },
      { commit_id: HEAD },
      { event: 'APPROVE' },
      { body: 'Hello' },
      expect.objectContaining({ variables: { id: 'T1' } }),
    ]);
    expect(retried).not.toHaveBeenCalled();
  });

  it('refuses a resolution GitHub did not confirm', async () => {
    const { forge } = setup({ 'POST graphql': { data: { resolveReviewThread: { thread: { id: 'T1', isResolved: false } } } } });
    await expect(forge.resolveThread(target, 'T1')).rejects.toThrow();
  });
});

describe('githubReviewRequest', () => {
  let bin: string;
  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), 'cez-review-request-'));
    vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(bin, { recursive: true, force: true });
  });
  /** A stand-in `gh` that saves its argv and stdin, then answers. */
  const gh = (stdout: string, stderr = '', exit = 0) => {
    writeFileSync(join(bin, 'out'), stdout);
    writeFileSync(join(bin, 'err'), stderr);
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" > "${bin}/argv"\ncat > "${bin}/stdin"\ncat "${bin}/out"\ncat "${bin}/err" >&2\nexit ${exit}\n`, { mode: 0o755 });
  };
  const failure = () => githubReviewRequest('github.com', 'GET', 'user').then(() => undefined, (error: unknown) => error);

  it('strips the headers and sends the body on stdin', async () => {
    gh('HTTP/2.0 201 Created\r\nContent-Type: application/json\r\n\r\n{"id":17}');
    expect(await githubReviewRequest('github.example.com', 'POST', 'repos/acme/demo/pulls/7/reviews', { body: 'Hi' })).toBe('{"id":17}');
    expect(readFileSync(join(bin, 'argv'), 'utf8').trim()).toBe('api --include --method POST --hostname github.example.com repos/acme/demo/pulls/7/reviews --input -');
    expect(readFileSync(join(bin, 'stdin'), 'utf8')).toBe('{"body":"Hi"}');
  });

  it('reads the status, wait and reason off a refusal', async () => {
    gh('HTTP/2.0 403 Forbidden\r\nRetry-After: 30\r\n\r\n{"message":"You have exceeded a secondary rate limit"}', 'gh: HTTP 403', 1);
    const limited = await failure();
    expect(limited).toBeInstanceOf(ReviewForgeHttpError);
    expect(limited).toMatchObject({ status: 403, secondaryLimit: true, forgeReason: 'You have exceeded a secondary rate limit' });
    expect((limited as ReviewForgeHttpError).retryAfterMs).toBeGreaterThan(25_000);

    gh('HTTP/2.0 422 Unprocessable Entity\r\nContent-Type: application/json\r\n\r\n{"message":"Validation Failed","errors":["Line is not in the diff",{"message":"Validation Failed"}]}', 'gh: HTTP 422', 1);
    expect(await failure()).toMatchObject({ status: 422, secondaryLimit: false, retryAfterMs: undefined, forgeReason: 'Validation Failed Line is not in the diff' });
  });

  it('tells a missing sign-in from a dead network', async () => {
    gh('', 'To get started with GitHub CLI, please run: gh auth login', 4);
    expect(await failure()).toMatchObject({ status: 401, message: 'GitHub sign-in is required.' });
    gh('', 'dial tcp: lookup api.github.com: no such host', 1);
    expect(await failure()).toBeInstanceOf(ReviewForgeNetworkError);
  });
});
