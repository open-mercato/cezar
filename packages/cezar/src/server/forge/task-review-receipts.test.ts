import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_CHAT_REQUIRED, taskReviewReceiptResponseSchema } from '@open-mercato/cezar-contract';
import { RunStore } from '../../runs/store.ts';
import type { RunManager } from '../../workflows/run.ts';
import { apiRequest } from '../loopback-request.testkit.ts';
import { createApp } from '../server.ts';
import { connectedProviderAuth } from '../provider-auth.testkit.ts';
import { REVIEW_SESSION_UNAVAILABLE } from '../../managers/review-publish-receipts.ts';
import { createReviewPublishTask } from './review-publish-task.ts';

const projectId = 'fixture-project';
const prUrl = 'https://github.com/fixture-owner/review-fixture/pull/42';
const reviewUrl = `${prUrl}#pullrequestreview-88`;
const head = 'a'.repeat(40);
const endpoint = 'repos/fixture-owner/review-fixture/pulls/42';
const sameOrigin = {
  'content-type': 'application/json', host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321',
  'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
};
const incoming = { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } };

describe('task review receipts', () => {
  let dir: string;
  let store: RunStore;
  let app: Hono;
  let request: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-task-review-'));
    const home = join(dir, 'home');
    const root = join(dir, 'repo');
    mkdirSync(home);
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    vi.stubEnv('CEZ_HOME', home);
    vi.stubEnv('CEZ_DRY_RUN', '0');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fixture-owner/review-fixture.git'], { cwd: root, timeout: 5000 });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: projectId, root, name: 'Fixture' }] }));
    store = RunStore.open(join(root, '.ai/cezar'));
    request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string, _body?: object) => {
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: head } });
      if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
      if (method === 'GET' && path === `${endpoint}/reviews/88`) return JSON.stringify({
        id: 88, state: 'APPROVED', commit_id: head, body: null, submitted_at: '2026-12-03T10:01:07.000Z', html_url: reviewUrl,
      });
      if (method === 'GET' && path === `${endpoint}/reviews/88/comments?per_page=100`) return '[]';
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
    app = createApp({
      repoRoot: root, bootProjectId: projectId, store, version: '0.0.0-test', providerAuth: connectedProviderAuth(),
      manager: { isActive: () => false, startRun: () => { throw new Error('Review publication reached an agent'); } } as unknown as RunManager,
      reviewPublishTask: createReviewPublishTask(request as never),
    });
  });

  afterEach(() => {
    store.flush();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  const runWithAsk = (preview: { kind: 'review'; prUrl?: string; body?: string; reviewHeadSha?: string }) => {
    const run = store.createRun({ id: 'review-run', title: 'Review fixture', workflow: 'review-pr', task: `Review ${prUrl}`, steps: [] });
    store.updateRun(run.id, {
      status: 'waiting', enforceReadOnly: true, referencedPullRequestUrl: prUrl, prNumber: 42,
    });
    store.recordTaskAsk(run.id, {
      requestId: 'draft', askedAt: '2026-12-03T10:00:00.000Z',
      questions: [{ header: 'Publish', question: 'Post the review on PR 42?', options: [{ label: 'Post' }, { label: 'Discard' }] }],
      preview,
    });
    return run;
  };

  const decorated = (preview: { kind: 'review'; prUrl?: string; body?: string }) => ({
    ...preview, report: `${projectId}/review-run`,
  });

  const postReceipt = (runId: string, body: unknown, headers: Record<string, string> = sameOrigin) =>
    app.request(`/api/v1/runs/${runId}/review-receipts/draft`, {
      method: 'POST', headers, body: JSON.stringify(body),
    }, incoming);

  it('posts a bodyless approval for an unpinned task card through the local gh stub', async () => {
    const run = runWithAsk({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
    const preview = decorated({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    const response = await postReceipt(run.id, { operation: 'submit', answer, preview });
    expect(response.status).toBe(200);
    const body = taskReviewReceiptResponseSchema.parse(await response.json());
    expect(body.publication.receipt).toMatchObject({
      action: 'approve', prNumber: 42, prUrl, headSha: head, liveHead: true, commentCount: 0, includesBody: false,
    });
    await vi.waitFor(() => {
      const saved = store.getRun(run.id)?.asks?.find((ask) => ask.requestId === 'draft')?.reviewPublication;
      expect(saved?.receipt).toMatchObject({ status: 'posted', reviewUrl });
    });
    expect(request.mock.calls.filter(([, method, path]) => method === 'POST' && path === `${endpoint}/reviews`))
      .toEqual([['github.com', 'POST', `${endpoint}/reviews`, { commit_id: head, event: 'APPROVE' }]]);
  });

  it('keeps review decisions off the agent-invoking task routes', async () => {
    const run = runWithAsk({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    for (const route of ['messages', 'continue']) {
      const response = await apiRequest(app, `/api/v1/runs/${run.id}/${route}`, {
        method: 'POST', headers: sameOrigin, body: JSON.stringify({ text: answer, askRequestId: 'draft' }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: REVIEW_CHAT_REQUIRED });
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('discards locally without GitHub work and refuses empty Comment', async () => {
    const run = runWithAsk({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
    const preview = decorated({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
    const empty = await postReceipt(run.id, {
      operation: 'submit', preview,
      answer: 'Publish: Post selected\nPost items: none · state: comment · body: skip',
    });
    expect(empty.status).toBe(409);
    expect(await empty.json()).toEqual({ error: 'Select the review summary or at least one comment to submit this review.' });
    const discarded = await postReceipt(run.id, {
      operation: 'submit', preview,
      answer: 'Publish: Don’t post. Publish nothing; keep the drafts local.',
    });
    expect(discarded.status).toBe(200);
    expect(taskReviewReceiptResponseSchema.parse(await discarded.json()).publication.receipt).toMatchObject({
      status: 'discarded', prNumber: 42, prUrl,
    });
    expect(request).not.toHaveBeenCalled();
  });

  describe('on a hosted cockpit with working GitHub credentials', () => {
    const hostedHeaders = {
      'content-type': 'application/json', host: 'cockpit.fixture.invalid', origin: 'https://cockpit.fixture.invalid',
      'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
    };
    const answer = 'Publish: Post selected\nPost items: none · state: approve · body: skip';
    const failedAttempt = async () => {
      vi.stubEnv('CEZ_REMOTE', '1');
      const run = runWithAsk({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
      const fallback = request.getMockImplementation() as (host: string, method: 'GET' | 'POST', path: string, body?: object) => Promise<string>;
      request.mockImplementation(async (host: string, method: 'GET' | 'POST', path: string, body?: object) => {
        if (method === 'POST' && path === `${endpoint}/reviews`) throw new Error('HTTP 422: synthetic forge rejection');
        return fallback(host, method, path, body);
      });
      const preview = decorated({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
      expect((await postReceipt(run.id, { operation: 'submit', answer, preview }, hostedHeaders)).status).toBe(200);
      const saved = await vi.waitFor(() => {
        const receipt = store.getRun(run.id)?.asks?.find((ask) => ask.requestId === 'draft')?.reviewPublication?.receipt;
        expect(receipt).toMatchObject({ status: 'failed', prUrl });
        return receipt!;
      });
      request.mockClear();
      return { run, attemptId: (saved as { attemptId: string }).attemptId };
    };

    it.each(['retry', 'redo', 'post-comment'] as const)('checks the card’s stored PR for %s instead of refusing', async (operation) => {
      const { run, attemptId } = await failedAttempt();
      const response = await postReceipt(run.id, { operation, attemptId }, hostedHeaders);
      expect(await response.clone().json()).not.toEqual({ error: REVIEW_SESSION_UNAVAILABLE });
      expect(request).toHaveBeenCalledWith('github.com', 'GET', endpoint);
    });

    it('still refuses a retry when its credentials cannot reach the stored PR', async () => {
      const { run, attemptId } = await failedAttempt();
      request.mockImplementation(async () => { throw new Error('HTTP 404: Not Found'); });
      const response = await postReceipt(run.id, { operation: 'retry', attemptId }, hostedHeaders);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: REVIEW_SESSION_UNAVAILABLE });
    });
  });

  it('refuses a forged cross-origin submit', async () => {
    const run = runWithAsk({ kind: 'review', prUrl, body: 'Exact synthetic summary.' });
    const response = await postReceipt(run.id, {
      operation: 'submit',
      answer: 'Publish: Post selected\nPost items: none · state: approve · body: skip',
      preview: decorated({ kind: 'review', prUrl, body: 'Exact synthetic summary.' }),
    }, { ...sameOrigin, origin: 'https://unrelated.fixture.invalid' });
    expect(response.status).toBe(403);
    expect(request).not.toHaveBeenCalled();
  });
});
