import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { githubBaseCiResponseSchema } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

// spec 2026-12-01-base-branch-ci-status — the route, against the dry-run forge.
describe('GET /api/v1/github/base-ci', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  const previousDryRun = process.env.CEZ_DRY_RUN;

  beforeAll(() => {
    process.env.CEZ_DRY_RUN = '1';
  });
  afterAll(() => {
    if (previousDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = previousDryRun;
  });
  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-baseci-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoRoot });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test' });
  });
  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('answers the contract shape for the named branch', async () => {
    const res = await apiRequest(app, '/api/v1/github/base-ci?branch=release/v1.2.x&refresh=1');
    expect(res.status).toBe(200);
    const body = githubBaseCiResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ available: true, baseCi: { branch: 'release/v1.2.x', state: 'passing' } });
  });

  it('rejects a branch that could reach gh as a flag', async () => {
    expect((await apiRequest(app, '/api/v1/github/base-ci?branch=--repo%3Devil/x')).status).toBe(400);
    expect((await apiRequest(app, '/api/v1/github/base-ci?branch=a%20b')).status).toBe(400);
  });
});
