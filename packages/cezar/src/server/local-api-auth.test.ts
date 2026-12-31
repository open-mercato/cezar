import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { connectedProviderAuth } from './provider-auth.testkit.ts';
import { createApp, verifyWsUpgrade } from './server.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import {
  LOCAL_API_COOKIE,
  LOCAL_API_HEADER,
  LOCAL_API_OMIT_HEADER,
  LOCAL_API_QUERY,
  ensureLocalApiToken,
} from './local-api-token.ts';
import { runInRelayScope } from '../relay/scope.ts';

describe('local API credential', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  const savedRemote = process.env.CEZ_REMOTE;
  const savedDryRun = process.env.CEZ_DRY_RUN;
  const LOOPBACK = { host: '127.0.0.1:4321' };

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-local-auth-'));
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    delete process.env.CEZ_REMOTE;
    process.env.CEZ_DRY_RUN = '1';
    app = createApp({
      repoRoot,
      store,
      manager: {} as RunManager,
      version: '0.0.0-test',
      providerAuth: connectedProviderAuth(),
    });
  });

  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    if (savedRemote === undefined) delete process.env.CEZ_REMOTE;
    else process.env.CEZ_REMOTE = savedRemote;
    if (savedDryRun === undefined) delete process.env.CEZ_DRY_RUN;
    else process.env.CEZ_DRY_RUN = savedDryRun;
  });

  const bare = (path: string, init: RequestInit = {}) => {
    const headers = new Headers({ ...LOOPBACK, ...(init.headers ?? {}) });
    if (!headers.has(LOCAL_API_HEADER) && !headers.has('cookie')) headers.set(LOCAL_API_OMIT_HEADER, '1');
    return app.request(path, { ...init, headers });
  };

  it('leaves health reachable without a credential', async () => {
    expect((await bare('/api/v1/health')).status).toBe(200);
  });

  it('rejects sensitive local routes when the credential is missing', async () => {
    const routes: Array<[string, RequestInit]> = [
      ['/api/v1/agent-config', {}],
      ['/api/v1/agent-config/codex.user.config', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '', version: null }) }],
      ['/api/v1/terminal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/v1/runs/missing/terminal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/v1/providers/setup/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/v1/start-app', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/v1/tracker/connection', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' }],
      ['/api/v1/launch-key', {}],
    ];
    for (const [path, init] of routes) {
      const res = await bare(path, init);
      expect(res.status, path).toBe(401);
    }
  });

  it('rejects an invalid credential', async () => {
    const res = await bare('/api/v1/agent-config', { headers: { [LOCAL_API_HEADER]: '0'.repeat(64) } });
    expect(res.status).toBe(401);
  });

  it('accepts the header credential used by CLI clients', async () => {
    const res = await bare('/api/v1/agent-config', { headers: { [LOCAL_API_HEADER]: ensureLocalApiToken() } });
    expect(res.status).toBe(200);
  });

  it('accepts the browser cookie and still applies the origin guard', async () => {
    const token = ensureLocalApiToken();
    const ok = await bare('/api/v1/agent-config', { headers: { cookie: `${LOCAL_API_COOKIE}=${token}` } });
    expect(ok.status).toBe(200);
    const csrf = await bare('/api/v1/runs', {
      method: 'POST',
      headers: {
        cookie: `${LOCAL_API_COOKIE}=${token}`,
        origin: 'https://evil.tld',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ task: 'x', steps: [{ id: 'work', prompt: '{{task}}' }] }),
    });
    expect(csrf.status).toBe(403);
  });

  it('sets the cookie from a bootstrap navigation and keeps authorized reads working', async () => {
    const token = ensureLocalApiToken();
    const boot = await app.request(`/?${LOCAL_API_QUERY}=${token}`, { headers: LOOPBACK, redirect: 'manual' });
    expect(boot.status).toBe(302);
    expect(boot.headers.get('set-cookie') ?? '').toContain(`${LOCAL_API_COOKIE}=${token}`);
    const res = await apiRequest(app, '/api/v1/agent-config');
    expect(res.status).toBe(200);
  });

  it('lets a paired phone through the relay scope without the local credential', async () => {
    const res = await runInRelayScope({ deviceId: 'phone' }, () => bare('/api/v1/health'));
    expect(res.status).toBe(200);
    const listed = await runInRelayScope({ deviceId: 'phone' }, () => bare('/api/v1/projects'));
    expect(listed.status).not.toBe(401);
  });

  it('rejects a WebSocket upgrade without the credential and admits one that presents it', () => {
    const req = (headers: Record<string, string>) => ({ headers }) as IncomingMessage;
    expect(verifyWsUpgrade(req({ host: '127.0.0.1:4321' }))).toBe(false);
    expect(verifyWsUpgrade(req({ host: '127.0.0.1:4321', [LOCAL_API_HEADER]: '0'.repeat(64) }))).toBe(false);
    expect(verifyWsUpgrade(req({
      host: '127.0.0.1:4321',
      origin: 'http://127.0.0.1:4321',
      cookie: `${LOCAL_API_COOKIE}=${ensureLocalApiToken()}`,
    }))).toEqual({ trusted: true });
  });
});
