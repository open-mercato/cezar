import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import { RunManager } from '../workflows/run.ts';
import { createApp } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';

/** `POST /runs/:id/mark-done` (#2053). */
describe('POST /runs/:id/mark-done', () => {
  let repoRoot: string;
  let store: RunStore;
  let manager: RunManager;
  let app: Hono;

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-mark-done-route-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    manager = new RunManager(store, repoRoot);
    app = createApp({ repoRoot, store, manager, version: '0.0.0-test', providerAuth: connectedProviderAuth() });
  });
  afterEach(() => {
    manager.dispose();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const post = (id: string) => apiRequest(app, `/api/v1/runs/${id}/mark-done`, { method: 'POST' });
  const failed = (extra: Record<string, unknown>) => {
    const run = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.updateRun(run.id, { status: 'running' });
    store.updateRun(run.id, { status: 'failed', error: 'x', finishedAt: new Date().toISOString(), ...extra });
    return run.id;
  };

  it('settles an idle-closed run as done', async () => {
    const id = failed({ idleClosedAt: new Date().toISOString() });
    const res = await post(id);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ done: true });
    expect(store.getRun(id)).toMatchObject({ status: 'done', completionReason: 'accepted' });
  });

  it('answers 409 for a run that is not idle-closed and 404 for an unknown one', async () => {
    expect((await post(failed({}))).status).toBe(409);
    const done = store.createRun({ title: 't', workflow: 'w', task: 't', steps: [] });
    store.updateRun(done.id, { status: 'running' });
    store.updateRun(done.id, { status: 'done' });
    expect((await post(done.id)).status).toBe(409);
    expect((await post('nope')).status).toBe(404);
  });
});
