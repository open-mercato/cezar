import { afterEach, describe, expect, it, vi } from 'vitest';
import { cachedProbe, FOUND_PROBE_TTL_MS, MISSING_PROBE_TTL_MS, sharedRound } from './backend-detect.ts';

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

  it('re-probes when PATH or a CEZ_* override changes, and after invalidate()', async () => {
    const probe = vi.fn(async () => ({ name: 'codex' as const, available: true }));
    const cached = cachedProbe(probe, () => 0);
    await cached.get();
    vi.stubEnv('CEZ_CODEX_BIN', '/fixture/bin/codex');
    await cached.get();
    expect(probe).toHaveBeenCalledTimes(2);
    cached.invalidate();
    await cached.get();
    expect(probe).toHaveBeenCalledTimes(3);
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
