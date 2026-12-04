import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { previewHeartbeatResponseSchema } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { heartbeatPorts, resetPreviewHeartbeats } from './preview/heartbeat.ts';
import { createApp } from './server.ts';

/** `POST /api/v1/preview/heartbeat` — plain Preview's "still on screen" (PR #2657 review, finding 2). */
describe('the preview heartbeat API', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  const remote = process.env.CEZ_REMOTE;

  const post = (body: unknown) =>
    apiRequest(app, '/api/v1/preview/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    delete process.env.CEZ_REMOTE;
    resetPreviewHeartbeats();
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-heartbeat-api-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });
  afterEach(() => {
    resetPreviewHeartbeats();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    if (remote === undefined) delete process.env.CEZ_REMOTE;
    else process.env.CEZ_REMOTE = remote;
  });

  it('records the port of a loopback address, in the contract shape', async () => {
    const res = await post({ url: 'http://localhost:5173/dashboard' });
    expect(res.status).toBe(200);
    expect(previewHeartbeatResponseSchema.safeParse(await res.json()).success).toBe(true);
    expect(heartbeatPorts(60_000)).toEqual([5173]);
  });

  it("records a run's beat for that run only", async () => {
    expect((await post({ url: 'http://localhost:5173/', runId: 'run-a' })).status).toBe(200);
    expect(heartbeatPorts(60_000, Date.now(), 'run-a')).toEqual([5173]);
    expect(heartbeatPorts(60_000, Date.now(), 'run-b')).toEqual([]);
    expect((await post({ url: 'http://localhost:5173/', runId: '' })).status).toBe(400);
  });

  it('refuses a non-loopback or non-http address and records nothing', async () => {
    for (const url of ['http://example.com:5173/', 'https://localhost:5173/', 'nonsense']) {
      const res = await post({ url });
      expect(res.status).toBe(400);
    }
    expect((await post({})).status).toBe(400);
    expect(heartbeatPorts(60_000)).toEqual([]);
  });
});
