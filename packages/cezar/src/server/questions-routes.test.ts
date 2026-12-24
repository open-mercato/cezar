import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MANAGER_TURN_TOKEN_HEADER, questionMutationResponseSchema, questionsResponseSchema } from '@open-mercato/cezar-contract';
import { resetLowDiskRetriesOnUserTurn } from '../runs/disk-guard.ts';
import { RunStore } from '../runs/store.ts';
import { runInRelayScope } from '../relay/scope.ts';
import type { RunManager } from '../workflows/run.ts';
import { fakeProvider, managerItem, taskItem, type FakeProvider } from '../questions/fake-provider.testkit.ts';
import { createApp } from './server.ts';
import type { SocketHub, TopicPublisher } from './ws.ts';
import { apiRequest } from './loopback-request.testkit.ts';

vi.mock('../core/backend-detect.ts', () => ({ detectEnvironment: async () => [] }));

// Spec 2026-11-17-questions-inbox: the workspace-level Questions routes, topic and push-badge count.
describe('Questions inbox routes', () => {
  const saved = { dry: process.env.CEZ_DRY_RUN, managers: process.env.CEZ_MANAGERS };
  let repoRoot: string;
  let store: RunStore;
  let task: FakeProvider;
  let manager: FakeProvider;

  beforeEach(() => {
    process.env.CEZ_DRY_RUN = '1';
    delete process.env.CEZ_MANAGERS;
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-questions-routes-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    task = fakeProvider('r', [taskItem('p1', 'run1', 'req1'), taskItem('p1', 'run2', 'req2', { closed: { reason: 'ended', at: new Date().toISOString() } })]);
    manager = fakeProvider('m', [managerItem('a', 'm1', { about: [{ task: 'p1/run1', ask: 'req1' }] }), managerItem('a', 'm2')]);
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    for (const [key, value] of [['CEZ_DRY_RUN', saved.dry], ['CEZ_MANAGERS', saved.managers]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const build = (socketHub?: SocketHub) =>
    createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', questionProviders: { task, manager }, ...(socketHub ? { socketHub } : {}) });
  const post = (app: ReturnType<typeof createApp>, path: string, body?: unknown) =>
    apiRequest(app, path, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const enc = encodeURIComponent;

  it('lists open and closed questions, the relayed pair once', async () => {
    const res = await apiRequest(build(), '/api/v1/workspace/questions');
    expect(res.status).toBe(200);
    const body = questionsResponseSchema.strict().parse(await res.json());
    expect(body.open.map((item) => item.key).sort()).toEqual(['m:a:m2', 'r:p1:run1:req1']);
    expect(body.open.find((item) => item.key === 'r:p1:run1:req1')!.linked?.key).toBe('m:a:m1');
    expect(body.closed.map((item) => item.key)).toEqual(['r:p1:run2:req2']);
    expect(body.counts).toEqual({ live: 2, older: 0 });
  });

  it('answers a question, and a linked manager key answers its task', async () => {
    const app = build();
    const res = await post(app, `/api/v1/workspace/questions/${enc('m:a:m1')}/answer`, { text: 'Yes' });
    expect(res.status).toBe(200);
    const body = questionMutationResponseSchema.parse(await res.json());
    expect(body.item).toMatchObject({ key: 'r:p1:run1:req1', closed: { reason: 'answered', answer: 'Yes' } });
    expect(task.calls.filter((call) => call.op === 'answer')).toHaveLength(1);
    expect(manager.items.get('m:a:m1')!.closed).toMatchObject({ answeredIn: 'task:p1/run1' });
  });

  it('logs an answer given in For you with its decision, and none without the context (#2924 review)', async () => {
    const app = build();
    const quiet = await post(app, `/api/v1/workspace/questions/${enc('m:a:m2')}/answer`, { text: 'Later' });
    expect(quiet.status).toBe(200);
    expect(await quiet.json()).not.toHaveProperty('actionId');
    const forYou = { itemKey: 'question:r:p1:run1:req1', title: 'Which library?', device: 'phone' };
    const res = await post(app, `/api/v1/workspace/questions/${enc('r:p1:run1:req1')}/answer`, { text: 'Yes', forYou });
    expect(res.status).toBe(200);
    const { actionId } = (await res.json()) as { actionId?: string };
    expect(actionId).toMatch(/^act_/);
    const history = (await (await apiRequest(app, '/api/v1/workspace/for-you/history')).json()) as { entries: Array<{ id: string; itemKey: string; kind: string; device?: string; decision: { text?: string } }> };
    expect(history.entries.filter((entry) => entry.itemKey === forYou.itemKey)).toEqual([
      expect.objectContaining({ id: actionId, kind: 'ask', device: 'phone', decision: expect.objectContaining({ text: 'Yes' }) }),
    ]);
  });

  describe('low-disk retry cap (userTurn)', () => {
    /** The task provider applies RunManager's rule to a stored run, as its Continue would.
     *  These route tests only prove the flag is set; RunManager acting on it is in low-disk-retry.test.ts. */
    const withRun = () => {
      const runId = store.createRun({ title: 't', workflow: 'quick-task', task: 't', steps: [] }).id;
      store.updateRun(runId, { lowDiskRetries: 1 });
      const answer = task.answer.bind(task);
      task.answer = async (key, text, options) => {
        resetLowDiskRetriesOnUserTurn(store, runId, options?.userTurn);
        return answer(key, text, options);
      };
      return runId;
    };
    const answer = (headers: Record<string, string>) =>
      apiRequest(build(), `/api/v1/workspace/questions/${enc('r:p1:run1:req1')}/answer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ text: 'Yes' }),
      });

    it.each([
      ['the manager turn token', { [MANAGER_TURN_TOKEN_HEADER]: 'turn-token' }],
      ['the manager-agent header', { 'x-cezar-manager-agent': 'agent-token' }],
    ])('an answer with %s keeps lowDiskRetries', async (_name, headers) => {
      const runId = withRun();
      expect((await answer(headers)).status).toBe(200);
      expect(task.calls.find((call) => call.op === 'answer')?.userTurn).toBeUndefined();
      expect(store.getRun(runId)?.lowDiskRetries).toBe(1);
    });

    it('an answer without a manager header resets lowDiskRetries', async () => {
      const runId = withRun();
      expect((await answer({})).status).toBe(200);
      expect(task.calls.find((call) => call.op === 'answer')?.userTurn).toBe(true);
      expect(store.getRun(runId)?.lowDiskRetries).toBeUndefined();
    });
  });

  it('dismisses, then 409s the closed question and 404s an unknown one', async () => {
    const app = build();
    const first = await post(app, `/api/v1/workspace/questions/${enc('m:a:m2')}/dismiss`);
    expect(first.status).toBe(200);
    expect(questionMutationResponseSchema.parse(await first.json()).item.closed?.reason).toBe('dismissed');
    const again = await post(app, `/api/v1/workspace/questions/${enc('m:a:m2')}/dismiss`);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'question already closed' });
    const missing = await post(app, `/api/v1/workspace/questions/${enc('r:p1:nope:x')}/answer`, { text: 'a' });
    expect(missing.status).toBe(404);
  });

  it('validates the body', async () => {
    const app = build();
    for (const body of [{}, { text: '   ' }, { text: 'a', extra: 1 }]) {
      expect((await post(app, `/api/v1/workspace/questions/${enc('m:a:m2')}/answer`, body)).status).toBe(400);
    }
    expect(manager.calls).toEqual([]);
  });

  it('serves task questions alone with managers off', async () => {
    process.env.CEZ_MANAGERS = '0';
    const body = questionsResponseSchema.parse(await (await apiRequest(build(), '/api/v1/workspace/questions')).json());
    expect(body.open.map((item) => item.key)).toEqual(['r:p1:run1:req1']);
  });

  it('adds live questions to the push badge', async () => {
    const body = await runInRelayScope({ deviceId: 'phone' }, async () => (await apiRequest(build(), '/api/v1/health')).json());
    expect((body as { attention?: { waiting: number } }).attention?.waiting).toBe(2);
  }, 30_000);

  it('registers the counts-only questions topic, trusted-only like host', async () => {
    const topics = new Map<string, { publisher: TopicPublisher; loopbackReadable?: boolean }>();
    build({ registerTopic: (name, publisher, options) => { topics.set(name, { publisher, loopbackReadable: options?.loopbackReadable }); return () => {}; }, attach: () => undefined, close: () => undefined });
    const topic = topics.get('questions')!;
    expect(topic.loopbackReadable ?? false).toBe(false);
    expect(await topic.publisher.snapshot()).toEqual({ live: 2, older: 0, revision: expect.any(String) });
  }, 30_000);
});
