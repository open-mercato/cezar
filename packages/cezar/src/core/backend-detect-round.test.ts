import { describe, expect, it } from 'vitest';
import { sharedRound } from './backend-detect.ts';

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
