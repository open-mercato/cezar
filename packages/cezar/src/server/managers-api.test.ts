import { runInRelayScope } from '../relay/scope.ts';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagerMessage } from '@open-mercato/cezar-contract';
import { agentProfileResponseSchema, MANAGER_TURN_TOKEN_HEADER, runnerSchema } from '@open-mercato/cezar-contract';
import { ClaudeCliRunner } from '../core/claude-cli-runner.ts';
import type { AgentEvent, AgentRunner, AgentRunResult, AgentRunSpec } from '../core/agent-runner.ts';
import type { ManagerEngine } from '../managers/engine.ts';
import type { RunnerModelCatalog } from '../core/runner-model-catalog.ts';
import { eligibleFallbackCandidates, fallbackConsentCurrent, managerFallbackPolicy } from '../workspace/agent-fallback.ts';
import { ManagerStore } from '../managers/store.ts';
import { RunStore } from '../runs/store.ts';
import { track } from '../telemetry.ts';
import type { RunManager } from '../workflows/run.ts';
import { createApp, WorkspaceEventBus } from './server.ts';

vi.mock('../telemetry.ts', async (importOriginal) => ({ ...(await importOriginal<object>()), track: vi.fn() }));

const JSON_HEADERS = { 'content-type': 'application/json', host: '127.0.0.1' };
const BASE = '/api/v1/workspace/managers';
const managerStore = () => new ManagerStore(() => undefined);

describe('the managers routes', () => {
  let root: string;
  let home: string;
  let store: RunStore;
  let engine: ManagerEngine;
  let startRun: ReturnType<typeof vi.fn>;
  let switchAgent: ReturnType<typeof vi.fn>;
  let startVariants: ReturnType<typeof vi.fn>;
  let bus: WorkspaceEventBus;
  let app: ReturnType<typeof createApp>;
  const saved = { CEZ_HOME: process.env.CEZ_HOME, CEZ_DRY_RUN: process.env.CEZ_DRY_RUN, CEZ_MANAGERS: process.env.CEZ_MANAGERS };

  const request = (path: string, init?: { method?: string; body?: unknown }) => app.request(path, {
    method: init?.method ?? 'GET',
    headers: JSON_HEADERS,
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const createManager = async (body: unknown = { instructions: 'Watch', projects: 'all' }) => {
    const response = await request(BASE, { method: 'POST', body });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; connectedProjectIds: string[] };
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cez-managers-api-'));
    home = mkdtempSync(join(tmpdir(), 'cez-managers-home-'));
    process.env.CEZ_HOME = home;
    process.env.CEZ_DRY_RUN = '1';
    delete process.env.CEZ_MANAGERS;
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    store = RunStore.open(join(root, '.ai/cezar'));
    startRun = vi.fn(() => ({ id: 'run-1' }));
    switchAgent = vi.fn(() => ({ summary: 'Switched task agent' }));
    startVariants = vi.fn(() => []);
    bus = new WorkspaceEventBus();
    app = createApp({
      repoRoot: root,
      version: 'test',
      store,
      manager: { startRun, startVariants, switchAgent, isActive: () => false } as unknown as RunManager,
      workspaceEvents: bus,
      onManagerEngine: (built) => { engine = built; },
    });
  });

  afterEach(async () => {
    await engine.shutdown();
    store.flush();
    Object.assign(process.env, saved);
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key];
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it('answers 409 on every route, reads included, under CEZ_MANAGERS=0', async () => {
    process.env.CEZ_MANAGERS = '0';
    for (const [method, path] of [['GET', BASE], ['POST', BASE], ['GET', `${BASE}/x`], ['POST', `${BASE}/x/messages`], ['POST', `${BASE}/x/actions/a/decision`]] as const) {
      const response = await request(path, { method, ...(method === 'POST' ? { body: {} } : {}) });
      expect(response.status, path).toBe(409);
      expect(((await response.json()) as { error: string }).error).toContain('CEZ_MANAGERS');
    }
  });

  it('keys the cockpit\'s manager events to its device, with closed labels only', async () => {
    const sid = '0192f0e0-0000-7000-8000-000000000000';
    const headers = { ...JSON_HEADERS, 'x-cezar-sid': sid };
    vi.mocked(track).mockClear();
    const created = await app.request(BASE, { method: 'POST', headers, body: JSON.stringify({ name: 'Acme secret', instructions: 'Watch acme', projects: 'all', cronMinutes: 0 }) });
    const { id } = (await created.json()) as { id: string };
    await app.request(`${BASE}/${id}`, { method: 'PATCH', headers, body: JSON.stringify({ cronMinutes: 60 }) });
    await app.request(`${BASE}/${id}`, { method: 'DELETE', headers });
    const calls = vi.mocked(track).mock.calls.filter(([event]) => event.startsWith('manager_'));
    expect(calls).toEqual([
      ['manager_created', { label: 'yes:all:off:default' }, { sid }],
      ['manager_settings_changed', { label: 'watch' }, { sid }],
      ['manager_deleted', { label: '0' }, { sid }],
    ]);
  });

  it('leaves every other route alone under CEZ_MANAGERS=0', async () => {
    process.env.CEZ_MANAGERS = '0';
    expect((await request('/api/v1/health')).status).toBe(200);
    expect((await request('/api/v1/runs')).status).toBe(200);
  });

  it('says how many attachments it kept, and refuses a key it does not know', async () => {
    const { id } = await createManager({ instructions: '', projects: 'all', cronMinutes: 0 });
    const path = `${BASE}/${id}/messages`;
    const sent = await request(path, { method: 'POST', body: { text: 'look', images: [{ mediaType: 'image/png', data: 'aGk=', name: 'a.png' }] } });
    const body = await sent.json() as { messageId: string; message: { id: string; attachments: unknown[] } };
    // The saved message rides back too, so the cockpit reconciles its optimistic bubble without a poll.
    expect(body).toEqual({ ok: true, attachments: 1, messageId: expect.any(String), message: expect.objectContaining({ id: body.messageId }) });
    expect(body.message.attachments).toHaveLength(1);
    expect((await request(path, { method: 'POST', body: { text: 'look', pictures: [] } })).status).toBe(400);
  });

  it('validates as middleware and 404s an unknown manager', async () => {
    expect((await request(BASE, { method: 'POST', body: { totalNonsense: 1 } })).status).toBe(400);
    expect((await request(`${BASE}/NOT VALID`)).status).toBe(400);
    expect((await request(BASE, { method: 'POST', body: { instructions: 'x', projects: 'all', model: 'm'.repeat(201) } })).status).toBe(400);
    expect((await request(`${BASE}/missing`)).status).toBe(404);
    expect((await request(`${BASE}/missing/messages`)).status).toBe(404);
    expect((await request(`${BASE}/missing/check`, { method: 'POST' })).status).toBe(404);
  });

  it('creates with explicit workspace preferences and honors the existing notification mute', async () => {
    const base = { name: 'Releases', instructions: 'Ship reliably', projects: 'all', cronMinutes: 0 };
    const { id } = await createManager({ ...base, autonomy: 'ask', notifyMode: 'off' });
    const workspace = await request(`${BASE}/${id}`);
    expect(await workspace.json()).toMatchObject({ ...base, autonomy: 'ask', notifyMode: 'off', notify: false });
    const bad = await request(BASE, { method: 'POST', body: { ...base, autonomy: 'custom', notifyMode: 'later' } });
    expect(bad.status).toBe(400);

    const { id: legacyId } = await createManager(base);
    const legacy = await (await request(`${BASE}/${legacyId}`)).json() as object;
    expect(legacy).not.toHaveProperty('notify');
    expect(legacy).not.toHaveProperty('autonomy');
    expect(legacy).not.toHaveProperty('notifyMode');
  });

  it('writes memory only with its writer named, and lists it (spec 2026-11-21 § 2.1)', async () => {
    const { id } = await createManager();
    expect((await request(`${BASE}/${id}/memory/full-prs`, { method: 'PUT', body: { kind: 'feedback', text: 'Open full PRs' } })).status).toBe(400);
    const saved = await request(`${BASE}/${id}/memory/full-prs`, { method: 'PUT', body: { kind: 'feedback', text: 'Open full PRs', source: 'manager' } });
    expect(await saved.json()).toMatchObject({ entries: [{ key: 'full-prs', source: 'manager' }], limits: { entries: 40, bytes: 6144 } });
    expect(await (await request(`${BASE}/${id}/memory`)).json()).toMatchObject({ entries: [{ key: 'full-prs' }] });
    expect((await request(`${BASE}/${id}/memory/Bad Key`, { method: 'PUT', body: { kind: 'feedback', text: 'x', source: 'user' } })).status).toBe(400);
    expect((await request(`${BASE}/${id}/memory/nope`, { method: 'DELETE' })).status).toBe(404);
  });

  it('explains memory overflow using actual global instructions without echoing them', async () => {
    const { id } = await createManager({ instructions: '', projects: 'all', cronMinutes: 0 });
    const root = `${BASE}/${id}/memory`;
    const rule = 'Publish Tuesday reports in UTC';
    const privateText = 'Fictional global instruction sentinel';
    expect((await request('/api/v1/workspace/config', { method: 'PUT', body: { systemPrompt: `- ${rule}\n- ${privateText}` } })).status).toBe(200);
    expect((await request(`${root}/workflow-choice`, { method: 'PUT', body: { kind: 'preference', text: 'Pick a workflow by what it can do', source: 'user' } })).status).toBe(200);
    for (let i = 0; i < 39; i++) {
      expect((await request(`${root}/rule-${i}`, { method: 'PUT', body: { kind: 'preference', text: `Fixture rule number ${i}`, source: 'user' } })).status).toBe(200);
    }

    const refused = await request(`${root}/report-time`, { method: 'PUT', body: { kind: 'preference', text: rule, source: 'manager' } });
    expect(refused.status).toBe(409);
    const { error } = await refused.json() as { error: string };
    expect(error).toContain('Global instructions in Settings: report-time');
    expect(error).toContain('built-in manager rules: workflow-choice');
    expect(error).toContain('Longest rules');
    expect(error).not.toContain(privateText);
    expect(error).not.toContain(rule);
  });

  it('persists full only after a compact retry and clears it when a user edit makes room', async () => {
    const { id } = await createManager({ instructions: '', projects: 'all', cronMinutes: 0 });
    const path = `${BASE}/${id}/memory`;
    const put = (key: string, text: string, source = 'manager', retryToken?: string) =>
      request(`${path}/${key}`, { method: 'PUT', body: { kind: 'preference', text, source, ...(retryToken ? { retryToken } : {}) } });
    const read = async () => (await request(path)).json();
    for (let i = 0; i < 10; i++) {
      expect((await put(`rule-${i}`, `${i}${'界'.repeat(190)}`)).status).toBe(200);
    }
    const rule = '語'.repeat(100);
    expect((await put('new-rule', rule)).status).toBe(409);
    expect((await put('new-rule', rule)).status).toBe(409);
    expect((await put('new-rule', rule, 'manager', '30fdda6a-4c38-40c3-9dd7-c4d76d1a947e')).status).toBe(409);
    expect(await read()).not.toHaveProperty('full');
    const file = join(home, 'managers', id, 'memory.json');
    const before = readFileSync(file, 'utf8');
    const compact = await request(`${path}/compact`);
    expect(compact.status).toBe(200);
    const review = await compact.json() as { entries: unknown[]; retry: { key: string; token: string } };
    expect(review.entries).toHaveLength(10);
    expect(review.retry).toEqual({ key: 'new-rule', token: expect.any(String) });
    expect(await (await request(`${path}/compact`)).json()).toEqual(review);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await read()).not.toHaveProperty('full');

    expect((await put('new-rule', rule, 'manager', review.retry.token)).status).toBe(409);
    const persisted = readFileSync(file, 'utf8');
    expect(JSON.parse(persisted)).toMatchObject({ overflow: { key: 'new-rule' } });
    expect(await read()).toMatchObject({ full: true });

    expect((await put('rule-0', 'Shortened rule', 'user')).status).toBe(200);
    expect(await read()).not.toHaveProperty('full');
    expect((await put('new-rule', rule, 'manager', review.retry.token)).status).toBe(200);
    expect(await read()).toMatchObject({ entries: expect.arrayContaining([expect.objectContaining({ key: 'new-rule' })]) });
  });

  it('persists connector grants and discovers connectors with a dry-run probe', async () => {
    const CAL = 'claude_ai_Google_Calendar';
    const { id } = await createManager({ instructions: 'Calendar', projects: 'all', cronMinutes: 0, connectors: { [CAL]: { level: 'read' } } });
    expect(await (await request(`${BASE}/${id}/connectors`)).json()).toEqual({ available: true, servers: [] });
    const refreshed = await request(`${BASE}/${id}/connectors/refresh`, { method: 'POST' });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({
      available: true,
      observedAt: expect.any(String),
      servers: [{ key: CAL, name: 'claude.ai Google Calendar', status: 'connected', tools: [
        { name: 'list_events', kind: 'read', mode: 'allow' },
        { name: 'create_event', kind: 'write', mode: 'deny' },
      ] }],
    });
    const patched = await request(`${BASE}/${id}`, { method: 'PATCH', body: { connectors: { [CAL]: { level: 'write', tools: { create_event: 'allow' } } } } });
    expect(await patched.json()).toMatchObject({ connectors: { [CAL]: { level: 'write', tools: { create_event: 'allow' } } } });
    const listed = (await (await request(`${BASE}/${id}/connectors`)).json()) as { servers: Array<{ tools: Array<{ mode: string }> }> };
    expect(listed.servers[0]?.tools.map((tool) => tool.mode)).toEqual(['allow', 'allow']);
    expect((await request(`${BASE}/missing/connectors`)).status).toBe(404);
    expect((await request(`${BASE}/missing/connectors/refresh`, { method: 'POST' })).status).toBe(404);
    expect((await request(`${BASE}/${id}`, { method: 'PATCH', body: { connectors: { 'bad key!': { level: 'read' } } } })).status).toBe(400);
  });

  it('creates, lists, updates and deletes, emitting manager-change', async () => {
    const events: string[] = [];
    bus.on((event) => { events.push(event); });
    const { id, connectedProjectIds } = await createManager();
    expect(connectedProjectIds).toHaveLength(1);

    const list = (await (await request(BASE)).json()) as { managers: Array<{ id: string; cronMinutes: number }> };
    expect(list.managers).toMatchObject([{ id, cronMinutes: 15 }]);

    const patched = await request(`${BASE}/${id}`, { method: 'PATCH', body: { name: 'Ops', cronMinutes: 0 } });
    expect(await patched.json()).toMatchObject({ name: 'Ops', cronMinutes: 0 });
    expect(((await (await request(`${BASE}/${id}`)).json()) as { nextCheckAt?: string }).nextCheckAt).toBeUndefined();

    expect(await (await request(`${BASE}/${id}`, { method: 'DELETE' })).json()).toEqual({ ok: true });
    expect((await request(`${BASE}/${id}`)).status).toBe(404);
    expect(events.filter((event) => event === 'manager-change').length).toBeGreaterThanOrEqual(3);
  });

  it('is workspace-level: no project-scoped spelling', async () => {
    expect((await request('/api/v1/p/default/workspace/managers')).status).toBe(404);
  });

  it('starts a task through the real POST /runs, in process', async () => {
    const { id } = await createManager();
    const [projectId] = ((await (await request(`${BASE}/${id}`)).json()) as { connectedProjectIds: string[] }).connectedProjectIds;
    const response = await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: 'Fix the login' } });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ projectId, runId: 'run-1', agent: { runner: 'claude', reason: expect.stringContaining('automatic selection') } });
    expect(startRun).toHaveBeenCalledOnce();
    // The choice reaches the run's timeline through the real route.
    expect(startRun.mock.calls[0]?.[1]).toMatchObject({ task: 'Fix the login', managerAgent: { note: expect.stringContaining('Agent chosen by manager') } });
  });

  it('records a --pr task\'s PR on the run at creation, before the agent declares it', async () => {
    startRun.mockImplementation((_workflow: unknown, input: { task: string }) =>
      store.createRun({ id: 'run-pr', title: input.task, workflow: 'quick-task', task: input.task, steps: [] }));
    const { id, connectedProjectIds: [projectId] } = await createManager();
    const response = await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: 'Handle the remaining edge cases', pr: 44 } });
    expect(response.status).toBe(201);
    expect(store.getRun('run-pr')).toMatchObject({ markerRefs: { pr: 44 }, prRefs: [expect.objectContaining({ number: 44, origin: 'marker' })] });
  });

  it('honors pr on POST /runs only with startedByManager, and on the first variant only', async () => {
    const make = (runId: string, task: string) => store.createRun({ id: runId, title: task, workflow: 'quick-task', task, steps: [] });
    startRun.mockImplementation((_workflow: unknown, input: { task: string }) => make('plain-run', input.task));
    expect((await request('/api/v1/runs', { method: 'POST', body: { workflow: 'quick-task', task: 'Sample change', pr: 44 } })).status).toBe(201);
    expect(store.getRun('plain-run')?.markerRefs).toBeUndefined();

    // Variants need a repository with a commit.
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: root });
    startVariants.mockImplementation((_workflow: unknown, input: { task: string }) => [make('variant-a', input.task), make('variant-b', input.task)]);
    const response = await request('/api/v1/runs', {
      method: 'POST',
      body: { workflow: 'quick-task', task: 'Sample change', pr: 45, variants: 2, startedByManager: { id: 'mgr-sample', name: 'Sample' } },
    });
    expect(response.status).toBe(201);
    expect(store.getRun('variant-a')?.markerRefs).toEqual({ pr: 45 });
    expect(store.getRun('variant-b')?.markerRefs).toBeUndefined();
  });

  it('only carries goal memory provenance into runs started under an owned goal', async () => {
    const body = { name: 'Documentation', instructions: '', projects: 'all', cronMinutes: 0 };
    const { id, connectedProjectIds: [projectId] } = await createManager(body);
    const { id: other } = await createManager({ ...body, name: 'Support' });
    const created = await request(`${BASE}/${id}/goals`, { method: 'POST', body: { title: 'Map tests' } });
    expect(created.status).toBe(201);
    const { goal } = await created.json() as { goal: { id: string; createdAt: string } };
    const goalIdentity = { id: goal.id, createdAt: goal.createdAt };
    const input = { projectId, task: 'Update the test examples', goalId: goal.id };

    expect((await request(`${BASE}/${other}/tasks`, { method: 'POST', body: input })).status).toBe(404);
    expect((await request('/api/v1/runs', {
      method: 'POST',
      body: { workflow: 'quick-task', task: input.task, startedByManager: { id, name: body.name, goal: goalIdentity } },
    })).status).toBe(403);
    expect(startRun).not.toHaveBeenCalled();

    const run = await request(`${BASE}/${id}/tasks`, { method: 'POST', body: input });
    expect(run.status).toBe(201);
    expect(await run.json()).toMatchObject({ goal: { id: goal.id }, runId: 'run-1' });
    expect(startRun.mock.calls[0]?.[1]).toMatchObject({ task: input.task, startedByManager: { id, goal: goalIdentity } });
    expect((await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: input.task } })).status).toBe(201);
    expect(startRun.mock.calls[1]?.[1]).not.toHaveProperty('startedByManager.goal');
  });

  it('guards goal memory writes and reviews only the owned scope', async () => {
    const body = { instructions: '', projects: 'all', cronMinutes: 0 };
    const { id } = await createManager({ ...body, name: 'Documentation' });
    const { id: other } = await createManager({ ...body, name: 'Support' });
    const rule = { kind: 'preference', text: 'Use amber markers', why: 'Fixture reason', source: 'user' };
    const response = await request(`${BASE}/${id}/goals`, { method: 'POST', body: { title: 'Map tests', purpose: rule.text } });
    expect(response.status).toBe(201);
    const { goal } = await response.json() as { goal: { id: string } };
    const memory = `${BASE}/${id}/goals/${goal.id}/memory`;
    const put = { method: 'PUT', body: rule };
    expect((await request(`${BASE}/${other}/goals/${goal.id}/memory/compact`)).status).toBe(404);
    expect((await request(`${BASE}/${other}/goals/${goal.id}/memory/marker`, put)).status).toBe(404);
    expect((await request(`${memory}/marker`, put)).status).toBe(200);
    const compact = await request(`${memory}/compact`);
    expect(compact.status).toBe(200);
    expect(await compact.json()).toMatchObject({
      duplicates: [{ source: 'goal scope', keys: ['marker'] }],
      entries: [{ key: 'marker', kind: rule.kind, text: rule.text }],
    });
    expect(await (await request(`${BASE}/${id}/memory/compact`)).json()).toMatchObject({ entries: [], duplicates: [] });
    const headers = { ...JSON_HEADERS, [MANAGER_TURN_TOKEN_HEADER]: 'finished-turn' };
    for (const path of [`${memory}/marker`, `${BASE}/${id}/memory/marker`]) {
      expect((await app.request(path, { method: 'PUT', headers, body: JSON.stringify(rule) })).status).toBe(403);
      expect((await app.request(path, { method: 'DELETE', headers })).status).toBe(403);
    }
    expect(await (await request(memory)).json()).toMatchObject({ entries: [expect.objectContaining({ why: rule.why })] });
  });

  it('POST /runs refuses a read-only workflow on an incompatible runner before starting a run, and allows antigravity', async () => {
    const refused = await request('/api/v1/runs', {
      method: 'POST',
      body: { workflow: 'review-pr', task: 'Review PR #1', runner: 'opencode' },
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      error: expect.stringContaining('opencode does not enforce'),
    });
    expect(startRun).not.toHaveBeenCalled();

    const allowed = await request('/api/v1/runs', {
      method: 'POST',
      body: { workflow: 'review-pr', task: 'Review PR #1', runner: 'antigravity' },
    });
    expect(allowed.status).toBe(201);
    expect(startRun).toHaveBeenCalledOnce();
  });

  it('POST /runs refuses a manager fallback policy from anyone but the manager engine', async () => {
    const { id } = await createManager();
    const body = {
      workflow: 'quick-task', task: 'Sneak a fallback', runner: 'claude',
      startedByManager: { id, name: 'Manager' },
      managerAgent: { note: 'forged', fallback: [{ provider: 'claude', profileId: 'other' }] },
    };
    const forged = await request('/api/v1/runs', { method: 'POST', body });
    expect(forged.status).toBe(403);
    expect(await forged.json()).toEqual({ error: 'managerAgent is set only by a cezar manager' });
    // A guessed token is no better.
    const guessed = await app.request('/api/v1/runs', {
      method: 'POST', headers: { ...JSON_HEADERS, 'x-cezar-manager-agent': '00000000-0000-4000-8000-000000000000' }, body: JSON.stringify(body),
    });
    expect(guessed.status).toBe(403);
    expect(await guessed.json()).toEqual({ error: 'managerAgent is set only by a cezar manager' });
    expect(startRun).not.toHaveBeenCalled();
    // Without managerAgent the same request starts a task as before.
    const { managerAgent: _managerAgent, ...plain } = body;
    expect((await request('/api/v1/runs', { method: 'POST', body: plain })).status).toBe(201);
  });

  it('POST /runs answers a non-ASCII token of the right length with a 403, not a 500', async () => {
    const response = await app.request('/api/v1/runs', {
      method: 'POST',
      headers: { ...JSON_HEADERS, 'x-cezar-manager-agent': `é${'a'.repeat(35)}` },
      body: JSON.stringify({ workflow: 'quick-task', task: 'x', startedByManager: { id: 'm', name: 'M' }, managerAgent: { note: 'n', fallback: [] } }),
    });
    expect(await response.clone().text()).toContain('managerAgent is set only by a cezar manager');
    expect(response.status).toBe(403);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('the server’s manager task-accounts lookup reads the manager’s current list by id', async () => {
    const created = await createManager({
      instructions: 'Watch', projects: 'all',
      taskAgents: [{ runner: 'claude', agentProfile: 'default' }, { runner: 'codex', agentProfile: 'default' }],
    });
    const policy = managerFallbackPolicy([{ provider: 'claude', profileId: 'default' }, { provider: 'codex', profileId: 'default' }], created.id);
    const live = { enabled: false, candidates: [], revision: 0, incarnation: null, revocation: null };
    const eligible = () => eligibleFallbackCandidates(policy, new Set(), new Set(), null).eligible.map((c) => c.provider);
    expect(fallbackConsentCurrent(policy, live)).toBe(true);
    expect(eligible()).toEqual(['claude', 'codex']);
    // An edit is read at fallback time, not snapshotted.
    expect((await request(`${BASE}/${created.id}`, { method: 'PATCH', body: { taskAgents: [{ runner: 'codex', agentProfile: 'default' }] } })).status).toBe(200);
    expect(eligible()).toEqual(['codex']);
    // Back to Automatic: no list to fall back within.
    expect((await request(`${BASE}/${created.id}`, { method: 'PATCH', body: { taskAgents: null } })).status).toBe(200);
    expect(fallbackConsentCurrent(policy, live)).toBe(false);
    // Each policy reads its own manager's list by id: the other manager lists only Claude, so its
    // policy drops Codex while this one's (re-listed with Codex) keeps it. A deleted manager withdraws its policy.
    expect((await request(`${BASE}/${created.id}`, { method: 'PATCH', body: { taskAgents: [{ runner: 'claude', agentProfile: 'default' }, { runner: 'codex', agentProfile: 'default' }] } })).status).toBe(200);
    const other = await createManager({ instructions: 'Other', projects: 'all', taskAgents: [{ runner: 'claude', agentProfile: 'default' }] });
    const otherPolicy = managerFallbackPolicy([{ provider: 'claude', profileId: 'default' }, { provider: 'codex', profileId: 'default' }], other.id);
    expect(fallbackConsentCurrent(otherPolicy, live)).toBe(true);
    expect(eligibleFallbackCandidates(otherPolicy, new Set(), new Set(), null).eligible.map((c) => c.provider)).toEqual(['claude']);
    expect(eligible()).toEqual(['claude', 'codex']);
    expect((await request(`${BASE}/${other.id}`, { method: 'DELETE' })).status).toBeLessThan(300);
    expect(fallbackConsentCurrent(otherPolicy, live)).toBe(false);
  });

  it('rejects direct switches without the in-process manager token', async () => {
    const record = store.createRun({ title: 'Review', workflow: 'quick-task', task: 'Review it', runner: 'claude', steps: [] });
    for (const headers of [JSON_HEADERS, { ...JSON_HEADERS, 'x-cezar-manager-agent': '00000000-0000-4000-8000-000000000000' }]) {
      const response = await app.request(`/api/v1/runs/${record.id}/switch-agent`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ runner: 'codex', agentProfile: 'default', changedBy: 'Release Manager' }),
      });
      expect(response.status).toBe(403);
    }
    expect(switchAgent).not.toHaveBeenCalled();
  });

  it('validates switches and forwards the resolved account and manager identity to the run engine', async () => {
    const { id, connectedProjectIds: [projectId] } = await createManager({
      name: 'Release Manager', instructions: '', projects: 'all', cronMinutes: 0,
      taskAgents: [{ runner: 'codex', agentProfile: 'default' }],
    });
    const run = store.createRun({ title: 'Review', workflow: 'quick-task', task: 'Review it', runner: 'claude', steps: [] });
    store.updateRun(run.id, { startedByManager: { id, name: 'Release Manager' } });
    const path = `${BASE}/${id}/task-switch`;
    const body = { projectId, runId: run.id };
    expect((await request(path, { method: 'POST', body })).status).toBe(400);
    expect((await request(path, { method: 'POST', body: { ...body, runner: 'codex', agentProfile: 'personal' } })).status).toBe(403);
    expect(switchAgent).not.toHaveBeenCalled();
    const response = await request(path, { method: 'POST', body: { ...body, runner: 'codex' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...body, notice: 'Switched task agent' });
    // An explicit switch is the user's (delegated) Continue: it releases a settled run's schedule (PR #2862).
    expect(switchAgent).toHaveBeenCalledWith(run.id, { runner: 'codex', agentProfile: 'default', changedBy: 'Release Manager' }, 'claude', undefined, { byUser: true });
  });

  it('a fallback entry’s model crosses POST /runs, with the manager token, into the run’s input', async () => {
    // No live model discovery in a unit test: an unanswered catalog falls back to the static model check.
    await engine.shutdown();
    app = createApp({
      repoRoot: root, version: 'test', store,
      manager: { startRun, switchAgent, isActive: () => false } as unknown as RunManager,
      workspaceEvents: bus,
      modelCatalog: { get: async () => { throw new Error('offline'); } } as unknown as RunnerModelCatalog,
      onManagerEngine: (built) => { engine = built; },
    });
    const { id } = await createManager({ instructions: 'Watch', projects: 'all', runner: 'claude', taskAgents: [{ runner: 'claude', agentProfile: 'default' }] });
    const [projectId] = ((await (await request(`${BASE}/${id}`)).json()) as { connectedProjectIds: string[] }).connectedProjectIds;
    const response = await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: 'Fix it', model: 'opus' } });
    expect(response.status).toBe(201);
    // Through the real route and its zod contract: a schema without `fallback[].model` strips it here.
    expect(startRun.mock.calls[0]?.[1]).toMatchObject({
      model: 'opus',
      managerAgent: { fallback: [{ provider: 'claude', profileId: 'default', model: 'opus' }] },
    });
  });

  it('refuses a project out of scope, through the route', async () => {
    const { id } = await createManager();
    const response = await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId: 'elsewhere', task: 'x' } });
    expect(response.status).toBe(403);
    expect(startRun).not.toHaveBeenCalled();
  });

  it('persists the task agent and enforces it through the real run route, then clears to Automatic', async () => {
    const { id, connectedProjectIds } = await createManager({ instructions: '', projects: 'all', runner: 'claude', taskRunner: 'codex', cronMinutes: 0 });
    const [projectId] = connectedProjectIds;
    expect(await (await request(`${BASE}/${id}`)).json()).toMatchObject({ taskRunner: 'codex' });
    const path = `${BASE}/${id}/tasks`;
    expect((await request(path, { method: 'POST', body: { projectId, task: 'Use my selection', runner: 'claude' } })).status).toBe(201);
    expect(startRun.mock.calls.at(-1)?.[1]).toMatchObject({ runner: 'codex' });
    const automatic = await request(`${BASE}/${id}`, { method: 'PATCH', body: { taskRunner: null, runner: 'codex' } });
    expect(automatic.status).toBe(200);
    expect(await automatic.json()).not.toHaveProperty('taskRunner');
    expect((await request(path, { method: 'POST', body: { projectId, task: 'Use the manager backend' } })).status).toBe(201);
    expect(startRun.mock.calls.at(-1)?.[1]).toMatchObject({ runner: 'codex' });
    expect((await request(path, { method: 'POST', body: { projectId, task: 'Choose another agent', runner: 'claude' } })).status).toBe(201);
    expect(startRun.mock.calls.at(-1)?.[1]).toMatchObject({ runner: 'claude' });
  });

  it('rejects an unknown task agent on create and update', async () => {
    expect((await request(BASE, { method: 'POST', body: { instructions: '', projects: 'all', taskRunner: 'imaginary' } })).status).toBe(400);
    const { id } = await createManager();
    expect((await request(`${BASE}/${id}`, { method: 'PATCH', body: { taskRunner: 'imaginary' } })).status).toBe(400);
    expect(startRun).not.toHaveBeenCalled();
  });

  it.each(runnerSchema.options)('persists %s for newly spawned tasks independently of the manager agent and account', async (runner) => {
    const { id, connectedProjectIds: [projectId] } = await createManager({
      instructions: '', projects: 'all', runner: 'codex', agentProfile: 'default', taskRunner: runner, cronMinutes: 0,
    });
    const managerPath = `${BASE}/${id}`;
    expect(new ManagerStore().get(id)).toMatchObject({ runner: 'codex', agentProfile: 'default', taskRunner: runner });
    const spawn = async (requested?: string) => {
      const response = await request(`${managerPath}/tasks`, {
        method: 'POST', body: { projectId, task: 'Spawn with the selected agent', ...(requested ? { runner: requested } : {}) },
      });
      expect(response.status).toBe(201);
      return startRun.mock.calls.at(-1)?.[1];
    };
    // The real manager-task route forwards its resolved runner into the real POST /runs.
    expect(await spawn(runner === 'claude' ? 'codex' : 'claude')).toMatchObject({ runner });
    const automatic = await request(managerPath, { method: 'PATCH', body: { taskRunner: null } });
    expect(await automatic.json()).not.toHaveProperty('taskRunner');
    expect(new ManagerStore().get(id)).not.toHaveProperty('taskRunner');
    expect(await spawn()).toMatchObject({ runner: 'codex' });
    expect(await spawn(runner)).toMatchObject({ runner });
    const pinned = await request(managerPath, { method: 'PATCH', body: { taskRunner: runner } });
    expect(await pinned.json()).toMatchObject({ runner: 'codex', agentProfile: 'default', taskRunner: runner });
    expect(new ManagerStore().get(id)?.taskRunner).toBe(runner);
    expect(await spawn()).toMatchObject({ runner });
  });

  it('persists two Claude accounts and one Codex account and forwards only selected pairs into POST /runs', async () => {
    const add = async (provider: 'claude' | 'codex', label: string) => {
      const configDir = join(home, label);
      mkdirSync(configDir);
      const response = await request('/api/v1/workspace/agent-profiles', { method: 'POST', body: { provider, label, configDir } });
      expect(response.status).toBe(201);
      return agentProfileResponseSchema.parse(await response.json()).profile.id;
    };
    const first = await add('claude', 'First');
    const second = await add('claude', 'Second');
    const codex = await add('codex', 'Codex');
    const agents = [{ runner: 'claude', agentProfile: first }, { runner: 'claude', agentProfile: second }, { runner: 'codex', agentProfile: codex }];
    const { id, connectedProjectIds: [projectId] } = await createManager({ instructions: '', projects: 'all', runner: 'codex', agentProfile: 'default', taskAgents: agents, cronMinutes: 0 });
    expect(new ManagerStore().get(id)).toMatchObject({ runner: 'codex', agentProfile: 'default', taskAgents: agents });
    for (const agent of agents) {
      expect((await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: 'Use this exact account', ...agent } })).status).toBe(201);
      expect(startRun.mock.calls.at(-1)?.[1]).toMatchObject(agent);
    }
    expect((await request(`${BASE}/${id}`, { method: 'PATCH', body: { taskAgents: [{ runner: 'codex', agentProfile: first }] } })).status).toBe(400);
    const before = startRun.mock.calls.length;
    for (const agent of [{ runner: 'opencode' }, { runner: 'claude', agentProfile: 'default' }, { runner: 'codex', agentProfile: first }]) {
      expect((await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: 'Outside the allowed set', ...agent } })).status).toBe(403);
    }
    expect(startRun).toHaveBeenCalledTimes(before);
    await request(`${BASE}/${id}`, { method: 'PATCH', body: { name: 'Renamed' } });
    expect(new ManagerStore().get(id)?.taskAgents).toEqual(agents);
    const clear = await request(`${BASE}/${id}`, { method: 'PATCH', body: { taskAgents: null, taskRunner: null } });
    expect(await clear.json()).not.toHaveProperty('taskAgents');
    expect(new ManagerStore().get(id)).not.toHaveProperty('taskAgents');
    expect((await request(`${BASE}/${id}/tasks`, { method: 'POST', body: { projectId, task: 'Automatic account choice', runner: 'claude', agentProfile: 'default' } })).status).toBe(201);
    expect(startRun.mock.calls.at(-1)?.[1]).toMatchObject({ runner: 'claude', agentProfile: 'default' });
  });

  it('rejects empty, repeated, unknown and cross-provider task account choices before saving', async () => {
    const { id } = await createManager({ instructions: '', projects: 'all', cronMinutes: 0 });
    for (const taskAgents of [[], [{ runner: 'claude', agentProfile: 'missing' }], [{ runner: 'imaginary', agentProfile: 'default' }], [{ runner: 'claude' }, { runner: 'claude' }]]) {
      expect((await request(`${BASE}/${id}`, { method: 'PATCH', body: { taskAgents } })).status).toBe(400);
      expect(new ManagerStore().get(id)).not.toHaveProperty('taskAgents');
    }
    expect(startRun).not.toHaveBeenCalled();
  });

  it('merges only through the decision route, on the same code the GitHub tab uses', async () => {
    const { id, connectedProjectIds } = await createManager();
    const [projectId] = connectedProjectIds;
    const proposed = await request(`${BASE}/${id}/actions`, { method: 'POST', body: { action: { type: 'merge-pr', projectId, number: 128 }, reason: 'green' } });
    expect(proposed.status).toBe(201);
    const { actionId } = (await proposed.json()) as { actionId: string };

    const approve = () => request(`${BASE}/${id}/actions/${actionId}/decision`, { method: 'POST', body: { decision: 'approve', mergeMethod: 'rebase' } });
    expect((await approve()).status).toBe(403);
    const decided = await app.request(`${BASE}/${id}/actions/${actionId}/decision`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' },
      body: JSON.stringify({ decision: 'approve', mergeMethod: 'rebase' }),
    }, { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } });
    expect(await decided.json()).toEqual({ ok: true });
    const { messages } = (await (await request(`${BASE}/${id}/messages`)).json()) as { messages: Array<{ id: string; status?: string; result?: string }> };
    expect(messages.find((message) => message.id === actionId)).toMatchObject({ status: 'done', result: 'Merged #128 (merge commit abcdef0)' });

    const again = await runInRelayScope({ deviceId: 'fixture' }, approve);
    expect(again.status).toBe(409);
  });

  it('a Propose merge from outside a manager turn only puts a held card in the chat, even under automatic merges', async () => {
    const { id, connectedProjectIds } = await createManager({ instructions: 'Watch', projects: 'all', mergeProposals: 'auto' });
    const [projectId] = connectedProjectIds;
    const propose = (number: number, headers: Record<string, string>, socket?: true) => app.request(`${BASE}/${id}/actions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: { type: 'merge-pr', projectId, number } }),
    }, socket ? { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } } : undefined);
    const cockpit = { ...JSON_HEADERS, origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' };
    const read = async () => ((await (await request(`${BASE}/${id}/messages`)).json()) as { messages: Array<{ id: string; status?: string; autoMergeHeld?: true }> }).messages;

    // A trusted cockpit click, an unsigned one, a terminal call and a made-up turn token all leave the card, never a merge.
    const cards: string[] = [];
    for (const [headers, socket] of [[cockpit, true], [cockpit, undefined], [JSON_HEADERS, undefined], [{ ...JSON_HEADERS, [MANAGER_TURN_TOKEN_HEADER]: 'not-a-turn' }, undefined]] as const) {
      const response = await propose(140, headers, socket);
      expect(response.status).toBe(201);
      const card = (await response.json()) as { actionId: string };
      // The first creates the held card; later ones surface it as it is.
      expect(card).toMatchObject(cards.length === 0
        ? { status: 'pending', autoMerge: { outcome: 'fallback', result: 'Approve this merge in the cockpit' } }
        : { status: 'pending' });
      cards.push(card.actionId);
    }
    // One card, reused by every click.
    expect(new Set(cards).size).toBe(1);

    // A watch pass never merges it; only approving the card would.
    await (engine as unknown as { mergeWaitingCards(id: string): Promise<void> }).mergeWaitingCards(id);
    expect((await read()).find((message) => message.id === cards[0])).toMatchObject({ status: 'pending', autoMergeHeld: true });
  });

  it('the manager’s own running turn still merges on proposing under automatic merges', async () => {
    let spec: AgentRunSpec | undefined;
    let built: ManagerEngine | undefined;
    const startSession: AgentRunner['startSession'] = (runSpec) => {
      spec = runSpec;
      let resolve!: (value: AgentRunResult) => void;
      const result = new Promise<AgentRunResult>((settle) => { resolve = settle; });
      const end = () => resolve({ text: 'Done.', toolCalls: [], tokensUsed: 0 });
      return { result, end, interrupt: end, sendMessage: () => false, open: true };
    };
    const turnApp = createApp({
      repoRoot: root,
      version: 'test',
      store,
      manager: { isActive: () => false } as unknown as RunManager,
      managerRunnerFor: () => ({ backend: 'claude', startSession }) as AgentRunner,
      workspaceEvents: new WorkspaceEventBus(),
      onManagerEngine: (engine) => { built = engine; },
    });
    try {
      const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        turnApp.request(`${BASE}${path}`, { method: 'POST', headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(body) });
      const created = (await (await post('', { instructions: 'Watch', projects: 'all', mergeProposals: 'auto', cronMinutes: 0 })).json()) as { id: string; connectedProjectIds: string[] };
      expect((await post(`/${created.id}/messages`, { text: 'Merge the synthetic PR.' })).ok).toBe(true);
      await vi.waitFor(() => expect(spec?.env?.CEZ_MANAGER_TURN_TOKEN).toBeTruthy());
      const proposed = await post(`/${created.id}/actions`, { action: { type: 'merge-pr', projectId: created.connectedProjectIds[0], number: 143 } },
        { [MANAGER_TURN_TOKEN_HEADER]: spec!.env!.CEZ_MANAGER_TURN_TOKEN! });
      expect(await proposed.json()).toMatchObject({ status: 'done', autoMerge: { outcome: 'merged' } });
    } finally {
      await built?.shutdown();
    }
  });

  it('resolve conflicts that will merge needs the computer, even when the request keeps the earlier setting', async () => {
    const { id, connectedProjectIds } = await createManager();
    const [projectId] = connectedProjectIds;
    const proposed = await request(`${BASE}/${id}/actions`, { method: 'POST', body: { action: { type: 'merge-pr', projectId, number: 130 } } });
    const { actionId } = (await proposed.json()) as { actionId: string };
    const path = `${BASE}/${id}/actions/${actionId}/resolve-conflicts`;
    const trusted = (body: unknown) => app.request(path, {
      method: 'POST',
      headers: { ...JSON_HEADERS, origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' },
      body: JSON.stringify(body),
    }, { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } });

    expect((await request(path, { method: 'POST', body: { mergeWhenResolved: true } })).status).toBe(403);
    const started = await trusted({ mergeWhenResolved: true, method: 'squash' });
    expect(started.status).toBe(200);
    expect(await started.json()).toMatchObject({ resolveConflicts: { projectId, mergeWhenResolved: true, method: 'squash' } });
    // Omitting the field keeps the merge on, so it still needs the computer.
    expect((await request(path, { method: 'POST', body: { optionsOnly: true, method: 'merge' } })).status).toBe(403);
    const off = await request(path, { method: 'POST', body: { optionsOnly: true, mergeWhenResolved: false } });
    expect(off.status).toBe(200);
    expect(((await off.json()) as { resolveConflicts: { mergeWhenResolved?: boolean } }).resolveConflicts.mergeWhenResolved).toBeUndefined();
  });

  it('POST …/connector-retry is the user’s alone: a manager turn token is refused', async () => {
    const { id, connectedProjectIds } = await createManager();
    const card = ((await (await request(`${BASE}/${id}/actions`, { method: 'POST', body: { action: { type: 'merge-pr', projectId: connectedProjectIds[0], number: 141 } } })).json()) as { actionId: string }).actionId;
    const body = JSON.stringify({ actionIds: [card] });
    const asAgent = await app.request(`${BASE}/${id}/connector-retry`, { method: 'POST', headers: { ...JSON_HEADERS, [MANAGER_TURN_TOKEN_HEADER]: 'fixture-agent' }, body });
    expect(asAgent.status).toBe(403);
    // The user reaches the engine, which finds no failed connector call behind that id.
    expect((await request(`${BASE}/${id}/connector-retry`, { method: 'POST', body: { actionIds: [card] } })).status).toBe(404);
  });

  it('logs a decision made from For you, and none without its context (#2924 review)', async () => {
    const { id, connectedProjectIds } = await createManager();
    const [projectId] = connectedProjectIds;
    const propose = async (number: number) => ((await (await request(`${BASE}/${id}/actions`, { method: 'POST', body: { action: { type: 'merge-pr', projectId, number } } })).json()) as { actionId: string }).actionId;
    const plain = await propose(131);
    const fromForYou = await propose(132);
    const quiet = await request(`${BASE}/${id}/actions/${plain}/decision`, { method: 'POST', body: { decision: 'reject' } });
    expect(quiet.status).toBe(200);
    expect(await quiet.json()).not.toHaveProperty('actionId');
    const forYou = { itemKey: `action:${id}/${fromForYou}`, title: 'Merge #132', device: 'desktop', workspace: { id, name: 'Shop' } };
    const logged = await request(`${BASE}/${id}/actions/${fromForYou}/decision`, { method: 'POST', body: { decision: 'reject', forYou } });
    expect(logged.status).toBe(200);
    const { actionId } = (await logged.json()) as { actionId?: string };
    expect(actionId).toMatch(/^act_/);
    const history = (await (await request('/api/v1/workspace/for-you/history')).json()) as { entries: Array<{ id: string; itemKey: string; kind: string; decision: unknown }> };
    expect(history.entries.filter((entry) => entry.itemKey.startsWith(`action:${id}/`))).toEqual([
      expect.objectContaining({ id: actionId, kind: 'approve', decision: { decision: 'reject' } }),
    ]);
  });

  it('answers 409 with GitHub’s reason when the approved merge is refused (#2763)', async () => {
    const { id, connectedProjectIds } = await createManager();
    const [projectId] = connectedProjectIds;
    const proposed = await request(`${BASE}/${id}/actions`, { method: 'POST', body: { action: { type: 'merge-pr', projectId, number: 129 } } });
    const { actionId } = (await proposed.json()) as { actionId: string };
    // Access lowered while the card waited: the merge is refused, and no Retry could change that.
    expect((await request(`${BASE}/${id}`, { method: 'PATCH', body: { access: 'read' } })).status).toBe(200);
    const decided = await app.request(`${BASE}/${id}/actions/${actionId}/decision`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, origin: 'http://127.0.0.1', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' },
      body: JSON.stringify({ decision: 'approve', mergeMethod: 'rebase' }),
    }, { incoming: { socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' } } });
    expect(decided.status).toBe(409);
    expect(await decided.json()).toEqual({ error: expect.any(String) });
    const { messages } = (await (await request(`${BASE}/${id}/messages`)).json()) as { messages: Array<{ id: string; status?: string; kind: string; text?: string }> };
    expect(messages.find((message) => message.id === actionId)).toMatchObject({ status: 'failed' });
    expect(messages.some((message) => message.kind === 'notice' && message.text?.startsWith('Couldn’t merge #129'))).toBe(true);
  });

  it('a forged decision from another origin never reaches the engine', async () => {
    const { id } = await createManager();
    const response = await app.request(`${BASE}/${id}/actions/a/decision`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, origin: 'https://evil.example' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(response.status).toBe(403);
  });

  it('refuses a second answer to a card that is already closed (Questions inbox)', async () => {
    const { id } = await createManager();
    const log = await import('../managers/store.ts').then(({ ManagerStore }) => new ManagerStore(() => undefined));
    const ask = { questions: [{ header: 'Base', question: 'Which base?', options: [{ label: 'main' }, { label: 'next' }] }] };
    log.persistMessage(id, { id: 'closed', seq: 0, at: 't', kind: 'assistant', turn: 'chat', text: '', streaming: false, commands: [], ask, askClosed: { reason: 'dismissed', at: 't' } } as ManagerMessage);
    const send = (askId: string) => request(`${BASE}/${id}/messages`, { method: 'POST', body: { text: 'Base: main', askId } });
    const refused = await send('closed');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'question already closed' });
  });

  it('an inactive manager refuses chat, Check now and a connector probe until reactivated (spec 2026-11-19-manager-deactivate)', async () => {
    const { id } = await createManager({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    const off = await request(`${BASE}/${id}`, { method: 'PATCH', body: { active: false } });
    expect(off.status).toBe(200);
    expect(((await off.json()) as { inactive?: { since: string } }).inactive?.since).toBeDefined();
    for (const [path, body] of [[`${BASE}/${id}/messages`, { text: 'hi' }], [`${BASE}/${id}/check`, undefined], [`${BASE}/${id}/connectors/refresh`, undefined]] as const) {
      const refused = await request(path, { method: 'POST', ...(body ? { body } : {}) });
      expect(refused.status, path).toBe(409);
      expect(await refused.json()).toEqual({ error: 'manager inactive' });
    }
    expect(managerStore().messages(id).filter((message) => message.kind === 'user')).toEqual([]);
    const sent = await request(`${BASE}/${id}/messages`, { method: 'POST', body: { text: 'hi', reactivate: true } });
    expect(sent.status).toBe(200);
    expect(managerStore().get(id)?.inactive).toBeUndefined();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), { timeout: 15_000 });
    expect(managerStore().messages(id).filter((message) => message.kind === 'user').map((message) => 'text' in message && message.text)).toEqual(['hi']);
  });

  it('deactivates and reactivates every manager at once, answering the ids that changed', async () => {
    const one = await createManager({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    const two = await createManager({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    await request(`${BASE}/${two.id}`, { method: 'PATCH', body: { active: false } });
    const off = await request(`${BASE}/activity`, { method: 'POST', body: { active: false } });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true, changed: [one.id] });
    const on = await request(`${BASE}/activity`, { method: 'POST', body: { active: true } });
    expect(((await on.json()) as { changed: string[] }).changed.sort()).toEqual([one.id, two.id].sort());
    expect((await request(`${BASE}/activity`, { method: 'POST', body: { active: true, extra: 1 } })).status).toBe(400);
  });

  it('keeps an inactive manager\'s question listed but out of the count, and answers it only with reactivate', async () => {
    const { id } = await createManager({ instructions: 'Watch', projects: 'all', cronMinutes: 0 });
    const ask = { questions: [{ header: 'Base', question: 'Which base?', options: [{ label: 'main' }, { label: 'next' }] }] };
    managerStore().persistMessage(id, { id: 'card', seq: 0, at: new Date().toISOString(), kind: 'assistant', turn: 'chat', text: '', streaming: false, commands: [], ask } as ManagerMessage);
    await request(`${BASE}/${id}`, { method: 'PATCH', body: { active: false } });
    const listed = (await (await request('/api/v1/workspace/questions')).json()) as { open: Array<{ key: string }>; counts: { live: number; older: number } };
    expect(listed.open.map((item) => item.key)).toEqual([`m:${id}:card`]);
    expect(listed.counts).toEqual({ live: 0, older: 0 });
    const answer = (body: unknown) => request(`/api/v1/workspace/questions/${encodeURIComponent(`m:${id}:card`)}/answer`, { method: 'POST', body });
    const refused = await answer({ text: 'Base: main' });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'manager inactive' });
    expect((await answer({ text: 'Base: main', reactivate: true })).status).toBe(200);
    expect(managerStore().get(id)?.inactive).toBeUndefined();
    await vi.waitFor(() => expect(engine.inFlight()).toBe(0), { timeout: 15_000 });
  });

  it('pages history oldest-first within the page, newest page by default', async () => {
    const { id } = await createManager();
    const log = await import('../managers/store.ts').then(({ ManagerStore }) => new ManagerStore(() => undefined));
    for (let seq = 0; seq < 5; seq += 1) log.persistMessage(id, { id: `m${seq}`, seq, at: 't', kind: 'notice', text: String(seq) });
    const latest = (await (await request(`${BASE}/${id}/messages?limit=2`)).json()) as { messages: Array<{ seq: number }>; hasMore: boolean };
    expect(latest.messages.map((message) => message.seq)).toEqual([3, 4]);
    expect(latest.hasMore).toBe(true);
    const older = (await (await request(`${BASE}/${id}/messages?before=3&limit=10`)).json()) as { messages: Array<{ seq: number }>; hasMore: boolean };
    expect(older.messages.map((message) => message.seq)).toEqual([0, 1, 2]);
    expect(older.hasMore).toBe(false);
  });

  describe('kind=user', () => {
    it('returns only the user\'s messages and keeps before/limit', async () => {
      const { id } = await createManager();
      const log = await import('../managers/store.ts').then(({ ManagerStore }) => new ManagerStore(() => undefined));
      const kinds = ['user', 'notice', 'user', 'notice', 'user'] as const;
      kinds.forEach((kind, seq) =>
        log.persistMessage(id, kind === 'user' ? { id: `m${seq}`, seq, at: 't', kind, text: 'q' } : { id: `m${seq}`, seq, at: 't', kind, text: 'x' }));
      const page = async (query: string) =>
        (await (await request(`${BASE}/${id}/messages?${query}`)).json()) as { messages: Array<{ seq: number }>; hasMore: boolean };
      expect((await page('kind=user&limit=2')).messages.map((m) => m.seq)).toEqual([2, 4]);
      const older = await page('kind=user&limit=2&before=4');
      expect(older.messages.map((m) => m.seq)).toEqual([0, 2]);
      expect(older.hasMore).toBe(false);
    });
  });

  describe('pending=1', () => {
    const page = async (query: string) =>
      (await (await request(`${query}`)).json()) as { messages: Array<{ id: string; seq: number }>; hasMore: boolean };
    const action = { type: 'add-job', name: 'Nightly', prompt: 'p', everyMinutes: 60 } as const;

    it('answers an empty page when nothing is waiting, with or without messages', async () => {
      const { id } = await createManager();
      expect(await page(`${BASE}/${id}/messages?pending=1`)).toEqual({ messages: [], hasMore: false });
      const log = await import('../managers/store.ts').then(({ ManagerStore }) => new ManagerStore(() => undefined));
      log.persistMessage(id, { id: 'n', seq: 0, at: 't', kind: 'notice', text: 'x' });
      log.persistMessage(id, { id: 'done', seq: 1, at: 't', kind: 'action', action, status: 'done' });
      expect(await page(`${BASE}/${id}/messages?pending=1`)).toEqual({ messages: [], hasMore: false });
    });

    it('returns only waiting actions, honours before and limit, and leaves the plain read alone', async () => {
      const { id } = await createManager();
      const log = await import('../managers/store.ts').then(({ ManagerStore }) => new ManagerStore(() => undefined));
      log.persistMessage(id, { id: 'a0', seq: 0, at: 't', kind: 'action', action, status: 'pending' });
      log.persistMessage(id, { id: 'n', seq: 1, at: 't', kind: 'notice', text: 'x' });
      log.persistMessage(id, { id: 'a2', seq: 2, at: 't', kind: 'action', action, status: 'rejected' });
      log.persistMessage(id, { id: 'a3', seq: 3, at: 't', kind: 'action', action, status: 'pending' });
      log.persistMessage(id, { id: 'a4', seq: 4, at: 't', kind: 'action', action, status: 'pending' });
      const newest = await page(`${BASE}/${id}/messages?pending=1&limit=2`);
      expect(newest.messages.map((message) => message.id)).toEqual(['a3', 'a4']);
      expect(newest.hasMore).toBe(true);
      const oldest = await page(`${BASE}/${id}/messages?pending=1&limit=2&before=3`);
      expect(oldest.messages.map((message) => message.id)).toEqual(['a0']);
      expect(oldest.hasMore).toBe(false);
      expect((await page(`${BASE}/${id}/messages`)).messages).toHaveLength(5);
    });

    it('refuses any other value', async () => {
      const { id } = await createManager();
      expect((await request(`${BASE}/${id}/messages?pending=0`)).status).toBe(400);
    });
  });

  it('keeps managerConfirm in the workspace ui-state and bounds what it accepts', async () => {
    const put = (managerConfirm: object) => request('/api/v1/workspace/ui-state', { method: 'PUT', body: { managerConfirm } });
    expect((await put({ 'merge-pr': false, 'enable-automation': true, 'add-job': true })).status).toBe(200);
    expect(await (await request('/api/v1/workspace/ui-state')).json()).toMatchObject({ managerConfirm: { 'merge-pr': false } });
    expect((await put({ 'merge-pr': 'no' })).status).toBe(400);
    expect((await put({ other: false })).status).toBe(400);
  });
});

describe('the dry-run manager turn', () => {
  let dir: string;
  const saved = { PATH: process.env.PATH, CEZ_MOCK_PACE: process.env.CEZ_MOCK_PACE };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-managers-mock-'));
    mkdirSync(join(dir, 'bin'));
    // Stands in for the shim: answers `status --json` and records every call.
    const shim = join(dir, 'bin', 'cez-manager');
    writeFileSync(shim, `#!/bin/sh
echo "$@" >> "${join(dir, 'calls')}"
case "$1" in
  status) echo '{"projects":[{"projectId":"p","tasks":[{"runId":"r1"}],"prs":[{"number":9,"draft":true},{"number":8}]}]}' ;;
  merge) echo proposed ;;
esac
`);
    chmodSync(shim, 0o755);
    process.env.PATH = `${join(dir, 'bin')}${delimiter}${process.env.PATH ?? ''}`;
    process.env.CEZ_MOCK_PACE = '0';
  });

  afterEach(() => {
    process.env.PATH = saved.PATH;
    if (saved.CEZ_MOCK_PACE === undefined) delete process.env.CEZ_MOCK_PACE; else process.env.CEZ_MOCK_PACE = saved.CEZ_MOCK_PACE;
    rmSync(dir, { recursive: true, force: true });
  });

  const turn = async (userPrompt: string) => {
    const events: AgentEvent[] = [];
    const bin = join(import.meta.dirname, '..', '..', 'scripts', 'mock-claude.mjs');
    const session = new ClaudeCliRunner({ bin }).startSession({ userPrompt, cwd: dir }, (event) => events.push(event), { autoEndAfterFirstTurn: true });
    await session.result;
    return {
      text: events.flatMap((event) => (event.type === 'text' ? [event.text] : [])).join('\n'),
      commands: events.flatMap((event) => (event.type === 'tool-call' ? [(event.input as { command: string }).command] : [])),
    };
  };

  it('is scripted: a command, a task card, no proposal unless asked', async () => {
    const { text, commands } = await turn('[cez-manager:chat]\nwhat is going on?');
    expect(commands).toEqual(['cez-manager status --json']);
    expect(text).toContain('[[task:p/r1]]');
  });

  it('proposes merging the first non-draft pull request when asked', async () => {
    const { text, commands } = await turn('[cez-manager:chat]\nplease merge what is ready');
    expect(commands[1]).toContain('cez-manager merge --project p 8');
    expect(text).toContain('[[pr:p/8]]');
  });

  it('does not read "merge" in anything before the user\'s own words', async () => {
    const { commands } = await turn('Since your last turn:\n- Merge of p#3: Merged #3\n\n[cez-manager:chat]\nhow are we?');
    expect(commands).toEqual(['cez-manager status --json']);
  });

  it('a watch with nothing new is quiet', async () => {
    expect((await turn('[cez-manager:watch]\nNew attention items: 0.')).text).toBe('MANAGER:QUIET');
  });
});

/**
 * The acceptance path for a long paste (2026-11-10, Notes Manager): a real cockpit socket, the
 * dry-run Claude, the real `cez-manager` shim and CLI. Nothing but a flag crosses the shell, and
 * the task's objective holds the user's text byte for byte.
 */
describe('filing a long paste, end to end', () => {
  const root = join(import.meta.dirname, '..', '..', '..', '..');
  const keys = ['CEZ_HOME', 'CEZ_DRY_RUN', 'CEZ_MANAGERS', 'CEZ_API_URL', 'CEZ_BIN', 'CEZ_MOCK_PACE'] as const;
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  let dir: string;
  let store: RunStore;
  let engine: ManagerEngine;
  let server: ReturnType<typeof serve>;
  let startRun: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cez-managers-paste-'));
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
    startRun = vi.fn(() => ({ id: 'filed-run' }));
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

  it('forwards a 20k+ multi-line Polish transcript with quotes, $ and backticks verbatim', async () => {
    const transcript = Array.from({ length: 240 }, (_, index) =>
      `[${String(index).padStart(3, '0')}] Łukasz: „Zażółć gęślą jaźń” — it's "ważne", budżet $${index}.50, odpal \`npm test\` albo $(whoami); 'koniec'`).join('\n');
    expect(transcript.length).toBeGreaterThan(20_000);
    const api = (path: string, body?: unknown) => fetch(`${process.env.CEZ_API_URL}/api/v1/workspace/managers${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const created = (await (await api('', { instructions: 'File notes', projects: 'all', cronMinutes: 0 })).json()) as { id: string };
    const text = `File this, please:\n\n${transcript}`;
    expect((await api(`/${created.id}/messages`, { text })).status).toBe(200);
    await vi.waitFor(async () => {
      const { messages } = (await (await api(`/${created.id}/messages`)).json()) as { messages: ManagerMessage[] };
      const reply = messages.find((message) => message.kind === 'assistant');
      expect(reply?.kind === 'assistant' && !reply.streaming).toBe(true);
    }, { timeout: 90_000, interval: 250 });

    const { messages } = (await (await api(`/${created.id}/messages`)).json()) as { messages: ManagerMessage[] };
    const reply = messages.find((message): message is Extract<ManagerMessage, { kind: 'assistant' }> => message.kind === 'assistant')!;
    expect(reply.error).toBeUndefined();
    expect(reply.commands.every((command) => !command.isError)).toBe(true);
    const filing = reply.commands.find((command) => command.summary.includes('task create'))!;
    expect(filing.summary).toContain('--attach-last-user-message');
    expect(filing.summary.length).toBeLessThan(200);
    expect(filing.output).toContain(`verbatim: ${text.length} characters`);
    expect(reply.text).toMatch(/\[\[task:[^\]]+\/filed-run\]\]/);
    expect(startRun).toHaveBeenCalledOnce();
    const objective = (startRun.mock.calls[0]?.[1] as { task: string }).task;
    expect(objective).toContain(`\n${text}\n`);
    expect(Buffer.from(objective).includes(Buffer.from(transcript))).toBe(true);
  }, 120_000);
});
