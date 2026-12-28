// A goal-chat review card on a hosted cockpit publishes with the instance's own GitHub credentials (PR #3030).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { REVIEW_SESSION_UNAVAILABLE } from '../managers/review-publish-receipts.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';
import { createReviewPublishTask, ReviewForgeHttpError } from './forge/review-publish-task.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
const managerId = 'fixture-manager';
const goalId = 'fixture-goal';
const projectId = 'fixture-project';
const runId = 'review-run';
const prUrl = 'https://github.com/fixture-owner/review-fixture/pull/42';
const endpoint = 'repos/fixture-owner/review-fixture/pulls/42';
const reviewUrl = `${prUrl}#pullrequestreview-88`;
const head = 'a'.repeat(40);
const answer = 'Publish: Post selected\nPost items: none · state: approve · body: keep';
const at = '2026-12-03T10:00:00.000Z';

const local = {
  headers: {
    'content-type': 'application/json', host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
  },
  init: { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } },
};
const hosted = {
  headers: {
    'content-type': 'application/json', host: 'cockpit.fixture.invalid', origin: 'https://cockpit.fixture.invalid',
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
  },
  init: undefined,
};

describe('goal-chat review card on a hosted cockpit', () => {
  let dir: string;
  let home: string;
  let store: RunStore;
  let app: Hono;
  let liveHead: string;
  let reachable: boolean;
  let request: ReturnType<typeof vi.fn>;

  const card = (preview: Record<string, unknown> = {}): Assistant => ({
    id: 'review-card', seq: 1, at, kind: 'assistant', turn: 'chat', streaming: false, text: '', commands: [],
    sourceTasks: [{ projectId, runId }],
    ask: {
      questions: [{ header: 'Publish', question: 'Post the synthetic review?', options: [{ label: 'Post' }, { label: 'Discard' }] }],
      preview: { kind: 'review', body: 'Synthetic summary.', prUrl, report: `${projectId}/${runId}`, ...preview },
    },
  });
  const chatFile = () => join(home, 'managers', managerId, 'goals', goalId, 'chat.ndjson');
  const boot = (message: Assistant) => {
    writeFileSync(chatFile(), `${JSON.stringify(message)}\n`);
    app = createApp({
      repoRoot: join(dir, 'repo'), bootProjectId: projectId, store, version: '0.0.0-test', providerAuth: connectedProviderAuth(),
      manager: { isActive: () => false, sendMessage: () => true, startRun: () => { throw new Error('Review publication reached an agent'); } } as unknown as RunManager,
      reviewPublishTask: createReviewPublishTask(request as never),
    });
    return message;
  };
  const submit = (cockpit: typeof local | typeof hosted, body: Record<string, unknown>) =>
    app.request(`/api/v1/workspace/managers/${managerId}/goals/${goalId}/review-receipts/review-card`, {
      method: 'POST', headers: cockpit.headers, body: JSON.stringify({ operation: 'submit', answer, ...body }),
    }, cockpit.init);
  const stored = () => readFileSync(chatFile(), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Assistant)
    .filter((message) => message.id === 'review-card').at(-1)?.reviewPublishReceipt;
  const settled = () => vi.waitFor(() => {
    const receipt = stored();
    expect(receipt?.status).toMatch(/posted|failed/);
    return receipt!;
  });
  const reviewPosts = () => request.mock.calls.filter(([, method, path]) => method === 'POST' && path === `${endpoint}/reviews`)
    .map(([, , , body]) => body);

  beforeEach(() => {
    dir = mkdtempSync(join(realpathSync(tmpdir()), 'cez-hosted-goal-'));
    home = join(dir, 'home');
    const root = join(dir, 'repo');
    mkdirSync(join(root, '.ai/cezar'), { recursive: true });
    mkdirSync(join(home, 'managers', managerId, 'goals', goalId), { recursive: true });
    vi.stubEnv('CEZ_HOME', home);
    vi.stubEnv('CEZ_DRY_RUN', '0');
    vi.stubEnv('CEZ_MANAGERS', '1');
    vi.stubEnv('CEZ_TELEMETRY', '0');
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fixture-owner/review-fixture.git'], { cwd: root, timeout: 5000 });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ projects: [{ id: projectId, root, name: 'Fixture' }] }));
    writeFileSync(join(home, 'managers.json'), JSON.stringify({ managers: [{
      id: managerId, name: 'Fixture manager', instructions: 'Synthetic.', avatar: 0, projects: [projectId], cronMinutes: 0, jobs: [],
      createdAt: at, updatedAt: at,
    }] }));
    writeFileSync(join(home, 'managers', managerId, 'goals.json'), JSON.stringify({ version: 1, goals: [{
      id: goalId, managerId, title: 'Synthetic reviews', purpose: 'Synthetic.', kind: 'ongoing', status: 'active',
      taskRefs: [{ projectId, runId, linkedAt: at }], routineRefs: [], createdAt: at, updatedAt: at,
    }] }));
    store = RunStore.open(join(root, '.ai/cezar'));
    store.createRun({ id: runId, title: 'Review fixture', workflow: 'review-pr', task: `Review ${prUrl}`, steps: [] });
    store.updateRun(runId, { status: 'waiting', enforceReadOnly: true, referencedPullRequestUrl: prUrl, prNumber: 42 });
    store.flush();
    liveHead = head;
    reachable = true;
    request = vi.fn(async (_host: string, method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => {
      if (!reachable) throw new Error('HTTP 404: Not Found');
      if (method === 'GET' && path === endpoint) return JSON.stringify({ html_url: prUrl, state: 'open', head: { sha: liveHead } });
      if (method === 'GET' && path.startsWith(`${endpoint}/files?`)) return '[]';
      if (method === 'POST' && path === `${endpoint}/reviews`) return JSON.stringify({ id: 88 });
      if (method === 'GET' && path === `${endpoint}/reviews/88`) {
        const posted = reviewPosts()[0] as Record<string, unknown> | undefined;
        return JSON.stringify({
          id: 88, state: 'APPROVED', commit_id: posted?.commit_id, body: posted?.body ?? null,
          submitted_at: '2026-12-03T10:01:07.000Z', html_url: reviewUrl,
        });
      }
      if (method === 'GET' && path === `${endpoint}/reviews/88/comments?per_page=100`) return '[]';
      throw new Error(`Unexpected forge request ${method} ${path}`);
    });
  });

  afterEach(() => {
    store.flush();
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('posts the approved selection with the instance’s own credentials', async () => {
    vi.stubEnv('CEZ_REMOTE', '1');
    const shown = boot(card()).ask!.preview!;
    expect((await submit(hosted, { preview: shown })).status).toBe(200);
    expect(await settled()).toMatchObject({ status: 'posted', headSha: head, reviewUrl });
    expect(request.mock.calls[0]).toEqual(['github.com', 'GET', endpoint]);
    expect(reviewPosts()).toEqual([{ commit_id: head, event: 'APPROVE', body: 'Synthetic summary.' }]);
  });

  it('keeps today’s refusal and the selection when its credentials cannot reach the card’s PR', async () => {
    vi.stubEnv('CEZ_REMOTE', '1');
    reachable = false;
    const shown = boot(card()).ask!.preview!;
    const response = await submit(hosted, { preview: shown });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: REVIEW_SESSION_UNAVAILABLE });
    expect(stored()).toBeUndefined();
    expect(reviewPosts()).toEqual([]);
  });

  it('checks the stored card’s PR, never the URL the request names', async () => {
    vi.stubEnv('CEZ_REMOTE', '1');
    const shown = boot(card()).ask!.preview!;
    await submit(hosted, { preview: { ...shown, prUrl: 'https://github.com/fixture-other/elsewhere/pull/7' } });
    expect(request.mock.calls[0]).toEqual(['github.com', 'GET', endpoint]);
    expect(request.mock.calls.some(([, , path]) => String(path).includes('fixture-other'))).toBe(false);
  });

  it('retries a failed attempt on the card’s stored PR', async () => {
    vi.stubEnv('CEZ_REMOTE', '1');
    const shown = boot(card()).ask!.preview!;
    const stub = request.getMockImplementation() as (...args: unknown[]) => Promise<string>;
    let limited = false;
    request.mockImplementation(async (...args: unknown[]) => {
      if (args[1] === 'POST' && !limited) {
        limited = true;
        throw new ReviewForgeHttpError('synthetic rate limit', 429, 3_600_000);
      }
      return stub(...args);
    });
    expect((await submit(hosted, { preview: shown })).status).toBe(200);
    const failed = await vi.waitFor(() => {
      const receipt = stored();
      expect(receipt).toMatchObject({ status: 'failed', failure: 'transient', retryable: true });
      return receipt as { attemptId: string };
    });
    request.mockClear();
    const retried = await app.request(`/api/v1/workspace/managers/${managerId}/goals/${goalId}/review-receipts/review-card`, {
      method: 'POST', headers: hosted.headers, body: JSON.stringify({ operation: 'retry', attemptId: failed.attemptId }),
    });
    expect(retried.status).toBe(200);
    await vi.waitFor(() => expect(stored()).toMatchObject({ status: 'posted', reviewUrl }));
    expect(request.mock.calls[0]).toEqual(['github.com', 'GET', endpoint]);
  });

  it.each([['local', local], ['hosted', hosted]] as const)(
    'after the head moved, the %s cockpit posts on the commit the card showed, never the new head',
    async (name, cockpit) => {
      if (name === 'hosted') vi.stubEnv('CEZ_REMOTE', '1');
      const shown = boot(card({ reviewHeadSha: head })).ask!.preview!;
      liveHead = 'c'.repeat(40);
      expect((await submit(cockpit, { preview: shown })).status).toBe(200);
      expect(await settled()).toMatchObject({ status: 'posted', headSha: head });
      expect(reviewPosts()).toEqual([expect.objectContaining({ commit_id: head, event: 'APPROVE' })]);
    },
  );
});
