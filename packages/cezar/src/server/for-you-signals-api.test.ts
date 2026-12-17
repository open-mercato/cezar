import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MANAGER_TURN_TOKEN_HEADER,
  type AttentionResponse,
  type GoalChecklistItemResponse,
  type GoalDetailResponse,
  type ManagerMessagesResponse,
  type ManagerSummary,
} from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunner, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { runManagerCommand } from '../managers/manager-cli.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

// The two For you signals, server side (spec 2026-12-10-for-you, SIGNALS.md).
describe('For you signals', () => {
  let scratch: string;
  let store: RunStore;
  let app: ReturnType<typeof createApp>;
  let dispose: Array<() => void | Promise<void>>;
  let workspace: string;
  let goal: string;
  let turns: AgentRunSpec[];

  const startSession: AgentRunner['startSession'] = (spec) => {
    turns.push(spec);
    const result = Promise.resolve<AgentRunResult>({ text: 'Noted.', toolCalls: [], tokensUsed: 0 });
    return { result, end: () => {}, interrupt: () => {}, sendMessage: () => false, open: false };
  };
  const request = (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => app.request(`/api/v1${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: {
      host: '127.0.0.1',
      'content-type': 'application/json',
      ...(init.token ? { [MANAGER_TURN_TOKEN_HEADER]: init.token } : {}),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const goalPath = (suffix = '') => `/workspace/managers/${workspace}/goals/${goal}${suffix}`;
  const cli = async (args: string[]) => {
    const log = vi.fn();
    const error = vi.fn();
    const code = await runManagerCommand(args, { CEZ_API_URL: 'http://127.0.0.1', CEZ_MANAGER_ID: workspace, CEZ_GOAL_ID: goal }, {
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set('host', '127.0.0.1');
        return app.request(String(url), { ...init, headers });
      },
      log, error,
    });
    return { code, out: log.mock.calls.map(([line]) => String(line)).join('\n'), err: error.mock.calls.map(([line]) => String(line)).join('\n') };
  };
  const failedItems = async () =>
    ((await (await request('/workspace/attention')).json()) as AttentionResponse).items.filter((item) => item.kind === 'failed');
  const goalMessages = async () => ((await (await request(goalPath('/messages'))).json()) as ManagerMessagesResponse).messages;

  beforeEach(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'cezar-for-you-signals-'));
    vi.stubEnv('CEZ_HOME', join(scratch, 'cezar-home'));
    vi.stubEnv('CEZ_DRY_RUN', '1');
    vi.stubEnv('CEZ_MANAGERS', undefined);
    vi.stubEnv('CEZ_SKILLS_AUTO_UPDATE', '0');
    turns = [];
    dispose = [];
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: scratch, timeout: 5000 });
    store = RunStore.open(join(scratch, '.ai/cezar'));
    app = createApp({
      repoRoot: scratch,
      version: 'test',
      store,
      manager: { isActive: () => false } as unknown as RunManager,
      managerRunnerFor: () => ({ backend: 'claude', startSession }) as AgentRunner,
      workspaceEvents: new WorkspaceEventBus(),
      onDispose: (fn) => dispose.push(fn),
    });
    const created = await request('/workspace/managers', { body: { name: 'Shop', instructions: '', projects: 'all', cronMinutes: 0 } });
    expect(created.status).toBe(201);
    workspace = ((await created.json()) as ManagerSummary).id;
    const made = await request(`/workspace/managers/${workspace}/goals`, { body: { title: 'Faster search' } });
    expect(made.status).toBe(201);
    goal = ((await made.json()) as GoalDetailResponse).goal.id;
  });

  afterEach(async () => {
    for (const fn of dispose.reverse()) await fn();
    store.flush();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  describe('failure call', () => {
    it('marks a failed task needs-you, shows it on the attention item, and clears it', async () => {
      const run = store.createRun({ title: 'Fix the cart badge', workflow: 'quick-task', task: 't', steps: [] });
      store.updateRun(run.id, { status: 'failed', finishedAt: new Date().toISOString() });
      expect((await failedItems()).map((item) => item.failureCall)).toEqual([undefined]);

      const marked = await cli(['task', 'needs-you', '--why', 'Sign in to the CI image registry', run.id]);
      expect(marked).toMatchObject({ code: 0, err: '' });
      expect(marked.out).toContain('needs you');
      expect((await failedItems())[0]?.failureCall).toMatchObject({ call: 'needs-you', why: 'Sign in to the CI image registry' });

      expect((await cli(['task', 'retrying', run.id])).code).toBe(0);
      expect((await failedItems())[0]?.failureCall).toMatchObject({ call: 'retrying' });
      expect((await failedItems())[0]?.failureCall?.why).toBeUndefined();

      expect((await cli(['task', 'clear-call', run.id])).code).toBe(0);
      expect((await failedItems())[0]?.failureCall).toBeUndefined();
    });

    it('drops a stale call when the same task fails again', async () => {
      const run = store.createRun({ title: 'Beta build', workflow: 'quick-task', task: 't', steps: [] });
      // Recent times: a fixed date ages out of the attention list a week later.
      const firstFailure = Date.now() - 60 * 60_000;
      store.updateRun(run.id, { status: 'failed', finishedAt: new Date(firstFailure).toISOString() });
      expect((await cli(['task', 'needs-you', '--why', 'Approve the signing key', run.id])).code).toBe(0);
      expect((await failedItems())[0]?.failureCall?.call).toBe('needs-you');
      // A retry that failed again is a new failure: a new key, no call on it.
      store.updateRun(run.id, { status: 'failed', finishedAt: new Date(firstFailure + 30 * 60_000).toISOString() });
      expect((await failedItems())[0]?.failureCall).toBeUndefined();
    });

    it('refuses a task that has not failed, and needs-you without a why', async () => {
      const run = store.createRun({ title: 'Still going', workflow: 'quick-task', task: 't', steps: [] });
      store.updateRun(run.id, { status: 'running' });
      const refused = await cli(['task', 'retrying', run.id]);
      expect(refused.code).not.toBe(0);
      expect(refused.err).toContain('not failed');
      const noWhy = await cli(['task', 'needs-you', run.id]);
      expect(noWhy.code).not.toBe(0);
      expect(noWhy.err).toContain('--why');
    });
  });

  describe('ready to try', () => {
    let itemId: string;
    beforeEach(async () => {
      const added = await request(goalPath('/items'), { body: { title: 'Search results load fast' } });
      expect(added.status).toBe(201);
      itemId = ((await added.json()) as GoalChecklistItemResponse).item.id;
    });
    const verdict = (body: unknown, token?: string) => request(goalPath(`/items/${itemId}/try-verdict`), { body, ...(token ? { token } : {}) });

    it('refuses a verdict with 409 while the item is not ready to try', async () => {
      expect((await verdict({ verdict: 'good' })).status).toBe(409);
    });

    it('sets and clears Try it through the CLI, validating the target', async () => {
      const bad = await cli(['goal', 'item', 'try', itemId, '--target', 'javascript:alert(1)']);
      expect(bad.code).not.toBe(0);
      expect(bad.err).toContain('--target');
      expect((await request(goalPath(`/items/${itemId}`), { method: 'PATCH', body: { tryIt: { target: '//evil.example' } } })).status).toBe(400);

      const set = await cli(['goal', 'item', 'try', itemId, '--target', '/ws/search', '--label', 'Open search', '--note', 'Type a long query']);
      expect(set).toMatchObject({ code: 0, err: '' });
      const item = (await (await request(goalPath())).json() as GoalDetailResponse).goal.checklist?.mine?.find((entry) => entry.id === itemId);
      expect(item?.tryIt).toMatchObject({ target: '/ws/search', label: 'Open search', note: 'Type a long query' });

      expect((await cli(['goal', 'item', 'try', '--clear', itemId])).code).toBe(0);
      const cleared = (await (await request(goalPath())).json() as GoalDetailResponse).goal.checklist?.mine?.find((entry) => entry.id === itemId);
      expect(cleared?.tryIt).toBeUndefined();
    });

    it('records the user verdict without ticking, posts it in the goal chat, and refuses a manager', async () => {
      expect((await cli(['goal', 'item', 'try', itemId, '--target', 'https://preview.example.test/search'])).code).toBe(0);
      expect((await verdict({ verdict: 'good' }, 'any-turn-token')).status).toBe(403);

      const good = await verdict({ verdict: 'good' });
      expect(good.status).toBe(200);
      const body = (await good.json()) as GoalChecklistItemResponse;
      expect(body.item).toMatchObject({ done: false, tryVerdict: { verdict: 'good' } });
      expect(body.goal.checklist?.mine?.find((entry) => entry.id === itemId)?.done).toBe(false);
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user' && message.text === 'Looks good: Search results load fast')).toBe(true));

      const notYet = await verdict({ verdict: 'not-yet', note: 'Still slow on long queries' });
      expect(notYet.status).toBe(200);
      expect(((await notYet.json()) as GoalChecklistItemResponse).item).toMatchObject({ done: false, tryVerdict: { verdict: 'not-yet', note: 'Still slow on long queries' } });
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user'
        && message.text === 'Not yet: Search results load fast — Still slow on long queries')).toBe(true));

      // A new Try it asks again: the old verdict is dropped.
      expect((await cli(['goal', 'item', 'try', itemId, '--target', '/ws/search'])).code).toBe(0);
      const again = (await (await request(goalPath())).json() as GoalDetailResponse).goal.checklist?.mine?.find((entry) => entry.id === itemId);
      expect(again?.tryVerdict).toBeUndefined();
      expect(again?.done).toBe(false);
    });
  });
});
