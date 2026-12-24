import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ForgeHosts, forgeHostCachePath, probeForgeHost } from './forge-hosts.ts';

const HOST = 'forge.example.test';
const second = 'other.example.test';
const DAY = 24 * 60 * 60_000;

const gitlab = () => new Response(null, { status: 401, headers: { 'x-gitlab-meta': '{}' } });

it('builds the forge cache path from the given home or CEZ_HOME', () => {
  expect(forgeHostCachePath('sample-home')).toBe(join('sample-home', '.cache', 'cez', 'forge-hosts.json'));
  expect(forgeHostCachePath('sample-home', 'cezar-home')).toBe(join('cezar-home', 'cache', 'forge-hosts.json'));
});

it('probes just the host over HTTPS without credentials and identifies GHES before its redirect', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
    status: 302, headers: { 'x-github-request-id': 'synthetic-request-id', location: 'https://login.example.test/' },
  }));
  expect(await probeForgeHost(HOST, fetcher)).toBe('github');
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://${HOST}/api/v4/version`, {
    credentials: 'omit', redirect: 'manual', signal: expect.any(AbortSignal),
  });
  expect(await probeForgeHost('https://forge.example.test/path', fetcher)).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([
  [200, true, 'gitlab'], [401, true, 'gitlab'], [401, false, null], [404, false, null], [302, true, null], [503, false, 'unreachable'],
] as const)('classifies HTTP %s, GitLab header present: %s', async (status, header, kind) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
    status, headers: header ? { 'x-gitlab-meta': '{}' } : {},
  }));
  expect(await probeForgeHost(HOST, fetcher)).toBe(kind);
});

describe('forge host detection', () => {
  let dir: string;
  let time: number;
  let env: NodeJS.ProcessEnv;
  const fetcher = vi.fn<typeof fetch>();
  const service = () => new ForgeHosts(join(dir, 'forge-hosts.json'), env, fetcher, () => time);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-forge-hosts-'));
    env = { GH_CONFIG_DIR: dir, GLAB_CONFIG_DIR: dir };
    time = 0;
    fetcher.mockReset().mockImplementation(async () => gitlab());
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('recognises names and CLI config without probing, and a host in both stays on GitHub', async () => {
    writeFileSync(join(dir, 'hosts.yml'), `${HOST}:\n  user: synthetic\n`);
    writeFileSync(join(dir, 'config.yml'), `hosts:\n  ${HOST}: {}\n  ${second}: {}\n`);
    const hosts = service();
    const known = ['github.com', 'team.ghe.com', 'gitlab.com', HOST, second];
    expect(known.map((host) => hosts.detect(host)?.via)).toEqual(['remote', 'remote', 'remote', 'gh', 'glab']);
    expect(known.map((host) => hosts.detect(host)?.kind)).toEqual(['github', 'github', 'gitlab', 'github', 'gitlab']);
    expect(known.every((host) => hosts.check(host) === undefined)).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('coalesces requests, keeps answers for 30 days, and restores them on restart', async () => {
    const hosts = service();
    const pending = hosts.check(HOST);
    expect(hosts.question(HOST)).toBe('checking');
    expect(hosts.check(HOST)).toBe(pending);
    await pending;
    const restart = service();
    expect(restart.detect(HOST)).toEqual({ kind: 'gitlab', host: HOST, via: 'server' });
    expect(restart.detect(second)).toBeNull();
    time += 30 * DAY - 1;
    expect(restart.check(HOST)).toBeUndefined();
    time += 1;
    await restart.check(HOST);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('asks after an unknown answer, retries after a day, and reuses a Neither answer', async () => {
    fetcher.mockImplementation(async () => new Response(null, { status: 404 }));
    const hosts = service();
    await hosts.check(HOST);
    expect(hosts.question(HOST)).toBe('ask');
    time += DAY - 1;
    expect(hosts.check(HOST)).toBeUndefined();
    time += 1;
    await hosts.check(HOST);
    await hosts.remember(HOST, { kind: 'none' });
    expect(service().question(HOST)).toBeUndefined();
    expect(service().check(HOST, true)).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('backs off after a timeout and lets a manual recheck retry when requested', async () => {
    fetcher.mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'));
    const hosts = service();
    await hosts.check(HOST);
    expect(hosts.question(HOST)).toBe('ask');
    time += 60_000;
    expect(hosts.check(HOST)).toBeUndefined();
    await hosts.check(HOST, true);
    expect(hosts.detect(HOST)?.kind).toBe('gitlab');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each(['CEZ_DRY_RUN', 'CEZ_FORGE_PROBE'] as const)('skips the network with %s but keeps local detection', (flag) => {
    env[flag] = flag === 'CEZ_DRY_RUN' ? '1' : '0';
    expect(service().check(HOST)).toBeUndefined();
    expect(service().detect('gitlab.com')?.kind).toBe('gitlab');
    expect(fetcher).not.toHaveBeenCalled();
  });
});
