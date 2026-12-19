import { afterEach, describe, expect, it, vi } from 'vitest';
import { newlyHeld, PR_WATCH_MAX_MS, PrWatchHub, prWatchViewOf, type PrWatchView } from './pr-watch.ts';
import { listenPrEvents, prEventsEnabled } from './pr-watch-events.ts';

const view = (patch: Partial<PrWatchView> = {}): PrWatchView => ({ state: 'open', head: 'aaaa1111', checks: 'pending', mergeable: 'unknown', review: 'review-required', ...patch });

describe('PrWatchHub', () => {
  afterEach(() => vi.useRealTimers());

  it('reads one PR once for every subscriber and backs off while it stays the same', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hub = new PrWatchHub();
    let reads = 0;
    const read = async () => { reads += 1; return view(); };
    const heard: boolean[] = [];
    hub.subscribe('r#1', read, (_view, changed) => heard.push(changed));
    hub.subscribe('r#1', read, () => undefined);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // Never slower than the cap: 10 minutes of a quiet PR is at least 20 reads, one per PR.
    expect(reads).toBeGreaterThanOrEqual(Math.floor((10 * 60_000) / PR_WATCH_MAX_MS));
    expect(reads).toBeLessThan(40);
    expect(heard[0]).toBe(true);
    expect(heard.slice(1).every((changed) => !changed)).toBe(true);
    hub.dispose();
  });

  it('an event pokes a read within seconds instead of waiting out the backoff, and stops with the last subscriber', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hub = new PrWatchHub();
    let current = view();
    let fire: (() => void) | undefined;
    const stop = vi.fn();
    const seen: PrWatchView[] = [];
    const off = hub.subscribe('r#2', async () => current, (next, changed) => { if (changed) seen.push(next); }, (onEvent) => { fire = onEvent; return stop; });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(fire).toBeDefined();
    current = view({ checks: 'passed' });
    fire!();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(seen.at(-1)?.checks).toBe('passed');
    off();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('keys a condition by head, so the same head fires once', () => {
    const green = view({ checks: 'passed' });
    const fired = new Set(newlyHeld(green, ['ci-green'], new Set()).map((item) => item.key));
    expect(newlyHeld(green, ['ci-green'], fired)).toEqual([]);
    expect(newlyHeld({ ...green, head: 'bbbb2222' }, ['ci-green'], fired)).toEqual([{ condition: 'ci-green', key: 'bbbb2222:ci-green' }]);
  });

  it('gates on required checks only, as the merge box does', () => {
    expect(prWatchViewOf({ state: 'open', headSha: 'ABCD', mergeable: 'mergeable', reviewDecision: 'approved', checksTier: 'detailed',
      checks: [{ name: 'unit', state: 'passing', required: true }, { name: 'lint', state: 'failing', required: false }] }))
      .toEqual({ state: 'open', head: 'abcd', checks: 'passed', mergeable: 'mergeable', review: 'approved' });
  });
});

describe('GitHub PR events', () => {
  it('are opt-in and never run in dry-run', () => {
    expect(prEventsEnabled({})).toBe(false);
    expect(prEventsEnabled({ CEZ_PR_EVENTS: '1', CEZ_DRY_RUN: '1' })).toBe(false);
    expect(prEventsEnabled({ CEZ_PR_EVENTS: '1' })).toBe(true);
    // Off by default: no process, a no-op stop.
    expect(listenPrEvents('https://github.com/example/widgets/pull/1', () => undefined)()).toBeUndefined();
  });
});
