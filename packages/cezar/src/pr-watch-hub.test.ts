import { afterEach, describe, expect, it, vi } from 'vitest';
import { newlyHeld, PR_WATCH_MAX_MS, PrWatchHub, prWatchViewOf, type PrWatchView } from './pr-watch.ts';
import { listenPrEvents, prEventsEnabled } from './pr-watch-events.ts';
import { prWatchViewOfGh } from './server/forge/github.ts';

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

  it('stretches the quiet interval with the number of PRs, so a large watch set stays under ~30 reads a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const hub = new PrWatchHub();
    let reads = 0;
    const read = async () => { reads += 1; return view(); };
    for (let pr = 1; pr <= 60; pr += 1) hub.subscribe(`r#${pr}`, read, () => undefined);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    reads = 0;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // 60 PRs at a flat 30 s would be 1200 reads; stretched to 120 s it is 300.
    expect(reads).toBeLessThanOrEqual(10 * 30 + 60);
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

describe('PR watch views', () => {
  const base = { state: 'open' as const, headSha: 'abcd', mergeable: 'mergeable' as const, reviewDecision: 'not-required' as const, checksTier: 'detailed' as const };

  it('treats every check as gating when protection is readable but requires none', () => {
    const optional = (state: 'passing' | 'failing' | 'pending') => ({ ...base, checks: [{ name: 'unit', state, required: false }] });
    expect(prWatchViewOf(optional('passing')).checks).toBe('passed');
    expect(prWatchViewOf(optional('failing')).checks).toBe('failed');
    expect(prWatchViewOf(optional('pending')).checks).toBe('pending');
    expect(newlyHeld(prWatchViewOf(optional('passing')), ['ci-green'], new Set())).toHaveLength(1);
    expect(prWatchViewOf({ ...base, checks: [] }).checks).toBe('none');
    expect(prWatchViewOf({ ...base, checksTier: 'none', checks: [] }).checks).toBe('unknown');
  });

  it.each([
    ['no checks', [], 'none'],
    ['an empty status', [{ status: '' }], 'pending'],
    ['EXPECTED', [{ state: 'EXPECTED' }], 'pending'],
    ['WAITING', [{ status: 'WAITING' }], 'pending'],
    ['SKIPPED', [{ conclusion: 'SKIPPED' }], 'passed'],
    ['NEUTRAL beside SUCCESS', [{ conclusion: 'NEUTRAL' }, { conclusion: 'SUCCESS' }], 'passed'],
    ['any failure, required or not', [{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }], 'failed'],
    ['a failure beats a pending one', [{ status: 'IN_PROGRESS' }, { conclusion: 'TIMED_OUT' }], 'failed'],
  ] as const)('prWatchViewOfGh: %s', (_name, rollup, checks) => {
    expect(prWatchViewOfGh({ state: 'OPEN', headRefOid: 'ABCD', mergeable: 'MERGEABLE', reviewDecision: 'APPROVED', statusCheckRollup: [...rollup] }))
      .toEqual({ state: 'open', head: 'abcd', checks, mergeable: 'mergeable', review: 'approved' });
  });

  it('prWatchViewOfGh maps merged, closed, conflicts and changes requested', () => {
    expect(prWatchViewOfGh({ state: 'MERGED', headRefOid: 'a', mergeable: 'UNKNOWN', reviewDecision: 'CHANGES_REQUESTED' }))
      .toMatchObject({ state: 'merged', mergeable: 'unknown', review: 'changes-requested' });
    expect(prWatchViewOfGh({ state: 'CLOSED', headRefOid: 'a', mergeable: 'CONFLICTING' })).toMatchObject({ state: 'closed', mergeable: 'conflicting', review: 'unknown' });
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
