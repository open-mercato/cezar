import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { designProxyResponseSchema } from '@open-mercato/cezar-contract';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { DesignProxies } from './preview/design-proxy.ts';
import { createApp } from './server.ts';

/**
 * `POST /api/v1/preview/design-proxy` — the route behind the Preview tab's Design Mode (spec
 * `.ai/specs/2026-10-09-design-mode.md`).
 *
 * The proxy itself is `preview/design-proxy.test.ts`. Under test here is the route's policy:
 * capability first (409), then the address (400), and the server never mirroring itself.
 */
describe('the design-proxy API', () => {
  let repoRoot: string;
  let store: RunStore;
  let proxies: DesignProxies;
  let app: Hono;
  const env = { remote: process.env.CEZ_REMOTE, design: process.env.CEZ_DESIGN_MODE };

  const post = (body: unknown) =>
    apiRequest(app, '/api/v1/preview/design-proxy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    delete process.env.CEZ_REMOTE;
    delete process.env.CEZ_DESIGN_MODE;
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-design-api-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    proxies = new DesignProxies();
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', designProxies: proxies });
  });
  afterEach(() => {
    proxies.closeAll();
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    for (const [name, value] of [['CEZ_REMOTE', env.remote], ['CEZ_DESIGN_MODE', env.design]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('opens a mirror for a loopback dev server, in the contract shape', async () => {
    const res = await post({ target: 'http://localhost:5173', parentOrigin: 'http://localhost:4321' });
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    expect(designProxyResponseSchema.safeParse(body).success).toBe(true);
    expect((body as { origin: string }).origin).toMatch(/^http:\/\/localhost:\d+$/);
    expect(proxies.size).toBe(1);
  });

  it('refuses an address that is not a local http dev server with 400', async () => {
    const res = await post({ target: 'https://github.com', parentOrigin: 'http://localhost:4321' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(proxies.size).toBe(0);
  });

  it('refuses a malformed body in middleware', async () => {
    expect((await post({ target: 5 })).status).toBe(400);
    expect(proxies.size).toBe(0);
  });

  it('answers 409 and opens nothing when CEZ_DESIGN_MODE=0', async () => {
    process.env.CEZ_DESIGN_MODE = '0';
    const res = await post({ target: 'http://localhost:5173', parentOrigin: 'http://localhost:4321' });
    expect(res.status).toBe(409);
    expect(proxies.size).toBe(0);
  });

  it('answers 409 on a hosted cockpit, where a loopback mirror reaches nobody', async () => {
    process.env.CEZ_REMOTE = '1';
    const res = await post({ target: 'http://localhost:5173', parentOrigin: 'http://localhost:4321' });
    expect(res.status).toBe(409);
    expect(proxies.size).toBe(0);
  });

  it('answers 409 on the mirror route when the picker is host-delivered', async () => {
    process.env.CEZ_REMOTE = '1';
    process.env.CEZ_DESIGN_MODE = 'hosted';
    const res = await post({ target: 'http://localhost:5173', parentOrigin: 'http://localhost:4321' });
    expect(res.status).toBe(409);
  });
});

/** `GET /api/v1/preview/picker.js` — the host contract (spec `2026-11-28-hosted-design-mode`). */
describe('the hosted picker route', () => {
  let repoRoot: string;
  let store: RunStore;
  let app: Hono;
  const env = { remote: process.env.CEZ_REMOTE, design: process.env.CEZ_DESIGN_MODE };
  const UP = 'https://3000-abc.apps.example.com';
  const COCKPIT = 'https://cezar-abc.apps.example.com';
  const get = (query: string, headers: Record<string, string> = {}) =>
    apiRequest(app, `/api/v1/preview/picker.js?${query}`, { headers });
  const q = (upstream: string, ...parents: string[]) =>
    new URLSearchParams([['upstream', upstream], ...parents.map((p) => ['parent', p] as [string, string])]).toString();

  beforeEach(() => {
    process.env.CEZ_REMOTE = '1';
    process.env.CEZ_DESIGN_MODE = 'hosted';
    repoRoot = mkdtempSync(join(tmpdir(), 'cez-picker-api-'));
    mkdirSync(join(repoRoot, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(repoRoot, '.ai/cezar'));
    app = createApp({ repoRoot, store, manager: {} as RunManager, version: '0.0.0-test', designProxies: new DesignProxies() });
  });
  afterEach(() => {
    store.flush();
    rmSync(repoRoot, { recursive: true, force: true });
    for (const [name, value] of [['CEZ_REMOTE', env.remote], ['CEZ_DESIGN_MODE', env.design]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('serves the picker configured for the listed parents, uncached', async () => {
    const res = await get(q(UP, COCKPIT, 'https://4321-abc.apps.example.com'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const body = await res.text();
    expect(body).toContain(`"parentOrigins":["${COCKPIT}","https://4321-abc.apps.example.com"]`);
    expect(body).toContain(`"upstreamOrigin":"${UP}"`);
    expect(() => new Function(body)).not.toThrow();
  });

  it.each([
    ['a bad origin', q('not-an-origin', COCKPIT)],
    ['an origin with a path', q(`${UP}/x`, COCKPIT)],
    ['an origin with a trailing slash', q(`${UP}/`, COCKPIT)],
    ['an origin with credentials', q('https://user:pw@app.example.com', COCKPIT)],
    ['a non-canonical (uppercase) origin', q('https://App.Example.com', COCKPIT)],
    ['a non-http scheme', q('ftp://app.example.com', COCKPIT)],
    ['an upstream port outside the valid range', q(`${UP}:65536`, COCKPIT)],
    ['a malformed IPv6 parent', q(UP, 'https://[a]')],
    ['a parent with an explicit default port', q(UP, `${COCKPIT}:443`)],
    ['a parent with a query', q(UP, `${COCKPIT}?x=1`)],
    ['no parent', q(UP)],
    ['more than four parents', q(UP, ...[1, 2, 3, 4, 5].map((n) => `https://c${n}.example.com`))],
    ['a loopback upstream', q('http://localhost:3000', COCKPIT)],
    ['a link-local upstream', q('http://169.254.169.254', COCKPIT)],
    ['an IPv4-mapped link-local upstream', q('http://[::ffff:a9fe:a9fe]', COCKPIT)],
    ['an upstream that is a parent', q(COCKPIT, COCKPIT)],
  ])('refuses %s with 400', async (_name, query) => {
    const res = await get(query);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.any(String) });
  });

  it.each(['', ':443'])("refuses an upstream equal to the request's own Host (port %s)", async (port) => {
    const res = await get(q(UP, COCKPIT), { host: new URL(UP).host + port });
    expect(res.status).toBe(400);
  });

  it.each([
    ['unset', undefined],
    ['0', '0'],
  ])('answers 409 when CEZ_DESIGN_MODE is %s', async (_name, value) => {
    if (value === undefined) delete process.env.CEZ_DESIGN_MODE;
    else process.env.CEZ_DESIGN_MODE = value;
    expect((await get(q(UP, COCKPIT))).status).toBe(409);
  });

  it('answers 409 on a local cockpit', async () => {
    delete process.env.CEZ_REMOTE;
    expect((await get(q(UP, COCKPIT))).status).toBe(409);
  });
});
