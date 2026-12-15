import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goalItemRemovalRequestResponseSchema, MANAGER_TURN_TOKEN_HEADER, type ManagerMessage } from '@open-mercato/cezar-contract';
import type { AgentEvent, AgentRunner, AgentRunSpec, AgentSession } from '../core/agent-runner.ts';
import type { RunRecord } from '../runs/store.ts';
import { goalsRoutinesRoutes } from '../server/goals-routes.ts';
import { mayCancelGoalItemRun } from './goal-item-removal.ts';
import { ManagerEngine } from './engine.ts';
import { GoalsStore } from './goals-store.ts';
import { ManagerStore } from './store.ts';

const at = '2026-01-02T03:04:05.000Z';
const worker = { projectId: 'demo', runId: 'linked-worker' };
const unrelated = { projectId: 'demo', runId: 'unrelated-worker' };
const target = (runId: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  id: runId, title: runId, task: runId, workflow: 'quick-task', status: 'running', createdAt: at, steps: [], ...extra,
} as RunRecord);

describe('goal checklist removal intake and scoped manager turn', () => {
  let home: string;
  let engine: ManagerEngine | undefined;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-item-removal-'));
    vi.stubEnv('CEZ_HOME', home);
  });

  afterEach(async () => {
    await engine?.shutdown();
    engine = undefined;
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  async function setup() {
    const goals = new GoalsStore(() => {});
    const store = new ManagerStore(() => {});
    const runs: RunRecord[] = [];
    const turns: AgentRunSpec[] = [];
    const finish: Array<(text?: string) => void> = [];
    const runner = {
      backend: 'claude',
      startSession(spec: AgentRunSpec, emit?: (event: AgentEvent) => void) {
        turns.push(spec);
        let done!: () => void;
        const result = new Promise((resolve) => { done = () => resolve({ text: '', toolCalls: [], tokensUsed: 0 }); });
        finish.push((text) => {
          if (text) emit?.({ type: 'text', text });
          done();
        });
        return { result, sendMessage: () => false, end: done, interrupt: done, open: true } as unknown as AgentSession;
      },
    } as unknown as AgentRunner;
    const project = { id: 'demo', name: 'Demo', root: home, available: true, runs: () => runs, automationFailures: () => [] };
    let beforeCancel: (() => void) | undefined;
    const forward = vi.fn(async (path: string, init?: RequestInit) => {
      const match = /\/runs\/([^/]+)\/cancel$/.exec(path);
      if (!match) return Response.json({ ok: true });
      const run = runs.find((entry) => entry.id === match[1]);
      if (!run) return Response.json({ error: 'run not found' }, { status: 404 });
      const input = JSON.parse(String(init?.body)) as { onlyRun?: boolean };
      await Promise.resolve();
      beforeCancel?.();
      if (input.onlyRun && !mayCancelGoalItemRun('demo', run)) return Response.json({ error: 'Link changed' }, { status: 409 });
      if (run.status === 'done') return Response.json({ cancelled: false });
      run.status = 'cancelled';
      if (!input.onlyRun) {
        for (const child of runs.filter((entry) => entry.dispatch?.parentRunId === run.id)) child.status = 'cancelled';
      }
      return Response.json({ cancelled: true });
    });
    const manager = engine = new ManagerEngine({
      store, goalsStore: goals, emit: () => {}, projects: async () => [project],
      github: {
        list: async () => ({ available: true, issues: [], prs: [] }),
        refStatus: async () => ({ available: true, prs: {}, issues: {}, recheckAfterMs: null }),
      },
      defaultRunner: async () => 'claude', accountError: async () => null, costVisible: () => false,
      runnerFor: () => runner, request: forward,
    });
    const created = await manager.create({ instructions: 'Maintain the demo goal', projects: 'all', cronMinutes: 0 });
    if ('error' in created) throw new Error(created.error);
    const id = created.id;
    const goal = goals.create(id, { title: 'Ship the demo' }, at);
    const other = goals.create(id, { title: 'Keep another goal' }, at);
    const item = goals.addChecklistItem(id, goal.id, { title: 'Verify the callback', task: worker, addedBy: 'user' }, at);
    if (!item || 'error' in item) throw new Error('checklist fixture unavailable');
    runs.push(
      target(worker.runId, { startedByManager: { id, name: created.name } }),
      target(unrelated.runId, { startedByManager: { id, name: created.name }, dispatch: { parentRunId: worker.runId } as RunRecord['dispatch'] }),
    );
    const app = goalsRoutinesRoutes({
      managerStore: store, goalsStore: goals, requireManagers: async (_c, next) => { await next(); },
      projectSources: async () => [{ projectId: project.id, dataDir: join(project.root, '.ai/cezar'), runs }],
      setAutomationEnabled: async () => false,
      goalWriteRefusal: manager.goalWriteRefusal.bind(manager),
      requestItemRemoval: manager.requestGoalItemRemoval.bind(manager),
      completeItemRemoval: manager.completeGoalItemRemoval.bind(manager),
    });
    const base = `/workspace/managers/${id}/goals`;
    const post = (path: string, body: unknown, token?: string) => app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { [MANAGER_TURN_TOKEN_HEADER]: token } : {}) },
      body: JSON.stringify(body),
    });
    return {
      manager, id, goal, other, item: item.item, goals, store, runs, turns, finish, forward,
      onCancel: (hook: () => void) => { beforeCancel = hook; },
      request: (itemId = item.item.id, body: unknown = {}, token?: string) =>
        post(`${base}/${goal.id}/items/${encodeURIComponent(itemId)}/removal`, body, token),
      complete: (requestId: string, token?: string, goalId = goal.id) =>
        post(`${base}/${goalId}/complete-item-removal`, { requestId }, token),
      detail: async () => (await app.request(`${base}/${goal.id}`)).json(),
      users: (): Array<Extract<ManagerMessage, { kind: 'user' }>> =>
        goals.allMessages(id, goal.id).filter((message) => message.kind === 'user'),
      watchTaskQuestion: () => {
        const askId = randomUUID();
        store.persistMessage(id, {
          kind: 'assistant', id: askId, seq: store.nextSeq(id), at, turn: 'chat', streaming: false, commands: [],
          text: 'What should happen to [[task:demo/linked-worker]]?',
          ask: { questions: [{ header: 'Next', question: 'What should happen?', options: [{ label: 'Keep' }, { label: 'Stop' }] }] },
        });
        return () => store.message(id, askId);
      },
    };
  }

  it('keeps the row and live work on confirmation, sends one scoped turn, then stops only the exact work before removal', async () => {
    const fixture = await setup();
    const [first, duplicate] = await Promise.all([fixture.request(), fixture.request()]);
    expect(first.status).toBe(200);
    expect(duplicate.status).toBe(200);
    const accepted = goalItemRemovalRequestResponseSchema.parse(await first.json());
    expect(await duplicate.json()).toEqual(accepted);
    expect(accepted.request).toMatchObject({ itemId: fixture.item.id, tasks: [worker], status: 'pending' });
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.mine).toEqual([fixture.item]);
    expect(fixture.runs.map((run) => run.status)).toEqual(['running', 'running']);
    expect(fixture.users()).toHaveLength(1);
    const message = fixture.users()[0]!;
    expect(message).toMatchObject({ sourceTasks: [worker], checklistRemoval: accepted.request });
    expect(message.text).toContain('Verify the callback');
    expect(message.text).toContain('[[task:demo/linked-worker]]');
    expect(fixture.store.messages(fixture.id)).toEqual([]);
    expect(await fixture.detail()).toMatchObject({ goal: { checklistRemovals: [accepted.request] } });
    expect(new GoalsStore(() => {}).message(fixture.id, fixture.goal.id, message.id)).toMatchObject({ checklistRemoval: accepted.request });
    expect(fixture.forward.mock.calls.some(([path]) => path.endsWith('/cancel'))).toBe(false);

    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    const turn = fixture.turns[0]!;
    expect(turn.env).toMatchObject({ CEZ_GOAL_ID: fixture.goal.id, CEZ_MANAGER_ID: fixture.id });
    expect(turn.userPrompt).toContain('[cez-manager:item-removal]');
    expect(turn.userPrompt).toContain(`cez-manager goal item complete-removal ${message.id}`);
    const token = turn.env?.CEZ_MANAGER_TURN_TOKEN;
    expect(token).toBeTruthy();
    expect((await fixture.complete(message.id)).status).toBe(403);
    expect((await fixture.complete(randomUUID(), token)).status).toBe(403);
    expect((await fixture.complete(message.id, token, fixture.other.id)).status).toBe(403);
    expect(await fixture.manager.cancelTask(fixture.id, unrelated, token)).toMatchObject({ status: 403 });

    const ask = fixture.watchTaskQuestion();
    const completed = await fixture.complete(message.id, token);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toEqual({ ok: true });
    expect(fixture.forward.mock.calls.filter(([path]) => path.endsWith('/cancel'))).toEqual([
      ['/api/v1/p/demo/runs/linked-worker/cancel', expect.objectContaining({ body: expect.stringContaining('"onlyRun":true') })],
    ]);
    expect(fixture.runs.map((run) => run.status)).toEqual(['cancelled', 'running']);
    expect(ask()).toMatchObject({ askStale: { why: 'manager-acted', detail: 'you cancelled that task since' } });
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.mine).toEqual([]);
    expect(fixture.goals.get(fixture.id, fixture.other.id)).toEqual(fixture.other);
    expect((await fixture.request()).status).toBe(200);
    fixture.finish[0]!('Removed the requested checklist item.');
    await vi.waitFor(() => expect(fixture.manager.inFlight()).toBe(0));
    expect(fixture.turns).toHaveLength(1);
    expect(fixture.goals.allMessages(fixture.id, fixture.goal.id).at(-1)).toMatchObject({ kind: 'assistant', text: 'Removed the requested checklist item.' });
    expect(await fixture.detail()).not.toHaveProperty('goal.checklistRemovals');
  });

  it('keeps a derived item when cancellation is refused, and uses the same message for an explicit retry', async () => {
    const fixture = await setup();
    fixture.runs[1]!.startedByManager = undefined;
    fixture.goals.linkTask(fixture.id, fixture.goal.id, unrelated, at);
    const itemId = 'task:demo/unrelated-worker';
    const sent = await fixture.request(itemId);
    expect(sent.status).toBe(200);
    const message = fixture.users()[0]!;
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    const refused = await fixture.complete(message.id, fixture.turns[0]!.env?.CEZ_MANAGER_TURN_TOKEN);
    expect(refused.status).toBe(403);
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.dismissed).toBeUndefined();
    expect(fixture.forward.mock.calls.some(([path]) => path.endsWith('/cancel'))).toBe(false);
    fixture.finish[0]!('I need permission to stop the linked task.');
    await vi.waitFor(() => expect(fixture.manager.inFlight()).toBe(0));
    const failed = fixture.users()[0]!.checklistRemoval!;
    expect(failed.status).toBe('failed');
    expect((await fixture.request(itemId)).status).toBe(409);
    await fixture.manager.update(fixture.id, { cancelAnyTask: true });
    const [retried, duplicate] = await Promise.all([
      fixture.request(itemId, { retry: failed.attemptId }), fixture.request(itemId, { retry: failed.attemptId }),
    ]);
    expect(retried.status).toBe(200);
    expect(await duplicate.json()).toEqual(await retried.json());
    expect(fixture.users()).toHaveLength(1);
    expect(fixture.users()[0]!.id).toBe(message.id);
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(2));
    expect((await fixture.complete(message.id, fixture.turns[1]!.env?.CEZ_MANAGER_TURN_TOKEN)).status).toBe(200);
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.dismissed).toEqual({ [itemId]: true });
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.taskRefs).toHaveLength(1);
  });

  it('refuses forged task targets and makes no receipt if an inactive manager cannot wake', async () => {
    const fixture = await setup();
    expect((await fixture.request(undefined, { task: unrelated })).status).toBe(400);
    expect((await fixture.request(undefined, {}, randomUUID())).status).toBe(403);
    expect((await fixture.request('task:demo/unrelated-worker')).status).toBe(404);
    fixture.store.update(fixture.id, (manager) => ({ ...manager, inactive: { since: at } }));
    expect((await fixture.request()).status).toBe(409);
    expect(fixture.users()).toEqual([]);
    expect(fixture.turns).toEqual([]);
  });

  it('dismisses a saved gap after its exact linked task settles, and keeps other fields', async () => {
    const fixture = await setup();
    fixture.runs[1]!.status = 'review';
    const gap = { id: 'gap-7', title: 'Verify the fallback', taskRef: { ...unrelated, linkedAt: at } };
    fixture.goals.update(fixture.id, fixture.goal.id, { checklist: { gaps: [gap], ticked: { 'gap:gap-7': true } } }, at);
    const sent = await fixture.request('gap:gap-7');
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ request: { kind: 'gap', done: true, tasks: [unrelated] } });
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    expect((await fixture.complete(fixture.users()[0]!.id, fixture.turns[0]!.env?.CEZ_MANAGER_TURN_TOKEN)).status).toBe(200);
    expect(fixture.forward.mock.calls.some(([path]) => path.endsWith('/cancel'))).toBe(false);
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist).toMatchObject({
      mine: [fixture.item], gaps: [gap], ticked: { 'gap:gap-7': true }, tickedAt: { 'gap:gap-7': at },
      dismissed: { 'gap:gap-7': true },
    });
  });

  it('resolves a Done pull-request row with its exact goal tasks and checks permission before stopping any', async () => {
    const fixture = await setup();
    const prUrl = 'https://github.com/example/demo/pull/42';
    const owner = { id: fixture.id, name: 'Demo manager' };
    const implementing = target('implementing', { title: 'Verify checkout', startedByManager: owner, pullRequestUrl: prUrl, prEnded: { number: 42, state: 'merged', at } });
    const reviewing = target('reviewing', { title: 'Review checkout', workflow: 'review', pullRequestUrl: prUrl });
    fixture.runs.push(implementing, reviewing);
    fixture.goals.linkTask(fixture.id, fixture.goal.id, { projectId: 'demo', runId: implementing.id }, at);
    fixture.goals.linkTask(fixture.id, fixture.goal.id, { projectId: 'demo', runId: reviewing.id }, at);
    const sent = await fixture.request('pr:demo#42');
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ request: { kind: 'pr', done: true, tasks: [
      { projectId: 'demo', runId: implementing.id }, { projectId: 'demo', runId: reviewing.id },
    ] } });
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    expect((await fixture.complete(fixture.users()[0]!.id, fixture.turns[0]!.env?.CEZ_MANAGER_TURN_TOKEN)).status).toBe(403);
    expect(fixture.forward.mock.calls.some(([path]) => path.endsWith('/cancel'))).toBe(false);
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.dismissed).toBeUndefined();
  });

  it('resolves a pull-request row whose only open item is a dispatched child inheriting the PR', async () => {
    const fixture = await setup();
    const owner = { id: fixture.id, name: 'Demo manager' };
    const lead = target('lead', { title: 'Ship checkout', startedByManager: owner, pullRequestUrl: 'https://github.com/example/demo/pull/77' });
    const child = target('child', { title: 'Fix checkout copy', dispatch: { parentRunId: lead.id, rootRunId: lead.id } as RunRecord['dispatch'] });
    fixture.runs.push(lead, child);
    fixture.goals.linkTask(fixture.id, fixture.goal.id, { projectId: 'demo', runId: lead.id }, at);
    fixture.goals.addChecklistItem(fixture.id, fixture.goal.id, { title: 'Fix checkout copy', task: { projectId: 'demo', runId: child.id }, addedBy: 'user' }, at);
    const sent = await fixture.request('pr:demo#77');
    expect(sent.status).toBe(200);
    expect(await sent.json()).toMatchObject({ request: { kind: 'pr', tasks: [{ projectId: 'demo', runId: lead.id }] } });
  });

  it('refuses a pull-request row that an open checklist item already carries', async () => {
    const fixture = await setup();
    const prUrl = 'https://github.com/example/demo/pull/43';
    const owned = target('owned', { title: 'Fix the callback', pullRequestUrl: prUrl });
    fixture.runs.push(owned);
    fixture.goals.linkTask(fixture.id, fixture.goal.id, { projectId: 'demo', runId: owned.id }, at);
    fixture.goals.addChecklistItem(fixture.id, fixture.goal.id, { title: 'Fix the callback', task: { projectId: 'demo', runId: owned.id }, addedBy: 'user' }, at);
    expect((await fixture.request('pr:demo#43')).status).toBe(404);
    expect(fixture.turns).toEqual([]);
  });

  it('marks a queued removal failed if the manager is deactivated before waking', async () => {
    const fixture = await setup();
    fixture.manager.sendGoalMessage(fixture.id, fixture.goal.id, 'Hold the current turn');
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    expect((await fixture.request()).status).toBe(200);
    await fixture.manager.update(fixture.id, { active: false });
    await vi.waitFor(() => expect(fixture.manager.inFlight()).toBe(0));
    expect(fixture.turns).toHaveLength(1);
    expect(await fixture.detail()).toMatchObject({ goal: {
      checklistRemovals: [{ itemId: fixture.item.id, status: 'failed' }],
      checklist: { mine: [fixture.item] },
    } });
    expect(fixture.runs[0]?.status).toBe('running');
  });

  it('rechecks the link inside the cancellation route after the project has loaded', async () => {
    const fixture = await setup();
    const ask = fixture.watchTaskQuestion();
    expect((await fixture.request()).status).toBe(200);
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    fixture.onCancel(() => {
      fixture.goals.updateChecklistItem(fixture.id, fixture.goal.id, fixture.item.id, { task: unrelated }, at);
    });
    const refused = await fixture.complete(fixture.users()[0]!.id, fixture.turns[0]!.env?.CEZ_MANAGER_TURN_TOKEN);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'Link changed' });
    expect(ask()).not.toHaveProperty('askStale');
    expect(fixture.runs.map((run) => run.status)).toEqual(['running', 'running']);
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.mine?.[0]?.task).toEqual(unrelated);
  });

  it('does not record a cancellation when the linked task settles during forwarding', async () => {
    const fixture = await setup();
    const ask = fixture.watchTaskQuestion();
    expect((await fixture.request()).status).toBe(200);
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    fixture.onCancel(() => { fixture.runs[0]!.status = 'done'; });

    const completed = await fixture.complete(fixture.users()[0]!.id, fixture.turns[0]!.env?.CEZ_MANAGER_TURN_TOKEN);
    expect(completed.status).toBe(200);
    expect(fixture.forward.mock.calls.some(([path]) => path.endsWith('/cancel'))).toBe(true);
    expect(fixture.runs[0]?.status).toBe('done');
    expect(ask()).not.toHaveProperty('askStale');
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.mine).toEqual([]);
  });

  it('refuses work relinked while the manager turn waited', async () => {
    const fixture = await setup();
    expect((await fixture.request()).status).toBe(200);
    await vi.waitFor(() => expect(fixture.turns).toHaveLength(1));
    fixture.goals.updateChecklistItem(fixture.id, fixture.goal.id, fixture.item.id, { task: unrelated }, at);
    const refused = await fixture.complete(fixture.users()[0]!.id, fixture.turns[0]!.env?.CEZ_MANAGER_TURN_TOKEN);
    expect(refused.status).toBe(409);
    expect(fixture.forward.mock.calls.some(([path]) => path.endsWith('/cancel'))).toBe(false);
    expect(fixture.goals.get(fixture.id, fixture.goal.id)?.checklist?.mine?.[0]?.task).toEqual(unrelated);
  });
});
