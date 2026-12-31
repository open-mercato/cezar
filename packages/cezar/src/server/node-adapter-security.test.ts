import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('Node adapter static path decoding (GHSA-rmxm-3fg6-px4f)', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'cezar-adapter-static-'));
    await mkdir(join(root, 'static', 'admin'), { recursive: true });
    await writeFile(join(root, 'static', 'admin', 'secret.txt'), 'private fixture');
    await writeFile(join(root, 'static', 'hello world.txt'), 'public space');
    await writeFile(join(root, 'static', '炎.txt'), 'public Unicode');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('does not serve a protected file through a second path decode', async () => {
    const app = new Hono();
    app.use('/static/admin/*', async (c) => c.text('Unauthorized', 401));
    app.use('/static/*', serveStatic({ root }));

    // Both ordinary spellings must still pass through the prefix middleware.
    for (const path of ['/static/admin/secret.txt', '/static/%61dmin/secret.txt']) {
      const response = await app.request(path);
      expect(response.status).toBe(401);
      expect(await response.text()).toBe('Unauthorized');
    }

    // Routing and file lookup must not interpret this malformed encoding differently.
    const response = await app.request('/static/%%36%31dmin/secret.txt');
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('private fixture');
  });

  it('continues serving normal encoded spaces and Unicode filenames', async () => {
    const app = new Hono().use('/static/*', serveStatic({ root }));
    for (const [path, body] of [
      ['/static/hello%20world.txt', 'public space'],
      ['/static/%E7%82%8E.txt', 'public Unicode'],
    ] as const) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(body);
    }
  });
});

// Resolve the same installed Hono package used by the adapter tests above.
describe('Hono resolution (GHSA-fchq-xxfc-3c5m)', () => {
  it('keeps workspace floors and every locked/installed copy on a patched 4.x version', () => {
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    for (const workspace of ['packages/cezar', 'packages/api-client']) {
      const manifest = JSON.parse(readFileSync(join(root, workspace, 'package.json'), 'utf8'));
      expect(manifest.dependencies.hono).toBe('^4.13.26');
      expect(packages[workspace].dependencies.hono).toBe(manifest.dependencies.hono);
    }
    const copies = Object.entries(packages).filter(([path]) => /(?:^|\/)node_modules\/hono$/.test(path));
    expect(copies.length).toBeGreaterThan(0);
    for (const [path, entry] of copies) {
      const locked = entry as { version: string };
      const installed = JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) as { version: string };
      expect(installed.version, path).toBe(locked.version);
      const [major, minor, patch] = installed.version.split('.').map(Number);
      expect(major, path).toBe(4);
      expect(minor! > 13 || (minor === 13 && patch! >= 26), `${path}: ${installed.version}`).toBe(true);
    }
  });

  it('continues serving ordinary routed JSON responses', async () => {
    const app = new Hono().get('/health', (c) => c.json({ ok: true }));
    const response = await app.request('/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});
