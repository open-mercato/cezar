import { describe, expect, it } from 'vitest';
import type { RunIndexEntry } from '@open-mercato/cezar-contract';
import { buildTaskPlaceLookup, isPagedRunsIndexQuery, primaryPr, queryRunsIndex, runsIndexCountsShare, sumRunsIndexCounts } from './runs-index-query.ts';

const row = (over: Partial<RunIndexEntry> & { id: string; lastActivityAt: string }): RunIndexEntry => ({
  projectId: 'shop',
  title: `Task ${over.id}`,
  status: 'done',
  taskState: 'done',
  createdAt: over.lastActivityAt,
  archived: false,
  workflow: 'quick-task',
  ...over,
});

const names = new Map([['shop', 'Storefront'], ['api', 'Billing API']]);

describe('buildTaskPlaceLookup', () => {
  const managers = [
    { id: 'w1', name: 'Acme product', projects: ['shop', 'api'] as const, followedTasks: ['api/followed'] },
    { id: 'w2', name: 'Everything', projects: 'all' as const },
  ];
  const goals = new Map([['w1', [{ id: 'g1', title: 'Faster checkout', color: '#6aa2ff', taskRefs: [{ projectId: 'shop', runId: 'lead' }] }]]]);
  const lookup = buildTaskPlaceLookup(managers, goals);

  it('labels a goal-linked run and its dispatched children with the goal and workspace', () => {
    expect(lookup.resolve('shop', 'lead')).toEqual({ goal: { id: 'g1', title: 'Faster checkout', color: '#6aa2ff' }, workspace: { id: 'w1', name: 'Acme product' } });
    expect(lookup.resolve('shop', 'child', 'lead').goal?.id).toBe('g1');
  });

  it('falls back to a followed task, then the smallest workspace covering the project', () => {
    expect(lookup.resolve('api', 'followed')).toEqual({ workspace: { id: 'w1', name: 'Acme product' } });
    expect(lookup.resolve('api', 'loose')).toEqual({ workspace: { id: 'w1', name: 'Acme product' } });
    expect(lookup.resolve('docs', 'loose')).toEqual({ workspace: { id: 'w2', name: 'Everything' } });
  });
});

describe('queryRunsIndex', () => {
  const runs = [
    row({ id: 'run', status: 'running', taskState: 'in_progress', lastActivityAt: '2026-12-11T14:00:00Z', goal: { id: 'g1', title: 'Faster checkout' }, workspace: { id: 'w1', name: 'Acme' } }),
    row({ id: 'ask', status: 'waiting', taskState: 'waiting_on_you', lastActivityAt: '2026-12-11T13:00:00Z', workspace: { id: 'w1', name: 'Acme' } }),
    row({ id: 'lead', lastActivityAt: '2026-12-10T09:00:00Z', branch: 'cez/aaaa1111', workspace: { id: 'w2', name: 'Side' } }),
    row({ id: 'kid', status: 'failed', taskState: 'failed', lastActivityAt: '2026-12-10T10:00:00Z', dispatch: { rootRunId: 'lead', parentRunId: 'lead' }, workspace: { id: 'w2', name: 'Side' } }),
    row({ id: 'pr-a', projectId: 'api', lastActivityAt: '2026-12-09T09:00:00Z', prNumber: 2401 }),
    row({ id: 'pr-b', projectId: 'api', lastActivityAt: '2026-12-08T09:00:00Z', prNumber: 2401 }),
    row({ id: 'old', lastActivityAt: '2026-12-01T09:00:00Z', archived: true }),
  ];

  it('counts every tab across the whole matching set, a matching child lifting its parent', () => {
    const page = queryRunsIndex(runs, { paged: '1' }, names);
    expect(page.counts).toEqual({ all: 5, needs: 2, running: 1, queued: 0, failed: 1, code: 1 });
    // Children ride right after their parent, and archived runs stay out.
    expect(page.runs.map((run) => run.id)).toEqual(['run', 'ask', 'lead', 'kid', 'pr-a', 'pr-b']);
    // The parent sorts by its newest child's activity.
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it('pages by last activity with a cursor', () => {
    const first = queryRunsIndex(runs, { limit: '2' }, names);
    expect(first.runs.map((run) => run.id)).toEqual(['run', 'ask']);
    expect(first.hasMore).toBe(true);
    const second = queryRunsIndex(runs, { limit: '2', before: first.nextCursor! }, names);
    expect(second.runs.map((run) => run.id)).toEqual(['lead', 'kid', 'pr-a']);
  });

  it('filters by state, workspace, project, goal and search', () => {
    expect(queryRunsIndex(runs, { state: 'failed' }, names).runs.map((run) => run.id)).toEqual(['lead', 'kid']);
    expect(queryRunsIndex(runs, { workspace: 'w1' }, names).counts.all).toBe(2);
    expect(queryRunsIndex(runs, { project: 'api' }, names).counts.all).toBe(2);
    expect(queryRunsIndex(runs, { goal: 'g1' }, names).runs.map((run) => run.id)).toEqual(['run']);
    expect(queryRunsIndex(runs, { q: 'faster' }, names).runs.map((run) => run.id)).toEqual(['run']);
    expect(queryRunsIndex(runs, { q: 'billing' }, names).counts.all).toBe(2);
    expect(queryRunsIndex(runs, { q: 'aaaa1111' }, names).runs.map((run) => run.id)).toEqual(['lead', 'kid']);
    expect(queryRunsIndex(runs, { q: '#2401' }, names).counts.code).toBe(1);
  });

  it('keeps a grandchild with its top-level ancestor', () => {
    const tree = [
      row({ id: 'root', lastActivityAt: '2026-12-11T09:00:00Z' }),
      row({ id: 'mid', lastActivityAt: '2026-12-11T09:05:00Z', dispatch: { rootRunId: 'root', parentRunId: 'root' } }),
      row({ id: 'leaf', status: 'failed', taskState: 'failed', lastActivityAt: '2026-12-11T09:10:00Z', dispatch: { rootRunId: 'root', parentRunId: 'mid' } }),
    ];
    const page = queryRunsIndex(tree, { state: 'failed' }, names);
    expect(page.runs.map((run) => run.id)).toEqual(['root', 'mid', 'leaf']);
    expect(page.counts.all).toBe(1);
  });

  it('lists one Code changes row per pull request, newest task first', () => {
    const page = queryRunsIndex(runs, { state: 'code' }, names);
    expect(page.runs.map((run) => run.id)).toEqual(['pr-a']);
  });

  it('treats any query param as paged mode', () => {
    expect(isPagedRunsIndexQuery({})).toBe(false);
    expect(isPagedRunsIndexQuery({ q: 'x' })).toBe(true);
  });
});

describe('primaryPr follows the cockpit\'s taskReference rule', () => {
  const at = '2026-12-11T09:00:00Z';
  const base = 'https://github.com/Acme/Shop';

  it('puts an uncorroborated CEZ:PR declaration first', () => {
    const run = row({ id: 'r', lastActivityAt: at, markerRefs: { pr: 12 }, prRefs: [{ number: 30, url: `${base}/pull/30`, origin: 'created', at }] });
    expect(primaryPr(run, base)).toEqual({ number: 12, repo: base.toLowerCase() });
  });

  it('ranks prRefs by origin, not by position', () => {
    const run = row({ id: 'r', lastActivityAt: at, prRefs: [
      { number: 5, url: 'https://github.com/other/lib/pull/5', origin: 'derived', at },
      { number: 30, url: `${base}/pull/30`, origin: 'created', at },
    ] });
    expect(primaryPr(run, base)).toEqual({ number: 30, repo: base.toLowerCase() });
  });

  it('reads the referenced PR URL when no PR was created, unless the subject is an issue', () => {
    const about = row({ id: 'r', lastActivityAt: at, referencedPullRequestUrl: `${base}/pull/8` });
    expect(primaryPr(about, base)?.number).toBe(8);
    expect(primaryPr({ ...about, markerRefs: { issue: 3 } }, base)).toBeUndefined();
  });
});

describe('cached counts shares', () => {
  it('sum per project and count a PR two projects share once', () => {
    const at = '2026-12-11T09:00:00Z';
    const repo = 'https://github.com/acme/shop';
    const shop = runsIndexCountsShare([row({ id: 'a', lastActivityAt: at, status: 'failed', taskState: 'failed', prNumber: 4 })], new Map([['shop', repo]]));
    const api = runsIndexCountsShare([row({ id: 'b', projectId: 'api', lastActivityAt: at, prNumber: 4 })], new Map([['api', repo]]));
    expect(sumRunsIndexCounts([shop, api])).toEqual({ all: 2, needs: 1, running: 0, queued: 0, failed: 1, code: 1 });
  });
});

