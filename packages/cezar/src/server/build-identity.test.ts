import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';
import { BUILD_HEADER, buildIdFromHtml, createDiskBuildWatch, DISK_BUILD_HEADER, readServerBuildId, readWebBuildId, SERVER_DISK_HEADER } from './build-identity.ts';
import { apiRequest } from './loopback-request.testkit.ts';
import { createApp } from './server.ts';

describe('the server build identity', () => {
  let dir: string;
  let store: RunStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-build-id-'));
    mkdirSync(join(dir, '.ai/cezar'), { recursive: true });
    store = RunStore.open(join(dir, '.ai/cezar'));
  });
  afterEach(() => {
    store.flush();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the stamp the web build puts in index.html', () => {
    expect(buildIdFromHtml('<head><meta name="cezar-build" content="0.21.0+abc.lz1"></head>')).toBe('0.21.0+abc.lz1');
    expect(buildIdFromHtml('<head><title>cezar</title></head>')).toBeNull();
    writeFileSync(join(dir, 'index.html'), '<meta name="cezar-build" content="b1">');
    expect(readWebBuildId(dir)).toBe('b1');
    expect(readWebBuildId(join(dir, 'missing'))).toBeNull();
  });

  it('sends the boot build on API responses, and nothing without one', async () => {
    const app = createApp({ repoRoot: dir, store, manager: {} as RunManager, version: '0.0.0', webBuildId: 'b1' });
    for (const path of ['/api/v1/workspace/self-update', '/api/v1/no-such-route']) {
      expect((await apiRequest(app, path)).headers.get(BUILD_HEADER)).toBe('b1');
    }
    const bare = createApp({ repoRoot: dir, store, manager: {} as RunManager, version: '0.0.0', webBuildId: null });
    expect((await apiRequest(bare, '/api/v1/workspace/self-update')).headers.get(BUILD_HEADER)).toBeNull();
  });

  it('re-reads the builds on disk at most once per interval, and flags only a different server stamp', () => {
    const web = join(dir, 'web');
    const server = join(dir, 'dist');
    mkdirSync(web);
    mkdirSync(server);
    writeFileSync(join(web, 'index.html'), '<meta name="cezar-build" content="w1">');
    writeFileSync(join(server, 'build-id'), 's1\n');
    expect(readServerBuildId(server)).toBe('s1');
    let t = 0;
    const disk = createDiskBuildWatch({ webDist: web, serverDist: server, bootServer: 's1', intervalMs: 1000, now: () => t });
    expect(disk()).toEqual({ web: 'w1', serverChanged: false });

    writeFileSync(join(web, 'index.html'), '<meta name="cezar-build" content="w2-longer">');
    t = 500;
    expect(disk().web).toBe('w1'); // inside the interval: no disk access
    t = 1000;
    expect(disk()).toEqual({ web: 'w2-longer', serverChanged: false });

    rmSync(join(server, 'build-id')); // mid-build: missing is not a change
    t = 2000;
    expect(disk().serverChanged).toBe(false);
    writeFileSync(join(server, 'build-id'), 's2-new\n');
    t = 3000;
    expect(disk().serverChanged).toBe(true);

    const unstamped = createDiskBuildWatch({ webDist: web, serverDist: server, bootServer: null });
    expect(unstamped().serverChanged).toBeNull();
  });

  it('sends the disk builds on API responses', async () => {
    let disk = { web: 'w2' as string | null, serverChanged: null as boolean | null };
    const app = createApp({ repoRoot: dir, store, manager: {} as RunManager, version: '0.0.0', webBuildId: 'w1', diskBuild: () => disk });
    let res = await apiRequest(app, '/api/v1/workspace/self-update');
    expect(res.headers.get(BUILD_HEADER)).toBe('w1');
    expect(res.headers.get(DISK_BUILD_HEADER)).toBe('w2');
    expect(res.headers.get(SERVER_DISK_HEADER)).toBeNull();
    disk = { web: null, serverChanged: true };
    res = await apiRequest(app, '/api/v1/workspace/self-update');
    expect(res.headers.get(DISK_BUILD_HEADER)).toBeNull();
    expect(res.headers.get(SERVER_DISK_HEADER)).toBe('changed');
    disk = { web: null, serverChanged: false };
    expect((await apiRequest(app, '/api/v1/workspace/self-update')).headers.get(SERVER_DISK_HEADER)).toBe('same');
  });

  it('puts the builds in the health payload, which the health topic pushes to an idle cockpit', async () => {
    const app = createApp({ repoRoot: dir, store, manager: {} as RunManager, version: '0.0.0', webBuildId: 'w1', diskBuild: () => ({ web: 'w2', serverChanged: true }) });
    const body = await (await apiRequest(app, '/api/v1/health')).json() as { build?: unknown };
    expect(body.build).toEqual({ web: 'w1', diskWeb: 'w2', server: 'changed' });
    const bare = createApp({ repoRoot: dir, store, manager: {} as RunManager, version: '0.0.0', webBuildId: null, diskBuild: () => ({ web: null, serverChanged: null }) });
    expect(((await (await apiRequest(bare, '/api/v1/health')).json()) as { build?: unknown }).build).toBeUndefined();
  });
});
