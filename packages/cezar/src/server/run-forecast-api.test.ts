import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runForecastSchema } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';
import { createApp } from './server.ts';

/** `GET /run-forecast` over HTTP (spec 2026-11-30-run-forecast). */
describe('run forecast API', () => {
  const savedHome = process.env.CEZ_HOME;
  let home: string;
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;

  beforeEach(() => {
    home = mkdtempSync(join(realpathSync(tmpdir()), 'cez-forecast-home-'));
    repoRoot = mkdtempSync(join(realpathSync(tmpdir()), 'cez-forecast-repo-'));
    process.env.CEZ_HOME = home;
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as unknown as RunManager, version: '0.0.0-test', providerAuth: connectedProviderAuth() });
  });

  afterEach(() => {
    store.flush();
    for (const dir of [home, repoRoot]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    if (savedHome === undefined) delete process.env.CEZ_HOME;
    else process.env.CEZ_HOME = savedHome;
  });

  const seed = (tokens: number) => {
    const created = store.createRun({ title: 't', workflow: 'quick-task', task: 'fix the thing', steps: [] });
    store.updateRun(created.id, {
      status: 'review',
      runner: 'claude',
      startedAt: '2026-11-01T10:00:00.000Z',
      finishedAt: '2026-11-01T10:05:00.000Z',
      tokensUsed: tokens,
    });
  };

  it('answers unavailable on an empty project', async () => {
    const res = await apiRequest(app, '/api/v1/run-forecast');
    expect(res.status).toBe(200);
    expect(runForecastSchema.parse(await res.json())).toEqual({ available: false });
  });

  it('forecasts from finished runs, on both mounts', async () => {
    for (const t of [100, 200, 300]) seed(t);
    for (const path of ['/api/v1/run-forecast?runner=claude&chars=12', '/api/v1/p/default/run-forecast?runner=claude&chars=12']) {
      const res = await apiRequest(app, path);
      expect(res.status).toBe(200);
      expect(runForecastSchema.parse(await res.json())).toMatchObject({
        available: true,
        basis: 'source-runner',
        samples: 3,
        tokens: { median: 200 },
        durationMs: { median: 300_000 },
      });
    }
  });

  it('times samples by the turns in their event logs, and rereads a log that grew', async () => {
    for (const t of [100, 200, 300]) seed(t);
    const ids = store.listRuns().map((run) => run.id);
    const logOf = (id: string) => join(repoRoot, '.ai/cezar/runs', `${id}.ndjson`);
    mkdirSync(join(repoRoot, '.ai/cezar/runs'), { recursive: true });
    const turn = (id: string, turnId: string, from: string, to: string) =>
      appendFileSync(
        logOf(id),
        `${JSON.stringify({ type: 'turn.started', turnId, stepId: 'task', ts: from })}\n` +
          `${JSON.stringify({ type: 'turn.completed', turnId, stepId: 'task', ts: to })}\n`,
      );
    // 20 s of agent work inside a 5 min wall-clock span.
    for (const id of ids) turn(id, 't1', '2026-11-01T10:00:00.000Z', '2026-11-01T10:00:20.000Z');
    const median = async () => {
      const body = runForecastSchema.parse(await (await apiRequest(app, '/api/v1/run-forecast?runner=claude')).json());
      return body.available ? body.durationMs.median : undefined;
    };
    expect(await median()).toBe(20_000);
    // Another 40 s turn on every run; a fresh mtime must invalidate the cache.
    for (const id of ids) {
      turn(id, 't2', '2026-11-01T10:03:00.000Z', '2026-11-01T10:03:40.000Z');
      utimesSync(logOf(id), new Date(), new Date(Date.now() + 5_000));
    }
    expect(await median()).toBe(60_000);
  });

  it('rejects a malformed query', async () => {
    const res = await apiRequest(app, '/api/v1/run-forecast?source=nope');
    expect(res.status).toBe(400);
  });
});
