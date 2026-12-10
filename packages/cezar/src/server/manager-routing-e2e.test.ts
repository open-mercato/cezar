import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QUICK_TASKS_GOAL, type GoalDetailResponse, type GoalListResponse, type ManagerMessage, type ManagerSendResponse, type SayRouteResponse } from '@open-mercato/cezar-contract';
import type { ManagerEngine } from '../managers/engine.ts';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

vi.mock('../telemetry.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), track: vi.fn() }));

type UserMessage = Extract<ManagerMessage, { kind: 'user' }>;
type AssistantMessage = Extract<ManagerMessage, { kind: 'assistant' }>;

/**
 * item-a7bf0f, end to end: a real cockpit socket, the dry-run Claude (`scripts/mock-claude.mjs`), the
 * real `cez-manager` shim and CLI. Every path that offers work lands it in a goal, and the user's
 * message says where, with a link.
 */
describe('a manager routes the user’s work, end to end', () => {
  const root = join(import.meta.dirname, '..', '..', '..', '..');
  const keys = ['CEZ_HOME', 'CEZ_DRY_RUN', 'CEZ_MANAGERS', 'CEZ_API_URL', 'CEZ_BIN', 'CEZ_MOCK_PACE'] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  let dir: string;
  let store: RunStore;
  let engine: ManagerEngine;
  let server: ReturnType<typeof serve>;
  let runs = 0;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cez-manager-routing-'));
    mkdirSync(join(dir, 'repo'));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: join(dir, 'repo') });
    process.env.CEZ_HOME = join(dir, 'home');
    process.env.CEZ_DRY_RUN = '1';
    process.env.CEZ_MOCK_PACE = '0';
    delete process.env.CEZ_MANAGERS;
    // The shim runs `node "$CEZ_BIN" manager …`: point it at the source CLI through tsx.
    const entry = join(dir, 'cez.mjs');
    writeFileSync(entry, `const { register } = await import(${JSON.stringify(join(root, 'node_modules', 'tsx', 'dist', 'esm', 'api', 'index.mjs'))});
register();
await import(${JSON.stringify(join(root, 'packages', 'cezar', 'src', 'index.ts'))});
`);
    process.env.CEZ_BIN = entry;
    store = RunStore.open(join(dir, 'repo', '.ai/cezar'));
    runs = 0;
    const app = createApp({
      repoRoot: join(dir, 'repo'),
      version: 'test',
      store,
      manager: { startRun: vi.fn(() => ({ id: `run-${++runs}` })), isActive: () => false } as unknown as RunManager,
      workspaceEvents: new WorkspaceEventBus(),
      onManagerEngine: (built) => { engine = built; },
    });
    server = await new Promise((resolve) => {
      const started = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve(started));
    });
    process.env.CEZ_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await engine.shutdown();
    await new Promise((resolve) => server.close(resolve));
    store.flush();
    for (const key of keys) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    rmSync(dir, { recursive: true, force: true });
  });

  const api = async <T = unknown>(path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`${process.env.CEZ_API_URL}/api/v1/workspace/managers${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  };
  const workspace = async (name?: string) => (await api<{ id: string }>('', { instructions: '', projects: 'all', cronMinutes: 0, ...(name ? { name } : {}) })).body.id;
  const messages = async (id: string, goalId?: string) =>
    (await api<{ messages: ManagerMessage[] }>(goalId ? `/${id}/goals/${goalId}/messages` : `/${id}/messages`)).body.messages;
  const goals = async (id: string) => (await api<GoalListResponse>(`/${id}/goals`)).body.goals;
  /** The manager's finished reply in that chat, with every `cez-manager` call it made. */
  const reply = async (id: string, goalId?: string, after = 0): Promise<AssistantMessage> => {
    let found: AssistantMessage | undefined;
    await vi.waitFor(async () => {
      found = (await messages(id, goalId)).find((message): message is AssistantMessage => message.kind === 'assistant' && message.turn === 'chat' && message.seq > after && !message.streaming);
      expect(found).toBeDefined();
    }, { timeout: 90_000, interval: 250 });
    expect(found!.error).toBeUndefined();
    expect(found!.commands.filter((command) => command.isError)).toEqual([]);
    // The dead end this fixes: never "I can't create goals, create it in the cockpit".
    expect(found!.text).not.toMatch(/can['’]?t create|cannot create|in the cockpit/i);
    return found!;
  };
  const userMessage = async (id: string, text: string, goalId?: string) =>
    (await messages(id, goalId)).find((message): message is UserMessage => message.kind === 'user' && message.text === text)!;

  /** Do something, as the cockpit sends it (say-send.ts `deliverSay`): the router picks, then a goal chat or the workspace chat takes it. */
  const doSomething = async (text: string, currentWorkspaceId: string) => {
    const routed = (await (await fetch(`${process.env.CEZ_API_URL}/api/v1/workspace/say/route`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, currentWorkspaceId }),
    })).json()) as SayRouteResponse;
    const target = routed.target!;
    if (target.goalId) await api(`/${target.workspaceId}/goals/${target.goalId}/messages`, { text });
    else await api(`/${target.workspaceId}/messages`, { text, propose: true });
    return routed;
  };
  /** The proposal Do something's message got in the workspace chat, picked with its recommended choice. */
  const approveProposal = async (id: string, text: string) => {
    const message = await userMessage(id, text);
    expect(message).toBeDefined();
    const card = (await messages(id)).find((entry) => entry.kind === 'action' && entry.action.type === 'goal-proposal' && entry.action.sourceMessageId === message.id);
    expect(card?.kind === 'action' && card.action.type === 'goal-proposal' && card.action.proposalKind).toBe('new-goal');
    expect((await api(`/${id}/actions/${card!.id}/decision`, { decision: 'approve', proposalChoice: 'new-goal' })).status).toBe(200);
  };

  it('creates a new goal from a manager chat and files the work there, with a link on the message', async () => {
    const id = await workspace();
    const text = 'New goal: Make search faster';
    expect((await api(`/${id}/messages`, { text })).status).toBe(200);
    const answer = await reply(id);
    expect(answer.commands.map((command) => command.summary).join('\n')).toContain('goal create --title Make search faster');

    const made = (await goals(id)).find((goal) => goal.title === 'Make search faster');
    expect(made).toBeDefined();
    expect(made!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    expect((await userMessage(id, text)).landed).toEqual({ kind: 'new-goal', goalId: made!.id, goalTitle: 'Make search faster', task: { projectId: made!.taskRefs[0]!.projectId, runId: 'run-1' } });
    // The new goal says where it came from.
    const thread = await messages(id, made!.id);
    expect(thread.some((message) => message.kind === 'notice' && message.text === 'Started from the workspace chat.')).toBe(true);
  }, 120_000);

  it('files one small request in Quick tasks, even when the manager names no goal', async () => {
    const id = await workspace();
    const text = 'Quick task: bump the date library';
    await api(`/${id}/messages`, { text });
    const answer = await reply(id);
    expect(answer.commands.map((command) => command.summary).join('\n')).not.toContain('--goal');
    const quick = (await goals(id)).find((goal) => goal.id === QUICK_TASKS_GOAL.id)!;
    expect(quick.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    expect((await userMessage(id, text)).landed).toMatchObject({ kind: 'quick-task', goalId: QUICK_TASKS_GOAL.id, task: { runId: 'run-1' } });
  }, 120_000);

  it('files work for an existing goal under that goal', async () => {
    const id = await workspace();
    const { body: { goal } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the checkout' });
    const text = 'Speed up the pay button, in goal "Ship the checkout"';
    await api(`/${id}/messages`, { text });
    await reply(id);
    const filed = (await goals(id)).find((entry) => entry.id === goal.id)!;
    expect(filed.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    expect((await userMessage(id, text)).landed).toMatchObject({ kind: 'goal', goalId: goal.id, goalTitle: 'Ship the checkout', task: { runId: 'run-1' } });
  }, 120_000);

  it('passes a message addressed to an existing goal there once the user picks it, from Do something', async () => {
    const id = await workspace();
    const { body: { goal } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the checkout' });
    const asked = await api<ManagerSendResponse>(`/${id}/messages`, { text: 'For the goal "Ship the checkout": fix the pay button', propose: true });
    const card = asked.body.routing;
    expect(card?.kind === 'assistant' && card.workRouting?.choices.map((choice) => choice.label)).toBeTruthy();
    const choice = card?.kind === 'assistant' ? card.workRouting!.choices.find((entry) => 'kind' in entry && entry.goalId === goal.id)! : undefined;
    const picked = await api<ManagerSendResponse>(`/${id}/messages`, { text: choice!.label, askId: card!.id });
    expect(picked.body.routing).toMatchObject({ routedGoal: { workspaceId: id, goalId: goal.id } });
    // The goal's manager files the work in that goal.
    await reply(id, goal.id);
    expect((await goals(id)).find((entry) => entry.id === goal.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
  }, 120_000);

  it('lands a Do something message in a new goal once its proposal is picked, and names the message it sent', async () => {
    const id = await workspace();
    const text = 'Improve the dashboard for the framework team';
    const sent = await api<ManagerSendResponse>(`/${id}/messages`, { text, propose: true });
    expect(sent.status).toBe(200);
    expect(sent.body.messageId).toBe((await userMessage(id, text)).id);
    const card = (await messages(id)).find((message) => message.kind === 'action' && message.action.type === 'goal-proposal')!;
    expect(card.kind === 'action' && card.action.type === 'goal-proposal' && card.action.proposalKind).toBe('new-goal');
    expect((await api(`/${id}/actions/${card.id}/decision`, { decision: 'approve', proposalChoice: 'new-goal' })).status).toBe(200);

    const made = (await goals(id)).find((goal) => goal.title === 'Improve the dashboard for the framework team')!;
    expect(made).toBeDefined();
    const decided = (await messages(id)).find((message) => message.id === card.id);
    expect(decided).toMatchObject({ status: 'done', result: `New goal “${made.title}”, tracking it`, action: { resultGoalId: made.id } });
    // Its manager picks it up in the new goal's chat and files a task there.
    await reply(id, made.id);
    expect((await goals(id)).find((goal) => goal.id === made.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
  }, 120_000);

  it('splits a goal chat message out into a new goal, linked from the chat it left', async () => {
    const id = await workspace();
    const { body: { goal } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the checkout' });
    expect((await api(`/${id}/goals/${goal.id}/messages`, { text: 'mock:split Ship the dark mode' })).status).toBeLessThan(300);
    await reply(id, goal.id);
    const split = [...await messages(id), ...await messages(id, goal.id)]
      .find((message) => message.kind === 'action' && message.action.type === 'split' && message.status === 'pending')!;
    expect(split).toBeDefined();
    expect((await api(`/${id}/actions/${split.id}/decision`, { decision: 'approve', choice: 'own-goal' })).status).toBe(200);

    const made = (await goals(id)).find((entry) => entry.title === 'Ship the dark mode')!;
    expect(made).toBeDefined();
    const notice = (await messages(id, goal.id)).find((message) => message.kind === 'notice' && message.text === 'Made it its own goal: “Ship the dark mode”.');
    expect(notice).toMatchObject({ goalLink: { workspaceId: id, goalId: made.id } });
    // The split work reaches the new goal's chat, where its manager files it.
    await reply(id, made.id);
    expect((await goals(id)).find((entry) => entry.id === made.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
  }, 180_000);
  it('never lands Do something in a similarly named goal of another workspace (item-a7bf0f)', async () => {
    const docs = await workspace('Docs');
    const { body: { goal: theirs } } = await api<GoalDetailResponse>(`/${docs}/goals`, { title: 'Make search results faster' });
    const site = await workspace('Site');
    const text = 'Make search faster for the storefront';
    const routed = await doSomething(text, site);
    expect(routed.target).toMatchObject({ workspaceId: site });
    expect(routed.target?.goalId).toBeUndefined();
    await approveProposal(site, text);

    const made = (await goals(site)).find((goal) => goal.title === 'Make search faster for the storefront')!;
    expect(made).toBeDefined();
    await reply(site, made.id);
    expect((await goals(site)).find((goal) => goal.id === made.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    // The other workspace's goal heard nothing and tracks nothing.
    expect((await goals(docs)).find((goal) => goal.id === theirs.id)!.taskRefs).toEqual([]);
    expect((await messages(docs, theirs.id)).filter((message) => message.kind === 'user')).toEqual([]);
  }, 120_000);

  it('starts a new goal for a weak match in the same workspace, leaving the older goal alone (item-a7bf0f)', async () => {
    const id = await workspace();
    const { body: { goal: older } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Improve the dashboard for the framework team' });
    const text = 'Improve the dashboard for the mobile team';
    const routed = await doSomething(text, id);
    expect(routed.target).toMatchObject({ workspaceId: id });
    expect(routed.target?.goalId).toBeUndefined();
    await approveProposal(id, text);

    const made = (await goals(id)).find((goal) => goal.title === 'Improve the dashboard for the mobile team')!;
    expect(made).toBeDefined();
    await reply(id, made.id);
    expect((await goals(id)).find((goal) => goal.id === made.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    expect((await goals(id)).find((goal) => goal.id === older.id)!.taskRefs).toEqual([]);
    expect((await messages(id, older.id)).filter((message) => message.kind === 'user')).toEqual([]);
  }, 120_000);
});
