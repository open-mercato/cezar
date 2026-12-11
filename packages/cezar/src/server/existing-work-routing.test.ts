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
  type AttachmentInput,
} from '@open-mercato/cezar-contract';
import type { AgentRunner, AgentRunSpec, AgentSession } from '../core/agent-runner.ts';
import { GoalsStore } from '../managers/goals-store.ts';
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
const GOAL_TITLE = 'Ship checkout v2';
const FOLLOW_UP = `For ${GOAL_TITLE}, also keep the total visible while loading`;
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
  const startManager = vi.fn((_spec: AgentRunSpec) => ({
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
  /** The workspace's goals besides its pinned Quick tasks (item-3ce5f2). */
  const ownGoals = () => new GoalsStore().list(managerId).filter(({ id }) => id !== 'quick-tasks');
  const send = (body: { text: string; propose?: true; routeOnly?: true; askId?: string; idempotencyKey?: string; images?: AttachmentInput[] }, headers?: Record<string, string>) =>
    request(`${workspace()}/messages`, body, headers);
  const goal = async (title: string, projects?: string[], owner = managerId) => {
    const response = await request(`${BASE}/${owner}/goals`, { title, kind: 'ongoing', ...(projects ? { projects } : {}) });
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
  const messages = async (goalId?: string, owner = managerId) => {
    const path = goalId ? `${BASE}/${owner}/goals/${goalId}/messages` : `${BASE}/${owner}/messages`;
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
      routedGoal: { workspaceId: managerId, goalId },
    });
    expect(live).toHaveBeenCalledTimes(1);
    expect(resume).toHaveBeenCalledExactlyOnceWith(runId, expect.objectContaining({ text: REPORTED }));
    expect(await messages(goalId)).toMatchObject([{ kind: 'user', text: REPORTED }, { kind: 'assistant', text: reply.text }]);
    expect(await messages()).toMatchObject([{ kind: 'user', text: REPORTED }, { kind: 'assistant', text: reply.text }]);
    expect(start).not.toHaveBeenCalled();
    expect(startManager).not.toHaveBeenCalled();
  });

  it('passes the named checkout follow-up, including its original text and attachment, to the existing goal exactly once', async () => {
    const goalId = await goal(GOAL_TITLE, [SHOP]);
    const text = `  ${FOLLOW_UP}\n\n  Keep the existing spacing.  `;
    const images = [{ mediaType: 'image/png', data: 'aGk=', name: 'loading.png' }];
    const instruction = { text, images, routeOnly: true as const, idempotencyKey: '0190f5d6-1c2b-7a3d-8e4f-5a6b7c8d9f41' };
    const [first, repeated] = await Promise.all([send(instruction), send(instruction)]);
    const card = await routed(first);
    expect(await routed(repeated)).toEqual(card);
    expect(card.text).toBe(`Pass this to “${GOAL_TITLE}”?`);
    expect(card.ask?.questions[0]?.options.map(({ label }) => label)).toEqual(['Pass it on', 'Leave it']);
    expect(await messages(goalId)).toEqual([]);
    expect(startManager).not.toHaveBeenCalled();

    const pick = { text: 'Work: Pass it on', askId: card.id, idempotencyKey: '0190f5d6-1c2b-7a3d-8e4f-5a6b7c8d9f42' };
    expect((await send(pick, { [MANAGER_TURN_TOKEN_HEADER]: 'fixture' })).status).toBe(403);
    const [accepted, retry] = await Promise.all([send(pick), send(pick)]);
    const reply = await routed(accepted);
    expect(await routed(retry)).toEqual(reply);
    expect(reply).toMatchObject({ text: `Passed to “${GOAL_TITLE}”.`, routedGoal: { workspaceId: managerId, goalId } });
    const delivered = (await messages(goalId)).filter(({ kind }) => kind === 'user');
    expect(delivered).toMatchObject([{ text, attachments: [{ name: 'loading.png' }] }]);
    expect(ownGoals().map(({ id }) => id)).toEqual([goalId]);
    expect((await send({ text: pick.text, askId: card.id })).status).toBe(409);
    await vi.waitFor(() => expect(startManager).toHaveBeenCalledTimes(1));
    expect(startManager.mock.calls[0]?.[0].userPrompt).toContain(`Goal: ${GOAL_TITLE}`);
    expect(start).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  });

  it('offers a choice for duplicate goal names and never forwards a declined follow-up', async () => {
    const first = await goal(GOAL_TITLE);
    const second = await goal(GOAL_TITLE);
    const text = 'For “ship checkout v2”: keep the total visible while loading';
    const card = await routed(await send({ text, routeOnly: true }));
    expect(card.text).toBe('Which goal should get this follow-up?');
    expect(card.workRouting?.choices).toEqual(expect.arrayContaining([
      expect.objectContaining({ goalId: first }), expect.objectContaining({ goalId: second }),
    ]));
    expect((await send({ text: 'Use a new goal', askId: card.id })).status).toBe(400);
    expect(await routed(await send({ text: 'Work: Leave it', askId: card.id }))).toMatchObject({ text: 'Left it.' });
    expect(await messages(first)).toEqual([]);
    expect(await messages(second)).toEqual([]);
    expect(ownGoals()).toHaveLength(2);
    expect(startManager).not.toHaveBeenCalled();

    const another = await routed(await send({ text, routeOnly: true }));
    const picked = another.workRouting?.choices.find(({ goalId }) => goalId === second);
    if (!picked) throw new Error('Expected the second goal to be selectable');
    expect(await routed(await send({ text: picked.label, askId: another.id }))).toMatchObject({ routedGoal: { workspaceId: managerId, goalId: second } });
    expect(await messages(first)).toEqual([]);
    expect((await messages(second)).filter(({ kind }) => kind === 'user')).toMatchObject([{ text }]);
  });

  it('distinguishes a PR number in the addressed goal title from an explicit PR or task in the instruction', async () => {
    const goalId = await goal('Checkout PR 2641', [SHOP]);
    const runId = run('Repair checkout', { prNumber: 2641, status: 'running' });
    await link(goalId, runId);
    const card = await routed(await send({ text: 'For Checkout PR 2641, also keep the total visible', routeOnly: true }));
    expect(card.workRouting?.choices).toMatchObject([{ kind: 'goal', goalId }]);
    expect(pullRequest).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
    for (const address of ['PR #2641', `[[task:shop/${runId}]]`]) {
      expect(await routed(await send({ text: `For Checkout PR 2641, fix ${address}`, routeOnly: true })))
        .toMatchObject({ sourceTasks: [{ projectId: SHOP, runId }] });
    }
    expect(live).toHaveBeenCalledTimes(2);
  });

  it('keeps done or newly paused goals and explicitly missing goals out of the new-work fallback', async () => {
    const target = await goal(GOAL_TITLE);
    const card = await routed(await send({ text: FOLLOW_UP, routeOnly: true }));
    expect((await request(`${workspace()}/goals/${target}/pause`, {})).status).toBe(200);
    expect((await send({ text: 'Pass it on', askId: card.id })).status).toBe(403);
    expect((await request(`${workspace()}/goals/${target}/done`, {})).status).toBe(200);
    for (const text of [FOLLOW_UP, 'For the goal Missing checkout, also show the total']) {
      const reply = await routed(await send({ text, routeOnly: true }));
      expect(reply.text).toContain('I couldn’t find an active goal');
      expect(reply.ask).toBeUndefined();
    }
    expect((await messages(target)).filter(({ kind }) => kind === 'user')).toEqual([]);
    expect(ownGoals()).toHaveLength(1);
    expect(startManager).not.toHaveBeenCalled();
  });

  it('offers active goals in accessible workspaces and rechecks the receiving workspace on acceptance', async () => {
    const response = await request(BASE, { name: 'Delivery', instructions: '', projects: [SHOP], cronMinutes: 0 });
    expect(response.status).toBe(201);
    const other = ((await response.json()) as { id: string }).id;
    const target = await goal(GOAL_TITLE, [SHOP], other);
    const store = new ManagerStore();
    const card = await routed(await send({ text: FOLLOW_UP, routeOnly: true }));
    expect(card.text).toBe(`Pass this to “${GOAL_TITLE}” in Delivery?`);

    store.mutate((entries) => entries.map((entry) => entry.id === other ? { ...entry, inactive: { since: new Date().toISOString() } } : entry));
    expect((await send({ text: 'Pass it on', askId: card.id })).status).toBe(403);
    expect((await routed(await send({ text: FOLLOW_UP, routeOnly: true }))).text).toContain('I couldn’t find an active goal');
    expect(await messages(target, other)).toEqual([]);
    expect(startManager).not.toHaveBeenCalled();

    store.mutate((entries) => entries.map((entry) => entry.id === other ? { ...entry, inactive: undefined } : { ...entry, access: 'read' }));
    expect((await send({ text: 'Pass it on', askId: card.id })).status).toBe(403);
    expect((await routed(await send({ text: FOLLOW_UP, routeOnly: true }))).text).toContain('I couldn’t find an active goal');
    expect(await messages(target, other)).toEqual([]);
    expect(startManager).not.toHaveBeenCalled();

    store.mutate((entries) => entries.map((entry) => entry.id === other ? { ...entry, access: 'read' } : entry));
    expect(await routed(await send({ text: 'Pass it on', askId: card.id }))).toMatchObject({ routedGoal: { workspaceId: other, goalId: target } });
    expect((await messages(target, other)).filter(({ kind }) => kind === 'user')).toMatchObject([{ text: FOLLOW_UP }]);
  });

  it('leaves explicit new goals and incidental title mentions in the normal intake', async () => {
    await goal(GOAL_TITLE);
    for (const text of [
      `Start a new goal called ${GOAL_TITLE}`,
      `For ${GOAL_TITLE}, also start a separate goal to redesign the cart`,
      `Keep the support page consistent with ${GOAL_TITLE}`,
      `For a new support page, reuse the layout from ${GOAL_TITLE}`,
    ]) {
      const result = managerSendResponseSchema.parse(await (await send({ text, routeOnly: true })).json());
      expect(result.routing, text).toBeNull();
    }
    expect(await messages()).toEqual([]);
    expect(startManager).not.toHaveBeenCalled();
  });

  it('prefers the fix task even when a review task has the stronger PR declaration', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const fix = run('Repair checkout', { prNumber: 2641, status: 'running' });
    const review = run('Review checkout', { workflow: 'review', pullRequestUrl: 'https://github.com/acme/shop/pull/2641' });
    await link(goalId, fix);
    await link(goalId, review);
    await routed(await send({ text: 'Resolve conflict on #2641', routeOnly: true }));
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
    expect((await routed(await send({ text: 'Fix conflict on [[pr:shop/2641]]', routeOnly: true }))).sourceTasks).toEqual([{ projectId: SHOP, runId: fix }]);
    expect(pullRequest).toHaveBeenCalledWith(expect.stringContaining('shop'), 2641);
    expect(resume).toHaveBeenCalledExactlyOnceWith(fix, expect.anything());
  });

  it('asks for a target when the bare conflict instruction cannot be verified', async () => {
    pullRequest.mockResolvedValue(undefined);
    await goal('Safer checkout', [SHOP]);
    const reply = await routed(await send({ text: REPORTED, routeOnly: true }));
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
    const question = await routed(await send({ text: 'Fix PR 2641', routeOnly: true }));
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

  it('honors explicit scoped task markers and scoped ids via routeOnly, while plain goal chat stays conversation', async () => {
    const goalId = await goal('Safer checkout', [SHOP]);
    const runId = run('Repair checkout', { status: 'running' });
    await link(goalId, runId);
    const managerText = `Send [[task:shop/${runId.slice(0, 8)}]] the retry instruction`;
    await routed(await send({ text: managerText, routeOnly: true }));
    const scopedText = `Continue shop/${runId} with the retry instruction`;
    await routed(await send({ text: scopedText, routeOnly: true }));
    expect(live.mock.calls).toEqual([[runId, [{ type: 'text', text: managerText }], {}], [runId, [{ type: 'text', text: scopedText }], {}]]);
    expect((await messages(goalId)).filter(({ kind }) => kind === 'user').map((entry) => 'text' in entry && entry.text)).toEqual([managerText, scopedText]);
    expect(pullRequest).not.toHaveBeenCalled();
    expect(startManager).not.toHaveBeenCalled();

    // Plain goal chat messages go to the goal's manager as conversation, not the work router (item-61b916).
    const goalChatText = `Continue shop/${runId} after reviewing the logs`;
    const goalSend = await request(`${workspace()}/goals/${goalId}/messages`, { text: goalChatText });
    expect(goalSend.status).toBe(201);
    expect(goalMessageResponseSchema.parse(await goalSend.json()).routing).toBeUndefined();
    expect(live).toHaveBeenCalledTimes(2);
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

    expect((await routed(await send({ text: 'Tell Repair checkout to add coverage', routeOnly: true }))).sourceTasks).toEqual([{ projectId: SHOP, runId }]);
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
    const refused = await send({ text: REPORTED, routeOnly: true });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'the account is unavailable' });
    expect(await messages(target)).toEqual([]);
    expect((await messages()).some((message) => message.kind === 'assistant' && message.text.includes('Sent to'))).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });
});
