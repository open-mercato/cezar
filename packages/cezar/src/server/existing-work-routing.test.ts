import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MANAGER_TURN_TOKEN_HEADER,
  goalMessageResponseSchema,
  managerMessagesResponseSchema,
  managerSendResponseSchema,
} from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentSession } from '../core/agent-runner.ts';
import { ManagerStore } from '../managers/store.ts';
import { RunStore, type RunRecord } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';

const { pullRequest } = vi.hoisted(() => ({ pullRequest: vi.fn() }));
vi.mock('./forge/github.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('./forge/github.ts')>(),
  fetchPrRoutingInfo: pullRequest,
}));

const SHOP = 'shop';
const BASE = '/api/v1/workspace/managers';
const REPORTED = 'fix conflict in 2641';
const pr = (headRef = 'cez/owner') => ({ headRef, state: 'open' });

describe('user instructions addressed to existing work', () => {
  let scratch: string;
  let store: RunStore;
  let app: ReturnType<typeof createApp>;
  let managerId: string;
  let dispose: Array<() => void>;
  const live = vi.fn<RunManager['sendMessage']>();
  const resume = vi.fn<RunManager['continueRun']>();
  const start = vi.fn<RunManager['startRun']>();
  const startManager = vi.fn(() => ({
    result: Promise.resolve({ text: '', toolCalls: [], tokensUsed: 0 }),
    sendMessage: () => true,
    end: () => undefined,
    interrupt: () => undefined,
    open: true,
  }) as unknown as AgentSession);

  const request = (path: string, body?: unknown, headers?: Record<string, string>) => app.request(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { host: '127.0.0.1', 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const workspace = () => `${BASE}/${managerId}`;
  const send = (body: { text: string; propose?: true; routeOnly?: true; askId?: string; idempotencyKey?: string }, headers?: Record<string, string>) =>
    request(`${workspace()}/messages`, body, headers);
  const goal = async (title: string, projects?: string[]) => {
    const response = await request(`${workspace()}/goals`, { title, kind: 'ongoing', ...(projects ? { projects } : {}) });
    expect(response.status).toBe(201);
    return ((await response.json()) as { goal: { id: string } }).goal.id;
  };
  const run = (title: string, fields: Partial<RunRecord> = {}) => {
    const created = store.createRun({ title, task: 'Fixture task', workflow: 'quick-task', runner: 'claude', steps: [] });
    store.updateRun(created.id, { status: 'done', ...fields });
    return created.id;
  };
  const link = async (goalId: string, runId: string) => {
    expect((await request(`${workspace()}/goals/${goalId}/tasks`, { projectId: SHOP, runId })).status).toBe(200);
  };
  const messages = async (goalId?: string) => {
    const path = goalId ? `${workspace()}/goals/${goalId}/messages` : `${workspace()}/messages`;
    const response = await request(path);
    expect(response.status).toBe(200);
    return managerMessagesResponseSchema.parse(await response.json()).messages;
  };
  const routed = async (response: Response) => {
    expect(response.status).toBe(200);
    const result = managerSendResponseSchema.parse(await response.json()).routing;
    if (result?.kind !== 'assistant') throw new Error('Expected a persisted routing reply');
    return result;
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    scratch = mkdtempSync(join(tmpdir(), 'cezar-work-routing-'));
    const root = join(scratch, 'shop');
    mkdirSync(root);
    vi.stubEnv('CEZ_HOME', join(scratch, 'home'));
    vi.stubEnv('CEZ_DRY_RUN', '1');
    vi.stubEnv('CEZ_MANAGERS', undefined);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root, timeout: 5000 });
    store = RunStore.open(join(root, '.ai/cezar'));
    pullRequest.mockResolvedValue(pr());
    live.mockImplementation((id) => store.getRun(id)?.status === 'running');
    resume.mockReturnValue({ ok: true });
    start.mockImplementation((workflow, input) => store.createRun({ title: input.task, task: input.task, workflow: workflow.name, steps: [] }));
    dispose = [];
    app = createApp({
      repoRoot: root, bootProjectId: SHOP, store, version: 'test',
      manager: {
        isActive: () => false, sendMessage: live, enqueueMessage: () => undefined, deferMessage: () => false,
        continueRun: resume, startRun: start,
      } as unknown as RunManager,
      managerRunnerFor: () => ({ backend: 'claude', startSession: startManager }) as unknown as AgentRunner,
      onDispose: (fn) => dispose.push(fn),
    });
    const response = await request(BASE, { name: 'Shop', instructions: '', projects: 'all', cronMinutes: 0 });
    expect(response.status).toBe(201);
    managerId = ((await response.json()) as { id: string }).id;
  });

  afterEach(async () => {
    for (const fn of dispose.reverse()) await fn();
    store.flush();
    vi.unstubAllEnvs();
    rmSync(scratch, { recursive: true, force: true });
  });

  it('routes the exact Today input to the uniquely owned PR and continues it once across a retry', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const runId = run('Repair checkout', { prNumber: 2641 });
    await link(goalId, runId);
    const body = { text: REPORTED, routeOnly: true as const, idempotencyKey: '0190f5d6-1c2b-7a3d-8e4f-5a6b7c8d9f41' };
    const [first, retry] = await Promise.all([send(body), send(body)]);
    const reply = await routed(first);
    expect(await routed(retry)).toEqual(reply);
    expect(reply).toMatchObject({
      text: `Sent to Repair checkout in Safer checkout\n\n[[task:shop/${runId}]]`,
      sourceTasks: [{ projectId: SHOP, runId }],
    });
    expect(live).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledExactlyOnceWith(runId, expect.objectContaining({ text: REPORTED }));
    expect(await messages(goalId)).toMatchObject([{ kind: 'user', text: REPORTED }, { kind: 'assistant', text: reply.text }]);
    expect(await messages()).toMatchObject([{ kind: 'user', text: REPORTED }, { kind: 'assistant', text: reply.text }]);
    expect(start).not.toHaveBeenCalled();
    expect(startManager).not.toHaveBeenCalled();
  });

  it('prefers the fix task even when a review task has the stronger PR declaration', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const fix = run('Repair checkout', { prNumber: 2641, status: 'running' });
    const review = run('Review checkout', { workflow: 'review', pullRequestUrl: 'https://github.com/acme/shop/pull/2641' });
    await link(goalId, fix);
    await link(goalId, review);
    await routed(await send({ text: 'Resolve conflict on #2641', propose: true }));
    expect(live).toHaveBeenCalledExactlyOnceWith(fix, [{ type: 'text', text: 'Resolve conflict on #2641' }], {});
    expect(resume).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('uses the PR head even when the owner has no recorded PR number', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const fix = run('Repair checkout', { branch: 'cez/owner' });
    const old = run('Earlier repair', { prNumber: 2641, branch: 'cez/old' });
    await link(goalId, fix);
    await link(goalId, old);
    expect((await routed(await send({ text: 'Fix conflict on [[pr:shop/2641]]' }))).sourceTasks).toEqual([{ projectId: SHOP, runId: fix }]);
    expect(pullRequest).toHaveBeenCalledWith(expect.stringContaining('shop'), 2641);
    expect(resume).toHaveBeenCalledExactlyOnceWith(fix, expect.anything());
  });

  it('asks for a target when the bare conflict instruction cannot be verified', async () => {
    pullRequest.mockResolvedValue(undefined);
    await goal('Safer checkout', [SHOP]);
    const reply = await routed(await send({ text: REPORTED, propose: true }));
    expect(reply.text).toContain('Which existing task or goal should handle it?');
    expect((await messages()).map(({ kind }) => kind)).toEqual(['user', 'assistant']);
    expect(start).not.toHaveBeenCalled();
    expect(startManager).not.toHaveBeenCalled();
  });

  it('offers only an explicit quick-task fallback in the matching goal when a PR has no owner', async () => {
    const target = await goal('Safer checkout', [SHOP]);
    await goal('Unrelated empty goal');
    const quick = await goal('Quick tasks', [SHOP]);
    const question = await routed(await send({ text: REPORTED, routeOnly: true }));
    expect(question.text).toContain('has no owning task');
    expect(question.ask?.questions[0]?.options.map(({ label }) => label)).toEqual(['1. Start in Safer checkout', 'Leave it']);
    expect(start).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();

    const answer = await routed(await send({ text: 'Work: 1. Start in Safer checkout', askId: question.id }));
    const newRun = answer.sourceTasks?.[0]?.runId;
    if (!newRun) throw new Error('Expected the fallback task link');
    expect(answer.text).toContain('Started a quick task in Safer checkout');
    expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'quick-task' }), expect.objectContaining({ task: REPORTED }));
    await expect(messages(target)).resolves.toMatchObject([{ kind: 'user', text: REPORTED }, { kind: 'assistant', text: expect.stringContaining(newRun) }]);
    expect(await messages(quick)).toHaveLength(0);
    expect((await send({ text: 'Work: 1. Start in Safer checkout', askId: question.id })).status).toBe(409);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('asks which equally qualified owner to use and sends nothing until a choice is made', async () => {
    const first = await goal('Checkout', [SHOP]);
    const second = await goal('Payments', [SHOP]);
    await link(first, run('Repair checkout', { prNumber: 2641 }));
    const payments = run('Repair payments', { prNumber: 2641 });
    await link(second, payments);
    const question = await routed(await send({ text: 'Fix PR 2641', propose: true }));
    const options = question.ask?.questions[0]?.options ?? [];
    expect(options).toHaveLength(3);
    expect(options.map(({ description }) => description)).toEqual(expect.arrayContaining([
      expect.stringContaining('Repair checkout in Checkout (shop, '), expect.stringContaining('Repair payments in Payments (shop, '), undefined,
    ]));
    expect(live).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(await messages(second)).toEqual([]);

    const pick = options.find((option) => option.description?.includes('Payments'))?.label;
    expect((await send({ text: `Work: ${pick}`, askId: question.id }, { [MANAGER_TURN_TOKEN_HEADER]: 'fixture' })).status).toBe(403);
    expect(live).not.toHaveBeenCalled();
    const answer = await routed(await send({ text: `Work: ${pick}`, askId: question.id }));
    expect(answer.text).toContain('Sent to Repair payments in Payments');
    expect(resume).toHaveBeenCalledExactlyOnceWith(payments, expect.objectContaining({ text: 'Fix PR 2641' }));
  });

  it('honors explicit scoped task markers from manager chat and scoped ids from an owning goal', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const runId = run('Repair checkout', { status: 'running' });
    await link(goalId, runId);
    const managerText = `Send [[task:shop/${runId.slice(0, 8)}]] the retry instruction`;
    await routed(await send({ text: managerText }));
    const goalText = `Continue shop/${runId} with the retry instruction`;
    const goalSend = await request(`${workspace()}/goals/${goalId}/messages`, { text: goalText });
    expect(goalSend.status).toBe(201);
    expect(goalMessageResponseSchema.parse(await goalSend.json()).routing).toMatchObject({ kind: 'assistant', sourceTasks: [{ projectId: SHOP, runId }] });
    expect(live.mock.calls).toEqual([[runId, [{ type: 'text', text: managerText }], {}], [runId, [{ type: 'text', text: goalText }], {}]]);
    expect((await messages(goalId)).filter(({ kind }) => kind === 'user').map((entry) => 'text' in entry && entry.text)).toEqual([managerText, goalText]);
    expect(pullRequest).not.toHaveBeenCalled();
    expect(startManager).not.toHaveBeenCalled();
  });

  it('matches an open title but excludes questions, quoted text, unrelated numbers and agent sources', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const runId = run('Repair checkout', { status: 'running', prNumber: 2641 });
    await link(goalId, runId);
    for (const text of ['Can you fix conflict in 2641?', 'Check whether PR 2641 merged', '"fix conflict in 2641"', '> fix conflict in 2641', 'Fix the error 2641', 'Fix 2641 tests', 'Change the color #2641', 'Work: fix conflict in 2641']) {
      const result = managerSendResponseSchema.parse(await (await send({ text, routeOnly: true })).json());
      expect(result.routing, text).toBeNull();
    }
    expect(managerSendResponseSchema.parse(await (await send({ text: REPORTED, routeOnly: true }, { [MANAGER_TURN_TOKEN_HEADER]: 'fixture' })).json()).routing).toBeNull();
    expect(await messages()).toEqual([]);
    expect(live).not.toHaveBeenCalled();
    expect(pullRequest).not.toHaveBeenCalled();

    expect((await routed(await send({ text: 'Tell Repair checkout to add coverage' }))).sourceTasks).toEqual([{ projectId: SHOP, runId }]);
    expect(live).toHaveBeenCalledTimes(1);
  });

  it('does not send a card answer to an existing task or acknowledge a refused delivery', async () => {
    const target = await goal('Safer checkout', [SHOP]);
    const runId = run('Repair checkout', { prNumber: 2641 });
    await link(target, runId);
    new ManagerStore().persistMessage(managerId, {
      id: 'existing-question', seq: 1, at: new Date().toISOString(), kind: 'assistant', turn: 'chat', streaming: false, commands: [],
      text: 'Choose a plan', ask: { questions: [{ header: 'Plan', question: 'Which plan?', options: [{ label: 'A' }, { label: 'B' }] }] },
    });
    expect((await send({ text: REPORTED, askId: 'existing-question', routeOnly: true })).status).toBe(200);
    expect(live).not.toHaveBeenCalled();

    resume.mockReturnValueOnce({ ok: false, error: 'the account is unavailable' });
    const refused = await send({ text: REPORTED, propose: true });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'the account is unavailable' });
    expect(await messages(target)).toEqual([]);
    expect((await messages()).some((message) => message.kind === 'assistant' && message.text.includes('Sent to'))).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
});
