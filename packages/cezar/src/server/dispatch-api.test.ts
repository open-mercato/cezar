import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { loadTaskTags, resolveTagRefs } from '../workspace/task-tags.ts';
import { RunManager } from '../workflows/run.ts';
import { WorkspaceSemaphore } from '../workspace/semaphore.ts';
import * as taskTags from '../workspace/task-tags.ts';
import { runTaskCommand } from '../dispatch/task-cli.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';

/**
 * The dispatch family (spec 2026-09-10-dispatch): both routes are thin over `RunManager.dispatch`
 * and `RunManager.recordReport`, so what is pinned here is the wiring — the gate, the validation,
 * the status codes, and that the manager is called with exactly the validated body.
 */
describe('the dispatch routes', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  let calls: Array<{ kind: 'dispatch' | 'report'; runId: string; body: unknown }>;
  let outcome: { id: string; branch?: string } | { refused: string };
  let reportOk: boolean;
  const savedFlag = process.env.CEZ_DISPATCH;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-dispatch-api-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    calls = [];
    outcome = { id: 'child-1', branch: 'cez/child1' };
    reportOk = true;
    process.env.CEZ_DISPATCH = '1';
    const manager = {
      dispatchAuthorizationRefusal: () => undefined,
      dispatch: (runId: string, body: unknown) => {
        calls.push({ kind: 'dispatch', runId, body });
        return outcome;
      },
      recordReport: (runId: string, body: unknown) => {
        calls.push({ kind: 'report', runId, body });
        return reportOk;
      },
    } as unknown as RunManager;
    app = createApp({ repoRoot, store, manager, version: '0.0.0-test', providerAuth: connectedProviderAuth() });
  });

  afterEach(() => {
    if (savedFlag === undefined) delete process.env.CEZ_DISPATCH;
    else process.env.CEZ_DISPATCH = savedFlag;
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('creates a child through the manager and answers its id and branch', async () => {
    const res = await apiRequest(app, '/api/v1/runs/parent-1/dispatch', json({ objective: 'take the flank', max_cost: 2 }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 'child-1', branch: 'cez/child1' });
    expect(calls).toEqual([{ kind: 'dispatch', runId: 'parent-1', body: { objective: 'take the flank', max_cost: 2 } }]);
  });

  it('answers a refusal as 409 with the reason', async () => {
    outcome = { refused: 'no budget left' };
    const res = await apiRequest(app, '/api/v1/runs/parent-1/dispatch', json({ objective: 'x' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'no budget left' });
  });

  it('refuses direct HTTP and CLI child creation for denied runs with a known address (#2382)', async () => {
    const manager = new RunManager(store, repoRoot, { semaphore: new WorkspaceSemaphore({ initial: { maxParallel: 0 } }) });
    const resolveTags = vi.spyOn(taskTags, 'resolveTagRefs').mockResolvedValue({ tags: [] });
    try {
      const parent = manager.startRun({ name: 'auth-test', source: 'built-in', steps: [{ id: 'task', prompt: '{{task}}' }] }, { task: 'use subagents', dispatchAuthorized: false });
      app = createApp({ repoRoot, store, manager, bootProjectId: 'default', version: 'test', providerAuth: connectedProviderAuth() });
      const path = `/api/v1/p/default/runs/${parent.id}/dispatch`;
      const before = JSON.stringify(store.listRuns());
      const res = await apiRequest(app, path, json({ objective: 'child', tags: [{ id: 'tt-existing001' }] }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: expect.stringContaining('disabled for this automation run') });
      expect(resolveTags).not.toHaveBeenCalled();
      const errors: string[] = [];
      const exit = await runTaskCommand(['create', 'child'], { CEZ_API_URL: 'http://127.0.0.1:4321', CEZ_PROJECT_ID: 'default', CEZ_TASK_ID: parent.id }, {
        fetch: (async (url: string | URL | Request, init?: RequestInit) => apiRequest(app, new URL(String(url)).pathname, init)) as typeof fetch,
        log: () => {}, error: (line) => errors.push(line),
      });
      expect(exit).toBe(1);
      expect(errors.join(' ')).toContain('disabled for this automation run');
      expect(JSON.stringify(store.listRuns())).toBe(before);
    } finally {
      resolveTags.mockRestore();
      manager.dispose();
    }
  });

  it('refuses an unknown --account before the manager is called (#1744)', async () => {
    const res = await apiRequest(app, '/api/v1/runs/parent-1/dispatch', json({ objective: 'x', account: 'ghost', runner: 'codex' }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('unknown codex account: ghost');
    expect(calls).toEqual([]);
  });

  it.each(['--tag', '--model', '--account'] as const)('refuses a credential in %s before writing the tag registry', async (flag) => {
    const parent = store.createRun({ title: 'parent', workflow: 'w', task: 'work', steps: [] });
    const key = 'synthetic-parent-tag-key';
    store.registerManagedRunSecret(parent.id, key);
    const before = await loadTaskTags();
    const res = await apiRequest(app, `/api/v1/runs/${parent.id}/dispatch`, json({
      objective: 'continue the work',
      tags: [{ name: 'otherwise valid' }, ...(flag === '--tag' ? [{ name: key }] : [])],
      ...(flag === '--model' ? { model: key } : {}),
      ...(flag === '--account' ? { account: key } : {}),
    }));
    expect(res.status).toBe(409);
    const error = await res.text();
    expect(error).toContain(flag);
    expect(error).not.toContain(key);
    expect(await loadTaskTags()).toEqual(before);
    expect(calls).toEqual([]);
  });

  it.each(['literal', 'escaped'] as const)('refuses a %s credential spanning JSON tokens in a control string', async (encoding) => {
    const parent = store.createRun({ title: 'parent', workflow: 'w', task: 'work', steps: [] });
    const key = 'fixture":"synthetic-value';
    store.registerManagedRunSecret(parent.id, key);
    const control = JSON.stringify({ fixture: 'synthetic-value' });
    const res = await apiRequest(app, `/api/v1/runs/${parent.id}/dispatch`, json({
      objective: 'continue the work',
      allowed_tools: [encoding === 'literal' ? control : JSON.stringify(control)],
    }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'dispatch received a credential in --tools' });
    expect(calls).toEqual([]);
  });

  it('checks a tag resolved by ID before adding it to a child', async () => {
    const parent = store.createRun({ title: 'parent', workflow: 'w', task: 'work', steps: [] });
    const key = 'synthetic-resolved-tag-key';
    const { tags: [existing] } = await resolveTagRefs([{ name: key }], repoRoot);
    if (!existing) throw new Error('test tag was not created');
    store.registerManagedRunSecret(parent.id, key);
    const before = await loadTaskTags();
    const res = await apiRequest(app, `/api/v1/runs/${parent.id}/dispatch`, json({
      objective: 'continue the work', tags: [{ id: existing.id }],
    }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'dispatch received a credential in --tag' });
    expect(await loadTaskTags()).toEqual(before);
    expect(calls).toEqual([]);
  });

  it('redacts a tag name in a registry refusal', async () => {
    const parent = store.createRun({ title: 'parent', workflow: 'w', task: 'work', steps: [] });
    const key = 'synthetic-foreign-tag-key';
    const { tags: [existing] } = await resolveTagRefs([{ name: key }], join(repoRoot, 'another-project'));
    if (!existing) throw new Error('test tag was not created');
    store.registerManagedRunSecret(parent.id, key);
    const res = await apiRequest(app, `/api/v1/runs/${parent.id}/dispatch`, json({
      objective: 'continue the work', tags: [{ id: existing.id }],
    }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'task tag "[REDACTED]" belongs to another project' });
    expect(calls).toEqual([]);
  });

  it('400s an order with an unknown key — a misspelled cap is a brake that did not fire', async () => {
    const res = await apiRequest(app, '/api/v1/runs/parent-1/dispatch', json({ objective: 'x', max_costs: 2 }));
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('records a report and answers ok; 404 for a run outside any tree', async () => {
    const report = { status: 'done', result: 'all green', evidence: ['npm test → 3 passed'], verdict: 'approve' };
    const res = await apiRequest(app, '/api/v1/runs/child-1/report', json(report));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(calls[0]).toMatchObject({ kind: 'report', runId: 'child-1' });
    expect(calls[0]?.body).toMatchObject({ ...report, side_effects: [], errors: [], suggestions: [] });
    reportOk = false;
    expect((await apiRequest(app, '/api/v1/runs/plain/report', json(report))).status).toBe(404);
  });

  it('notify hands the validated body to the run store; 404 for an unknown run, 400 for an unknown kind', async () => {
    const record = store.createRun({ title: 't', workflow: 'w', task: 'task', steps: [] });
    const notified: Array<{ runId: string; input: unknown }> = [];
    store.on('notify', (run: { id: string }, input: unknown) => notified.push({ runId: run.id, input }));
    const res = await apiRequest(app, `/api/v1/runs/${record.id}/notify`, json({ kind: 'ready-for-merge', pr: 12, head: 'abc1234' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(notified).toEqual([{ runId: record.id, input: { kind: 'ready-for-merge', pr: 12, head: 'abc1234' } }]);
    expect((await apiRequest(app, '/api/v1/runs/missing/notify', json({ kind: 'ci-green' }))).status).toBe(404);
    expect((await apiRequest(app, `/api/v1/runs/${record.id}/notify`, json({ kind: 'shipped' }))).status).toBe(400);
    expect(notified).toHaveLength(1);
  });

  it('answers 409 on every route while CEZ_DISPATCH=0, before touching the manager', async () => {
    process.env.CEZ_DISPATCH = '0';
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', providerAuth: connectedProviderAuth() });
    for (const path of ['/api/v1/runs/p/dispatch', '/api/v1/runs/p/report', '/api/v1/runs/p/notify']) {
      const res = await apiRequest(app, path, json({ objective: 'x', status: 'done', result: 'r', kind: 'ci-green' }));
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: string }).error).toMatch(/^dispatch is disabled on this cockpit \(CEZ_DISPATCH=0\).*stop and report/);
    }
  });

  it('notifies the manager of a known run; 400 for a bad body, 404 for an unknown run', async () => {
    const run = store.createRun({ title: 'worker', workflow: 'w', task: 'work', steps: [] });
    const heard: unknown[] = [];
    store.on('notify', (_run, input) => heard.push(input));
    const body = { kind: 'ready-for-merge', pr: 12, head: 'abc1234' };
    const res = await apiRequest(app, `/api/v1/runs/${run.id}/notify`, json(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(heard).toEqual([body]);
    expect((await apiRequest(app, `/api/v1/runs/${run.id}/notify`, json({ kind: 'shipped' }))).status).toBe(400);
    expect((await apiRequest(app, `/api/v1/runs/${run.id}/notify`, json({ kind: 'ci-green', head: 'not a sha' }))).status).toBe(400);
    expect((await apiRequest(app, '/api/v1/runs/nope/notify', json({ kind: 'ci-green' }))).status).toBe(404);
    expect(heard).toHaveLength(1);
  });
});
