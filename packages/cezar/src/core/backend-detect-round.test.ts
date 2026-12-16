import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedProbe, detectEnvironment, FOUND_PROBE_TTL_MS, invalidateEnvironment, MISSING_PROBE_TTL_MS, sharedRound } from './backend-detect.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('sharedRound', () => {
  it('shares one in-flight probe between concurrent callers, then starts a fresh one', async () => {
    let calls = 0;
    const pending = [deferred<number>(), deferred<number>()];
    const round = sharedRound(() => pending[calls++]!.promise);
    const a = round.get();
    const b = round.get();
    expect(a).toBe(b);
    expect(calls).toBe(1);
    pending[0]!.resolve(1);
    await expect(a).resolves.toBe(1);
    const c = round.get();
    expect(calls).toBe(2);
    pending[1]!.resolve(2);
    await expect(c).resolves.toBe(2);
  });

  it('never hands a caller after invalidate() the round that began before it', async () => {
    let calls = 0;
    const pending = [deferred<string>(), deferred<string>(), deferred<string>()];
    const round = sharedRound(() => pending[calls++]!.promise);
    const stale = round.get();
    round.invalidate();
    const fresh = round.get();
    expect(fresh).not.toBe(stale);
    expect(calls).toBe(2);
    // The stale round settling must not drop the fresh one that later callers share.
    pending[0]!.resolve('before install');
    await stale;
    expect(round.get()).toBe(fresh);
    expect(calls).toBe(2);
    pending[1]!.resolve('after install');
    await expect(fresh).resolves.toBe('after install');
  });
});

describe('cachedProbe', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reuses a found CLI for 10 minutes instead of re-spawning it on every health tick', async () => {
    let t = 0;
    const probe = vi.fn(async () => ({ name: 'codex' as const, available: true, version: '1.0.0' }));
    const cached = cachedProbe(probe, () => t);
    await cached.get();
    t = 5_000; await cached.get();
    t = FOUND_PROBE_TTL_MS - 1; await cached.get();
    expect(probe).toHaveBeenCalledTimes(1);
    t = FOUND_PROBE_TTL_MS + 1; await cached.get();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('re-probes a missing CLI after a minute, so an install shows up soon', async () => {
    let t = 0;
    const probe = vi.fn(async () => ({ name: 'codex' as const, available: false }));
    const cached = cachedProbe(probe, () => t);
    await cached.get();
    t = MISSING_PROBE_TTL_MS - 1; await cached.get();
    expect(probe).toHaveBeenCalledTimes(1);
    t = MISSING_PROBE_TTL_MS + 1; await cached.get();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('re-probes when PATH, a CEZ_* override or gh auth env changes, and after invalidate()', async () => {
    const probe = vi.fn(async () => ({ name: 'codex' as const, available: true }));
    const cached = cachedProbe(probe, () => 0);
    await cached.get();
    vi.stubEnv('CEZ_CODEX_BIN', '/fixture/bin/codex');
    await cached.get();
    vi.stubEnv('PATH', '/fixture/bin');
    await cached.get();
    vi.stubEnv('GH_TOKEN', 'fixture-token');
    await cached.get();
    expect(probe).toHaveBeenCalledTimes(4);
    cached.invalidate();
    await cached.get();
    expect(probe).toHaveBeenCalledTimes(5);
  });

  it('never joins or caches a probe started under an env that has since changed', async () => {
    const old = deferred<{ name: 'codex'; available: boolean }>();
    const probe = vi.fn()
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValue({ name: 'codex', available: true, version: 'new-env' });
    const cached = cachedProbe(probe, () => 0);
    const first = cached.get();
    vi.stubEnv('CEZ_CODEX_BIN', '/fixture/bin/codex-new');
    expect((await cached.get()).version).toBe('new-env');
    old.resolve({ name: 'codex', available: false });
    expect((await first).available).toBe(false);
    expect((await cached.get()).version).toBe('new-env');
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('can re-check a found CLI on a shorter TTL (gh: signed in)', async () => {
    let t = 0;
    const probe = vi.fn(async () => ({ name: 'gh' as const, available: true }));
    const cached = cachedProbe(probe, () => t, MISSING_PROBE_TTL_MS);
    await cached.get();
    t = MISSING_PROBE_TTL_MS + 1; await cached.get();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('never caches a probe that began before invalidate()', async () => {
    let resolveOld!: (value: { name: 'codex'; available: boolean }) => void;
    const probe = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValue({ name: 'codex', available: true, version: '2.0.0' });
    const cached = cachedProbe(probe, () => 0);
    const old = cached.get();
    cached.invalidate();
    resolveOld({ name: 'codex', available: false });
    await old;
    expect((await cached.get()).version).toBe('2.0.0');
  });
});

describe('detectEnvironment', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-detect-'));
    vi.stubEnv('PATH', dir);
    vi.stubEnv('CEZ_DRY_RUN', '');
    // Product-path tests may clear VITEST. Pin every override to the fixture dir first,
    // including CLIs whose resolvers fall back to install locations outside PATH.
    for (const name of ['CLAUDE', 'CODEX', 'OPENCODE', 'CURSOR_AGENT', 'PI', 'JUNIE', 'AGY', 'COPILOT', 'OMP', 'GEMINI', 'KIMI']) {
      vi.stubEnv(`CEZ_${name}_BIN`, join(dir, 'missing'));
    }
    invalidateEnvironment();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    invalidateEnvironment();
    rmSync(dir, { recursive: true, force: true });
  });

  const script = (path: string, body: string) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  const find = async (name: string) => (await detectEnvironment()).find((check) => check.name === name)!;

  it.skipIf(process.platform === 'win32')('does not execute host agent CLIs under Vitest', async () => {
    const body = `echo ran > "$0.ran"\necho '1.0.0'`;
    script(join(dir, 'agy'), body);
    script(join(dir, 'codex-fixture'), body);
    vi.stubEnv('CEZ_AGY_BIN', undefined);
    vi.stubEnv('CEZ_CODEX_BIN', join(dir, 'codex-fixture'));
    const checks = await detectEnvironment();
    expect(readdirSync(dir).filter((file) => file.endsWith('.ran')), 'agent CLIs were executed').toEqual([]);
    expect(checks).toEqual(expect.arrayContaining([
      { name: 'antigravity', available: false, hint: expect.stringContaining('agy') },
      { name: 'codex', available: false, hint: expect.stringContaining('codex') },
    ]));
  });

  it.skipIf(process.platform === 'win32')('reports a CLI installed after a miss once invalidateEnvironment() runs', async () => {
    const codex = join(dir, 'codex-fixture');
    vi.stubEnv('VITEST', undefined);
    vi.stubEnv('CEZ_CODEX_BIN', codex);
    expect((await find('codex')).available).toBe(false);
    script(codex, 'echo "codex-cli 0.0.1-fixture"');
    expect((await find('codex')).available).toBe(false); // cached miss, within its minute
    invalidateEnvironment();
    expect(await find('codex')).toMatchObject({ available: true, version: 'codex-cli 0.0.1-fixture' });
  });

  it('reports absent agent CLIs with install and sign-in hints', async () => {
    vi.stubEnv('VITEST', undefined);
    const checks = await detectEnvironment();
    expect(checks).toEqual(expect.arrayContaining([
      { name: 'pi', available: false, hint: expect.stringContaining('pi') },
      { name: 'omp', available: false, hint: expect.stringContaining('omp') },
      { name: 'kimi', available: false, hint: expect.stringContaining('kimi login') },
      { name: 'gemini', available: false, hint: expect.stringMatching(/npm install -g @google\/gemini-cli.*API key/) },
    ]));
  });

  it.skipIf(process.platform === 'win32')('shows a gh logout within a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    script(join(dir, 'gh'), 'echo fixture-token');
    expect((await find('gh')).available).toBe(true);
    script(join(dir, 'gh'), 'exit 1');
    vi.setSystemTime(Date.now() + 30_000);
    expect((await find('gh')).available).toBe(true);
    vi.setSystemTime(Date.now() + MISSING_PROBE_TTL_MS);
    expect((await find('gh')).available).toBe(false);
  });
});
