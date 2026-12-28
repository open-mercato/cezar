import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type GoalDetailResponse, type GoalListResponse, type ManagerGoalProposalChoice, type ManagerMessage, type ManagerSendResponse, type ProjectListEntry, type SayRouteResponse } from '@open-mercato/cezar-contract';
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
  let startRun: ReturnType<typeof vi.fn>;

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
    writeFileSync(entry, `const { register } = await import(${JSON.stringify(pathToFileURL(join(root, 'node_modules', 'tsx', 'dist', 'esm', 'api', 'index.mjs')).href)});
register();
await import(${JSON.stringify(pathToFileURL(join(root, 'packages', 'cezar', 'src', 'index.ts')).href)});
`);
    process.env.CEZ_BIN = entry;
    store = RunStore.open(join(dir, 'repo', '.ai/cezar'));
    runs = 0;
    startRun = vi.fn(() => ({ id: `run-${++runs}` }));
    const app = createApp({
      repoRoot: join(dir, 'repo'),
      version: 'test',
      store,
      manager: { startRun, isActive: () => false } as unknown as RunManager,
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

  /**
   * Do something, as the cockpit sends it (say-send.ts `deliverSay`): the router picks; an unclear
   * one comes back as the modal's question (nothing sent) until `pick`; a goal chat or the workspace
   * chat takes it, and the workspace chat decides at once (item-7fb3fc).
   */
  const doSomething = async (text: string, currentWorkspaceId: string, pick?: ManagerGoalProposalChoice) => {
    const routed = (await (await fetch(`${process.env.CEZ_API_URL}/api/v1/workspace/say/route`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, currentWorkspaceId }),
    })).json()) as SayRouteResponse;
    if (routed.ask && !pick) return routed;
    const target = routed.target!;
    if (target.goalId) await api(`/${target.workspaceId}/goals/${target.goalId}/messages`, { text });
    else {
      const sent = await api(`/${target.workspaceId}/messages`, { text, propose: true, decide: { always: true, ...(pick ? { choice: pick } : {}) } });
      // As `sendManagerMessage`: a server that names an unknown key takes the send without it.
      expect(sent.status === 400 ? (await api(`/${target.workspaceId}/messages`, { text, propose: true })).status : sent.status).toBe(200);
    }
    return routed;
  };
  /** Nothing waits for the user in the workspace chat: no open "Where this goes" card. */
  const noCardWaits = async (id: string) => {
    expect((await messages(id)).filter((message) => message.kind === 'action' && message.action.type === 'goal-proposal' && message.status !== 'done')).toEqual([]);
  };
  const gitRepo = (name: string, remote?: string) => {
    const root = join(dir, name);
    mkdirSync(root, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    if (remote) execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: root });
    return root;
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
    // The new goal opens with the user's request, where they said it.
    const thread = await messages(id, made!.id);
    expect(thread[0]).toMatchObject({ kind: 'user', text, via: 'the workspace chat' });
  }, 120_000);

  it('files one small request in a small goal of its own, even when the manager names no goal', async () => {
    const id = await workspace();
    const text = 'Quick task: bump the date library';
    await api(`/${id}/messages`, { text });
    const answer = await reply(id);
    expect(answer.commands.map((command) => command.summary).join('\n')).not.toContain('--goal');
    const all = await goals(id);
    expect(all.map((goal) => goal.title)).toEqual(['Bump the date library']);
    expect(all[0]).toMatchObject({ kind: 'once', status: 'active' });
    expect(all[0]!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    expect((await userMessage(id, text)).landed).toMatchObject({ kind: 'new-goal', goalId: all[0]!.id, task: { runId: 'run-1' } });
    // It opens with the user's request, like any goal the manager creates.
    expect((await messages(id, all[0]!.id))[0]).toMatchObject({ kind: 'user', text, via: 'the workspace chat' });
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

  it('passes a message addressed to an existing goal there, from Do something', async () => {
    const id = await workspace();
    const { body: { goal } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the checkout' });
    const routed = await doSomething('For the goal "Ship the checkout": fix the pay button', id);
    expect(routed.target).toMatchObject({ workspaceId: id, goalId: goal.id });
    // The goal's manager files the work in that goal.
    await reply(id, goal.id);
    expect((await goals(id)).find((entry) => entry.id === goal.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
  }, 120_000);

  it('takes a follow-up typed in the workspace chat as conversation: the manager answers, nothing is routed (item-61b916)', async () => {
    const id = await workspace();
    await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Keep pull requests reviewed' });
    const text = 'i mean the previous review we already started';
    // As the workspace chat page has always sent it.
    expect((await api(`/${id}/messages`, { text, propose: true })).status).toBe(200);
    await reply(id);
    const thread = await messages(id);
    expect(thread.filter((message) => message.kind === 'action')).toEqual([]);
    expect(thread.filter((message) => message.kind === 'assistant' && message.workRouting)).toEqual([]);
    // Do something still decides and files the work: a small request gets a small goal of its own.
    await doSomething('Bump the date library', id);
    await noCardWaits(id);
    expect((await goals(id)).map((goal) => goal.title)).toContain('Bump the date library');
  }, 120_000);

  it('takes a follow-up typed in a goal chat as conversation, with no routing card (item-61b916)', async () => {
    const id = await workspace();
    const { body: { goal } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the checkout' });
    expect((await api(`/${id}/goals/${goal.id}/messages`, { text: 'Fix PR #12 like we discussed' })).status).toBeLessThan(300);
    await reply(id, goal.id);
    const thread = await messages(id, goal.id);
    expect(thread.filter((message) => message.kind === 'assistant' && (message.workRouting || message.ask))).toEqual([]);
    // The router's canned answer ("which task or goal should handle it?") never stands in for the manager.
    expect(thread.filter((message) => message.kind === 'assistant' && /owning task|Which (?:task|existing task)/i.test(message.text))).toEqual([]);
    expect(thread.filter((message) => message.kind === 'action')).toEqual([]);
  }, 120_000);

  it('lands a Do something message in a new goal at once, and names the message it sent', async () => {
    const id = await workspace();
    const text = 'Improve the dashboard for the framework team';
    const sent = await api<ManagerSendResponse>(`/${id}/messages`, { text, propose: true, decide: { always: true } });
    expect(sent.status).toBe(200);
    expect(sent.body.messageId).toBe((await userMessage(id, text)).id);
    const card = (await messages(id)).find((message) => message.kind === 'action' && message.action.type === 'goal-proposal')!;
    expect(card.kind === 'action' && card.action.type === 'goal-proposal' && card.action.proposalKind).toBe('new-goal');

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
    expect(routed.ask).toBeUndefined();
    await noCardWaits(site);

    const made = (await goals(site)).find((goal) => goal.title === 'Make search faster for the storefront')!;
    expect(made).toBeDefined();
    await reply(site, made.id);
    expect((await goals(site)).find((goal) => goal.id === made.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    // The other workspace's goal heard nothing and tracks nothing.
    expect((await goals(docs)).find((goal) => goal.id === theirs.id)!.taskRefs).toEqual([]);
    expect((await messages(docs, theirs.id)).filter((message) => message.kind === 'user')).toEqual([]);
  }, 120_000);

  it('asks in the Do something modal only when it is unclear, and sends after the pick, with no chat card (item-7fb3fc)', async () => {
    const id = await workspace();
    const { body: { goal: older } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Improve the dashboard for the framework team' });
    const text = 'Improve the dashboard for the mobile team';
    const asked = await doSomething(text, id);
    expect(asked.target).toMatchObject({ workspaceId: id });
    expect(asked.target?.goalId).toBeUndefined();
    expect(asked.ask?.choices).toEqual([
      { label: 'Start a new goal', choice: 'new-goal' },
      { label: 'Add it to “Improve the dashboard for the framework team”', choice: 'add-to-goal' },
    ]);
    // Asking sent nothing: no message and no card in the workspace chat.
    expect(await messages(id)).toEqual([]);

    await doSomething(text, id, 'new-goal');
    await noCardWaits(id);
    const made = (await goals(id)).find((goal) => goal.title === 'Improve the dashboard for the mobile team')!;
    expect(made).toBeDefined();
    await reply(id, made.id);
    expect((await goals(id)).find((goal) => goal.id === made.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    expect((await goals(id)).find((goal) => goal.id === older.id)!.taskRefs).toEqual([]);
    expect((await messages(id, older.id)).filter((message) => message.kind === 'user')).toEqual([]);
  }, 120_000);

  it('files "review #n" and a PR URL in the goal that owns the PR, in the PR’s project, with no card (item-7fb3fc)', async () => {
    gitRepo('repo', 'https://github.com/acme/widgets.git');
    // Another GitHub project in the workspace: the review must not run there.
    const shopRoot = gitRepo('shop', 'https://github.com/acme/shop.git');
    const register = async (root: string) => (await (await fetch(`${process.env.CEZ_API_URL}/api/v1/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ root }),
    })).json()) as { project: ProjectListEntry };
    const widgets = (await register(join(dir, 'repo'))).project;
    expect((await register(shopRoot)).project.id).not.toBe(widgets.id);
    const id = await workspace();
    const { body: { goal: picker } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the widget picker', projects: [widgets.id] });
    // The goal owns PR #42 through its task (the checklist that could name it is gone, spec 2026-12-17).
    const landing = store.createRun({ title: 'Land the picker', task: 'Fixture task', workflow: 'quick-task', runner: 'claude', steps: [] });
    store.updateRun(landing.id, { status: 'done', prNumber: 42 });
    expect((await api(`/${id}/goals/${picker.id}/tasks`, { projectId: widgets.id, runId: landing.id })).status).toBeLessThan(300);
    // A review goal exists too: the owning goal wins over it.
    const { body: { goal: reviews } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Keep pull requests reviewed' });

    for (const text of ['review #42', 'review https://github.com/acme/widgets/pull/42']) {
      const routed = await doSomething(text, id);
      expect(routed.ask).toBeUndefined();
      expect(routed.target?.goalId).toBeUndefined();
      await noCardWaits(id);
    }
    // Started at once (no model turn), filed in the owning goal, in the PR's project, with the review workflow.
    const owner = (await goals(id)).find((goal) => goal.id === picker.id)!;
    expect(owner.taskRefs).toEqual([
      expect.objectContaining({ projectId: widgets.id, runId: landing.id }),
      expect.objectContaining({ projectId: widgets.id, runId: 'run-1' }),
      expect.objectContaining({ projectId: widgets.id, runId: 'run-2' }),
    ]);
    expect((await goals(id)).find((goal) => goal.id === reviews.id)!.taskRefs).toEqual([]);
    expect(startRun.mock.calls.map(([workflow, input]) => [(workflow as { name: string }).name, (input as { task: string }).task]))
      .toEqual([['review-pr', 'https://github.com/acme/widgets/pull/42'], ['review-pr', 'https://github.com/acme/widgets/pull/42']]);
    const cards = (await messages(id)).filter((message) => message.kind === 'action' && message.action.type === 'goal-proposal');
    expect(cards.map((card) => card.kind === 'action' && card.result)).toEqual(['Added to “Ship the widget picker”, a task started', 'Added to “Ship the widget picker”, a task started']);
  }, 120_000);

  it('starts an approved add-to-goal review in the project whose remote holds the PR repo, not the goal’s (item-2d27cf)', async () => {
    // The PR's repo is this project's upstream; origin is the user's fork.
    const widgetsRoot = gitRepo('repo', 'https://github.com/me/widgets.git');
    execFileSync('git', ['remote', 'add', 'upstream', 'git@github.com:Acme/Widgets.git'], { cwd: widgetsRoot });
    const shopRoot = gitRepo('shop', 'https://github.com/acme/shop.git');
    const register = async (root: string) => (await (await fetch(`${process.env.CEZ_API_URL}/api/v1/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ root }),
    })).json()) as { project: ProjectListEntry };
    const widgets = (await register(widgetsRoot)).project;
    const shop = (await register(shopRoot)).project;
    const id = await workspace();
    const { body: { goal } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Ship the shop fixes', projects: [shop.id] });
    // A card from before the routing fix: add-to-goal with no project, so the goal's project was used.
    const text = 'review https://github.com/acme/widgets/pull/484';
    const propose = (engine as unknown as { proposeGoalMove: (id: string, source: string, text: string, plan: object) => string }).proposeGoalMove;
    const card = propose.call(engine, id, 'source-message', text, { kind: 'propose', proposalKind: 'add-to-goal', goalId: goal.id, goalTitle: goal.title, title: 'Review PR #484', reason: 'test' });
    expect((await api(`/${id}/actions/${card}/decision`, { decision: 'approve', proposalChoice: 'add-to-goal' })).status).toBe(200);
    expect(startRun.mock.calls.map(([, input]) => (input as { task: string }).task)).toEqual([text]);
    expect((await goals(id)).find((entry) => entry.id === goal.id)!.taskRefs).toEqual([expect.objectContaining({ projectId: widgets.id, runId: 'run-1' })]);
  }, 120_000);

  it('files a clear match for a goal of the workspace at once, with no card (item-7fb3fc)', async () => {
    const id = await workspace();
    const { body: { goal: cart } } = await api<GoalDetailResponse>(`/${id}/goals`, { title: 'Fix the cart badge' });
    const text = 'FAIL tests/cart.spec.ts › cart badge shows 0 after reload\n  Expected: 1\n  Received: 0';
    const routed = await doSomething(text, id);
    expect(routed.ask).toBeUndefined();
    await noCardWaits(id);
    expect((await goals(id)).find((goal) => goal.id === cart.id)!.taskRefs.map((ref) => ref.runId)).toEqual(['run-1']);
    const sent = await userMessage(id, text);
    const card = (await messages(id)).find((message) => message.kind === 'action' && message.action.type === 'goal-proposal' && message.action.sourceMessageId === sent.id);
    expect(card).toMatchObject({ status: 'done', result: 'Added to “Fix the cart badge”, a task started', action: { resultGoalId: cart.id, runId: 'run-1' } });
  }, 120_000);
});
