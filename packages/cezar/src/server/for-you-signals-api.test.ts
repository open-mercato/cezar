import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GOAL_CHECKLIST_REMOVED,
  MANAGER_TURN_TOKEN_HEADER,
  type AttentionResponse,
  type ForYouHistoryActionResponse,
  type ForYouHistoryResponse,
  type ForYouResponse,
  forYouResponseSchema,
  type GoalDetailResponse,
  type ManagerMessagesResponse,
  type ManagerSummary,
} from '@open-mercato/cezar-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunner, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import { ForYouActionLog, forYouActionLine } from '../managers/for-you-history.ts';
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
      // Relative to now: a failure older than the Questions page's Older window reads as quiet.
      store.updateRun(run.id, { status: 'failed', finishedAt: new Date(Date.now() - 3_600_000).toISOString() });
      expect((await cli(['task', 'needs-you', '--why', 'Approve the signing key', run.id])).code).toBe(0);
      expect((await failedItems())[0]?.failureCall?.call).toBe('needs-you');
      // A retry that failed again is a new failure: a new key, no call on it.
      store.updateRun(run.id, { status: 'failed', finishedAt: new Date().toISOString() });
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

  describe('branch sessions (#2924 review)', () => {
    it('lists the branch\'s own task and its dispatched children, never another goal\'s tasks or children', async () => {
      const projects = (await (await request('/projects')).json()) as { projects: Array<{ id: string }> };
      const projectId = projects.projects[0]!.id;
      const made = (title: string) => store.createRun({ title, workflow: 'quick-task', task: 't', steps: [] });
      const lead = made('Speed up search');
      const child = made('Index the titles');
      store.updateRun(child.id, { dispatch: { rootRunId: lead.id, parentRunId: lead.id } });
      const grandchild = made('Cache the index');
      store.updateRun(grandchild.id, { dispatch: { rootRunId: lead.id, parentRunId: child.id } });
      // A child that another goal took over stays with that goal.
      const adopted = made('Unrelated cleanup');
      store.updateRun(adopted.id, { dispatch: { rootRunId: lead.id, parentRunId: lead.id } });
      const stranger = made('Another goal\'s work');
      expect((await request(goalPath('/tasks'), { body: { projectId, runId: lead.id } })).status).toBe(200);
      const other = ((await (await request(`/workspace/managers/${workspace}/goals`, { body: { title: 'Other goal' } })).json()) as GoalDetailResponse).goal.id;
      for (const runId of [adopted.id, stranger.id]) {
        expect((await request(`/workspace/managers/${workspace}/goals/${other}/tasks`, { body: { projectId, runId } })).status).toBe(200);
      }
      const sessions = async (runId: string) => {
        const res = await request(goalPath(`/branch-sessions?projectId=${encodeURIComponent(projectId)}&runId=${encodeURIComponent(runId)}`));
        expect(res.status).toBe(200);
        return ((await res.json()) as { sessions: Array<{ runId: string; role: string; parentRunId?: string }> }).sessions;
      };
      const listed = await sessions(lead.id);
      expect(listed.map((session) => session.runId).sort()).toEqual([lead.id, child.id, grandchild.id].sort());
      expect(listed.find((session) => session.runId === lead.id)?.role).toBe('main');
      expect(listed.find((session) => session.runId === grandchild.id)).toMatchObject({ role: 'child', parentRunId: child.id });
      // An unknown goal or workspace answers 404.
      expect((await request(`/workspace/managers/${workspace}/goals/nope/branch-sessions?projectId=${projectId}&runId=${lead.id}`)).status).toBe(404);
      expect((await request(`/workspace/managers/nope/goals/${goal}/branch-sessions?projectId=${projectId}&runId=${lead.id}`)).status).toBe(404);
    });
  });

  describe('ready to try', () => {
    let task: { projectId: string; runId: string };
    beforeEach(async () => {
      const projects = (await (await request('/projects')).json()) as { projects: Array<{ id: string }> };
      const run = store.createRun({ title: 'Search results load fast', workflow: 'quick-task', task: 't', steps: [] });
      task = { projectId: projects.projects[0]!.id, runId: run.id };
      expect((await request(goalPath('/tasks'), { body: task })).status).toBe(200);
    });
    const taskPath = (suffix: string) => goalPath(`/tasks/${task.projectId}/${task.runId}${suffix}`);
    const verdict = (body: unknown, token?: string) => request(taskPath('/try-verdict'), { body, ...(token ? { token } : {}) });
    const taskTry = async () => ((await (await request(goalPath())).json()) as GoalDetailResponse).tasks?.find((entry) => entry.runId === task.runId);

    it('refuses a verdict with 409 while the task is not ready to try', async () => {
      expect((await verdict({ verdict: 'good' })).status).toBe(409);
    });

    it('answers 410 on the removed item routes', async () => {
      const gone = await request(goalPath('/items/i1/try-verdict'), { body: { verdict: 'good' } });
      expect(gone.status).toBe(410);
      expect(await gone.json()).toEqual({ error: GOAL_CHECKLIST_REMOVED });
    });

    it('sets and clears Try it through the CLI, validating the target', async () => {
      const bad = await cli(['goal', 'task', 'try', task.runId, '--target', 'javascript:alert(1)']);
      expect(bad.code).not.toBe(0);
      expect(bad.err).toContain('--target');
      expect((await request(taskPath('/try'), { body: { tryIt: { target: '//evil.example' } } })).status).toBe(400);

      const set = await cli(['goal', 'task', 'try', task.runId, '--target', '/ws/search', '--label', 'Open search', '--note', 'Type a long query']);
      expect(set).toMatchObject({ code: 0, err: '' });
      expect((await taskTry())?.tryIt).toMatchObject({ target: '/ws/search', label: 'Open search', note: 'Type a long query' });

      expect((await cli(['goal', 'task', 'try', '--clear', task.runId])).code).toBe(0);
      expect((await taskTry())?.tryIt).toBeUndefined();
    });

    it('records the user verdict, posts it in the goal chat, and refuses a manager', async () => {
      expect((await cli(['goal', 'task', 'try', task.runId, '--target', 'https://preview.example.test/search'])).code).toBe(0);
      expect((await verdict({ verdict: 'good' }, 'any-turn-token')).status).toBe(403);

      expect((await verdict({ verdict: 'good' })).status).toBe(200);
      expect((await taskTry())?.tryVerdict).toMatchObject({ verdict: 'good' });
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user' && message.text === 'Looks good: Search results load fast')).toBe(true));

      expect((await verdict({ verdict: 'not-yet', note: 'Still slow on long queries' })).status).toBe(200);
      expect((await taskTry())?.tryVerdict).toMatchObject({ verdict: 'not-yet', note: 'Still slow on long queries' });
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user'
        && message.text === 'Not yet: Search results load fast — Still slow on long queries')).toBe(true));

      // A new Try it asks again: the old verdict is dropped.
      expect((await cli(['goal', 'task', 'try', task.runId, '--target', '/ws/search'])).code).toBe(0);
      expect((await taskTry())?.tryVerdict).toBeUndefined();
    });

    // Spec 2026-12-18-for-you-next-up: preview ready → Restart → the manager's Try it.
    it('lists a preview ready to restart, asks the manager on Restart, and a Try it replaces it', async () => {
      const forYou = async () => (await (await request('/workspace/for-you')).json()) as ForYouResponse;
      expect((await cli(['goal', 'task', 'preview-ready', task.runId, '--label', 'Preview with the new search box'])).code).toBe(0);
      const listed = (await forYou()).items.find((item) => item.kind === 'restart');
      expect(listed).toMatchObject({ title: 'Preview with the new search box', goal: { id: goal, title: 'Faster search' }, task: { runId: task.runId } });

      expect((await request(taskPath('/preview-restart'), { body: {}, token: 'any-turn-token' })).status).toBe(403);
      expect((await request(taskPath('/preview-restart'), { body: {} })).status).toBe(200);
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user' && message.text.startsWith('Restart the preview for'))).toBe(true));
      const after = await forYou();
      expect(after.items.some((item) => item.kind === 'restart')).toBe(false);
      expect(after.moving.retrying).toBe(1);
      // The phone's workspace stack reads each workspace's own counts from the same response.
      expect(forYouResponseSchema.parse(after).workspaces).toEqual([expect.objectContaining({ id: workspace, retrying: 1, briefing: expect.objectContaining({ goalsMoving: expect.any(Number) }) })]);

      expect((await cli(['goal', 'task', 'try', task.runId, '--target', '/ws/search'])).code).toBe(0);
      expect((await taskTry())?.previewReady).toBeUndefined();
      expect((await forYou()).items.map((item) => item.kind)).toContain('try');
      expect((await request(taskPath('/preview-restart'), { body: {} })).status).toBe(409);
    });

    // Spec 2026-12-18-for-you-history: an action from For you is logged, reopened, kept, and settles as the work moves on.
    it('logs a Try it verdict from For you, reopens it into For you, keeps it, and settles it on a new Try it', async () => {
      const forYou = async () => (await (await request('/workspace/for-you')).json()) as ForYouResponse;
      const history = async (query = '') => (await (await request(`/workspace/for-you/history${query}`)).json()) as ForYouHistoryResponse;
      expect((await cli(['goal', 'task', 'try', task.runId, '--target', '/ws/search', '--label', 'Open search'])).code).toBe(0);
      const item = (await forYou()).items.find((entry) => entry.kind === 'try')!;
      const context = { itemKey: item.key, title: item.title, device: 'phone', workspace: { id: workspace, name: 'Shop' }, goal: { id: goal, title: 'Faster search' }, task };
      const sent = await verdict({ verdict: 'not-yet', note: 'Still slow on long queries', forYou: context });
      const { actionId } = (await sent.json()) as { actionId?: string };
      expect(actionId).toMatch(/^act_/);

      const logged = await history();
      expect(logged.entries).toHaveLength(1);
      expect(logged.entries[0]).toMatchObject({ id: actionId, kind: 'try', device: 'phone', decision: { verdict: 'not-yet', note: 'Still slow on long queries' }, change: { changeable: true, next: 'reopen' } });
      expect(logged.changeableCount).toBe(1);
      expect(logged.goals).toEqual([{ workspaceId: workspace, goalId: goal, title: 'Faster search' }]);
      expect((await history(`?workspace=${workspace}`)).entries.map((entry) => entry.id)).toEqual([actionId]);
      expect((await history('?workspace=another-workspace')).entries).toEqual([]);
      expect((await history('?workspace=-')).entries).toEqual([]);
      expect((await forYou()).history).toMatchObject({ today: 1, changeable: 1 });
      expect((await forYou()).items.some((entry) => entry.kind === 'try')).toBe(false);

      expect((await request(`/workspace/for-you/history/${actionId}/reopen`, { body: {}, token: 'any-turn-token' })).status).toBe(403);
      const reopened = await request(`/workspace/for-you/history/${actionId}/reopen`, { body: {} });
      expect(reopened.status).toBe(200);
      expect(((await reopened.json()) as ForYouHistoryActionResponse).entry).toMatchObject({ reopened: true, change: { next: 'keep' } });
      expect((await taskTry())?.tryVerdict).toBeUndefined();
      expect((await forYou()).items.find((entry) => entry.kind === 'try')?.reopenedFrom).toMatchObject({ actionId });

      expect((await request(`/workspace/for-you/history/${actionId}/keep`, { body: {} })).status).toBe(200);
      expect((await taskTry())?.tryVerdict).toMatchObject({ verdict: 'not-yet', note: 'Still slow on long queries' });
      expect((await forYou()).items.some((entry) => entry.kind === 'try')).toBe(false);
      expect((await history()).entries[0]).toMatchObject({ change: { changeable: true, next: 'reopen' } });
      expect((await history()).entries[0]?.reopened).toBeUndefined();

      // The manager's new Try it moves it on: settled, with the new preview as its outcome.
      expect((await cli(['goal', 'task', 'try', task.runId, '--target', '/ws/search', '--label', 'Faster search box'])).code).toBe(0);
      const settled = (await history()).entries[0]!;
      expect(settled.change).toMatchObject({ changeable: false, why: 'Moved on: a new Try it' });
      expect(settled.outcomes).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'preview', state: 'ready', label: 'Faster search box' })]));
      expect((await history('?changeable=true')).entries).toEqual([]);
      expect((await request(`/workspace/for-you/history/${actionId}/reopen`, { body: {} })).status).toBe(409);
    });

    it('quotes a changed answer’s question in the chat without the details under it, and stores it whole', async () => {
      const question = 'Which widget\ncolour?\n---\nBlue matches the sample page.';
      const line = forYouActionLine({ itemKey: 'question:colour', title: 'Pick a colour', workspace: { id: workspace, name: 'Shop' }, goal: { id: goal, title: 'Faster search' } }, 'ask',
        { question, text: 'Red' }, new Date().toISOString());
      new ForYouActionLog().append(workspace, [line]);
      expect((await request(`/workspace/for-you/history/${line.id}/reopen`, { body: {} })).status).toBe(200);
      const changed = await request(`/workspace/for-you/history/${line.id}/change`, { body: { text: 'Blue' } });
      expect(changed.status).toBe(200);
      // Only the chat text is shortened: a second reopen still has the details to show.
      const { actionId } = (await changed.json()) as ForYouHistoryActionResponse;
      expect((await request(`/workspace/for-you/history/${actionId}/reopen`, { body: {} })).status).toBe(200);
      const { entries } = (await (await request('/workspace/for-you/history')).json()) as ForYouHistoryResponse;
      expect(entries.find((entry) => entry.id === actionId)?.decision.question).toBe(question);
      expect(((await (await request('/workspace/for-you')).json()) as ForYouResponse).items.find((item) => item.key === `reopen:${actionId}`))
        .toMatchObject({ title: 'Which widget colour?', questionDetails: 'Blue matches the sample page.' });
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user'
        && message.text === 'I am changing my answer to “Which widget colour?”: Blue')).toBe(true));
    });

    it('logs a hand-back, and a reopen takes it back from the manager', async () => {
      const context = { itemKey: `branch:${workspace}/${goal}/${task.projectId}/${task.runId}`, title: 'Search results load fast', workspace: { id: workspace, name: 'Shop' }, goal: { id: goal, title: 'Faster search' }, task };
      const res = await request('/workspace/for-you/hand-back', { body: { workspaceId: workspace, goalId: goal, ...task, need: 'fix-checks', forYou: context } });
      const { actionId } = (await res.json()) as { actionId: string };
      const entry = async () => ((await (await request('/workspace/for-you/history')).json()) as ForYouHistoryResponse).entries.find((candidate) => candidate.id === actionId);
      expect(await entry()).toMatchObject({ kind: 'handback', decision: { need: 'fix-checks' }, change: { changeable: true } });
      expect((await request(`/workspace/for-you/history/${actionId}/reopen`, { body: {} })).status).toBe(200);
      expect((await taskTry())?.handedBack).toBeUndefined();
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user' && message.text.includes('back; leave it to me'))).toBe(true));
      expect(await entry()).toMatchObject({ reopened: true });
    });

    it('records nothing for a request without For you context', async () => {
      expect((await cli(['goal', 'task', 'try', task.runId, '--target', '/ws/search'])).code).toBe(0);
      const res = await verdict({ verdict: 'good' });
      expect(((await res.json()) as { actionId?: string }).actionId).toBeUndefined();
      expect(((await (await request('/workspace/for-you/history')).json()) as ForYouHistoryResponse).entries).toEqual([]);
    });

    it('hands a task back to the manager: said in the chat and recorded on the task', async () => {
      const body = { workspaceId: workspace, goalId: goal, ...task, need: 'fix-checks' };
      expect((await request('/workspace/for-you/hand-back', { body, token: 'any-turn-token' })).status).toBe(403);
      const res = await request('/workspace/for-you/hand-back', { body });
      expect(res.status).toBe(200);
      expect((await res.json()) as unknown).toMatchObject({ handedBack: { need: 'fix-checks' } });
      expect((await taskTry())?.handedBack).toMatchObject({ need: 'fix-checks' });
      await vi.waitFor(async () => expect((await goalMessages()).some((message) => message.kind === 'user' && message.text.includes('get the checks on'))).toBe(true));
      expect((await request('/workspace/for-you/hand-back', { body: { ...body, runId: 'missing' } })).status).toBe(404);
    });
  });
});
