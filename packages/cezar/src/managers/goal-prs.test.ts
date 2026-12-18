import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '../runs/store.ts';

const mocks = vi.hoisted(() => ({
  checkedOutWorktreeBranches: vi.fn(),
  fetchGithubBranchPrs: vi.fn(),
}));

vi.mock('../git-worktree.ts', () => ({
  checkedOutWorktreeBranches: mocks.checkedOutWorktreeBranches,
}));
vi.mock('../server/forge/github.ts', () => ({
  fetchGithubBranchPrs: mocks.fetchGithubBranchPrs,
  readCachedGithubBranchPrs: () => undefined,
  readCachedPrStatus: () => undefined,
}));

import { cachedGoalPrContext, loadGoalPrContext } from './goal-prs.ts';

const run = (id: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  id,
  title: `Task ${id}`,
  workflow: 'quick-task',
  status: 'done',
  archived: false,
  steps: [],
  createdAt: '2026-12-01T09:00:00.000Z',
  finishedAt: '2026-12-01T09:10:00.000Z',
  ...extra,
} as RunRecord);

describe('loadGoalPrContext & cachedGoalPrContext checkedWorktrees', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'));
    mocks.checkedOutWorktreeBranches.mockReset();
    mocks.fetchGithubBranchPrs.mockReset().mockResolvedValue(new Map());
  });
  afterEach(() => vi.useRealTimers());

  it('populates checkedWorktrees and branches, caches them for cachedGoalPrContext, and drops reclaimed worktrees on refresh', async () => {
    const root = '/repo/cache-test-1';
    const roots = new Map([['p1', root]]);
    const rLive = run('r-live', { branch: 'sandbox/main', worktreePath: '/wt/live' });
    const rGone = run('r-gone', { branch: 'cez/gone', worktreePath: '/wt/gone' });
    const rOther = run('r-other', { branch: 'cez/other', worktreePath: '/wt/other' });
    const runs = new Map([['p1', new Map([['r-live', rLive], ['r-gone', rGone], ['r-other', rOther]])]]);

    mocks.checkedOutWorktreeBranches.mockResolvedValueOnce(new Map([['/wt/live', 'sandbox/main']]));
    const loaded = await loadGoalPrContext(roots, runs, [
      { projectId: 'p1', runId: 'r-live' },
      { projectId: 'p1', runId: 'r-gone' },
    ]);
    const p1 = loaded.get('p1')!;
    expect([...(p1.checkedWorktrees ?? [])].sort()).toEqual(['/wt/gone', '/wt/live']);
    expect(p1.branches?.get('/wt/live')).toBe('sandbox/main');
    expect(p1.branches?.has('/wt/gone')).toBe(false);

    // cachedGoalPrContext reuses both branches and checkedWorktrees within the 60s window.
    const cached = cachedGoalPrContext(roots).get('p1')!;
    expect([...(cached.checkedWorktrees ?? [])].sort()).toEqual(['/wt/gone', '/wt/live']);
    expect(cached.branches?.get('/wt/live')).toBe('sandbox/main');
    expect(cached.checkedWorktrees?.has('/wt/other')).toBe(false);

    // Refreshing another goal merges its checked path without losing prior live entries;
    // re-checking a now-reclaimed worktree drops it from branches while keeping it in checkedWorktrees.
    mocks.checkedOutWorktreeBranches.mockResolvedValueOnce(new Map([['/wt/other', 'cez/other']]));
    await loadGoalPrContext(roots, runs, [
      { projectId: 'p1', runId: 'r-live' },
      { projectId: 'p1', runId: 'r-other' },
    ]);
    const refreshed = cachedGoalPrContext(roots).get('p1')!;
    expect([...(refreshed.checkedWorktrees ?? [])].sort()).toEqual(['/wt/gone', '/wt/live', '/wt/other']);
    expect(refreshed.branches?.has('/wt/live')).toBe(false);
    expect(refreshed.branches?.get('/wt/other')).toBe('cez/other');

    // After the 60s TTL expires, cachedGoalPrContext returns neither branches nor checkedWorktrees.
    vi.advanceTimersByTime(61_000);
    const expired = cachedGoalPrContext(roots).get('p1')!;
    expect(expired.branches).toBeUndefined();
    expect(expired.checkedWorktrees).toBeUndefined();
  });
});
