import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { foldDevelopmentCheckouts, taskHasBranchChanges, taskPrOf, type CezarCheckout } from './checkouts.ts';
import { fetchOpenPulls, OpenPullsCache, type OpenPull, type OpenPulls } from './pulls.ts';
import { RegistryCache } from './registry.ts';
import { SelfUpdateService } from './service.ts';

const pull = (number: number, updatedAt: string, branch = `feat/${number}`): OpenPull => ({
  number,
  title: `PR ${number}`,
  author: 'someone',
  branch,
  draft: false,
  updatedAt,
  url: `https://github.com/open-mercato/cezar/pull/${number}`,
});

describe('open pull requests', () => {
  it('asks gh first, newest update first', async () => {
    const result = await fetchOpenPulls('o/r', { env: {}, gh: async () => [pull(1, '2026-09-01T00:00:00Z'), pull(2, '2026-09-02T00:00:00Z')] });
    expect(result).toEqual({ available: true, items: [pull(2, '2026-09-02T00:00:00Z'), pull(1, '2026-09-01T00:00:00Z')] });
  });

  it('falls back to the GitHub REST API when gh cannot answer, with GITHUB_TOKEN when set', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json([
        { number: 7, title: 'Seven', user: { login: 'a' }, head: { ref: 'feat/7' }, draft: true, updated_at: '2026-09-03T00:00:00Z', html_url: 'u7' },
      ]),
    );
    const result = await fetchOpenPulls('o/r', {
      env: { GITHUB_TOKEN: 'tok' },
      gh: async () => {
        throw new Error('spawn gh ENOENT');
      },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.items).toEqual([{ number: 7, title: 'Seven', author: 'a', branch: 'feat/7', draft: true, updatedAt: '2026-09-03T00:00:00Z', url: 'u7' }]);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/repos/o/r/pulls?state=open');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });

  it('degrades to an empty list with a reason, never an error', async () => {
    const result = await fetchOpenPulls('o/r', {
      env: {},
      gh: async () => {
        throw new Error('gh: not logged in');
      },
      fetchImpl: (async () => new Response('', { status: 403 })) as typeof fetch,
    });
    expect(result.available).toBe(false);
    expect(result.items).toEqual([]);
    expect(result.reason).toContain('gh: not logged in');
    expect(result.reason).toContain('403');
    expect((await fetchOpenPulls('o/r', { env: { CEZ_DRY_RUN: '1' } })).available).toBe(false);
  });

  it('keeps the last good list over a failed refresh', async () => {
    const answers: OpenPulls[] = [
      { available: true, items: [pull(1, '2026-09-01T00:00:00Z')] },
      { available: false, reason: 'offline', items: [] },
    ];
    const cache = new OpenPullsCache(async () => answers.shift()!);
    expect((await cache.get()).items).toHaveLength(1);
    expect((await cache.get(true)).items).toHaveLength(1);
  });
});

describe('development channel', () => {
  let home: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cez-dev-channel-'));
    env = { ...process.env, CEZ_HOME: home, CEZ_UPDATE_CHANNEL: 'development' };
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const registry = () =>
    new RegistryCache('@open-mercato/cezar', (async () =>
      Response.json({
        'dist-tags': { latest: '0.14.0', nightly: '0.14.1-nightly.20260929.1', 'pr-11': '0.13.0-pr11.500', 'pr-3': '0.9.0-pr3.10' },
        versions: { '0.14.0': {}, '0.13.0': {}, '0.13.0-pr11.500': {}, '0.9.0-pr3.10': {} },
        time: { '0.13.0-pr11.500': '2026-09-29T12:00:00.000Z' },
      })) as typeof fetch);

  const service = () =>
    new SelfUpdateService({
      pkgName: '@open-mercato/cezar',
      version: '0.13.0',
      entry: join(home, 'versions', 'current', 'node_modules', '@open-mercato', 'cezar', 'dist', 'index.js'),
      restart: () => {},
      env,
      registry: registry(),
      pulls: async () => ({ available: true, items: [pull(12, '2026-09-29T13:00:00Z'), pull(11, '2026-09-29T11:00:00Z')] }),
    });

  it('never offers an update, however new the releases are', async () => {
    const svc = service();
    expect(await svc.channel()).toBe('development');
    expect(await svc.updateAvailable(true)).toBeNull();
    expect((await svc.status({ refresh: true })).updateAvailable).toBeNull();
  });

  // Only OPEN PRs are listed: `pr-3`'s tag outlived its PR (it predates the cleanup job).
  it('joins open PRs with their preview builds', async () => {
    const dev = await service().development({ refresh: true });
    expect(dev.pulls.available).toBe(true);
    expect(dev.pulls.items.map((item) => [item.number, item.version, item.publishedAt, item.installed])).toEqual([
      [12, null, null, false],
      [11, '0.13.0-pr11.500', '2026-09-29T12:00:00.000Z', false],
    ]);
  });

  it('lists no worktrees in hosted mode', async () => {
    const svc = new SelfUpdateService({
      pkgName: '@open-mercato/cezar',
      version: '0.13.0',
      entry: '/x/dist/index.js',
      restart: () => {},
      env,
      registry: registry(),
      trimPaths: () => true,
      pulls: async () => ({ available: true, items: [] }),
    });
    expect((await svc.development()).checkouts).toEqual([]);
  });

  it('folds review worktrees into their PR checkout and hides empty or orphan review worktrees', () => {
    const mk = (over: Partial<CezarCheckout> & { id: string; branch: string; worktree: string }): CezarCheckout => ({
      packageRoot: `${over.worktree}/packages/cezar`,
      version: '0.14.0',
      built: true,
      linked: false,
      commit: { sha: 'abc1234', subject: 'feat: widget cache', at: '2026-10-01T10:00:00Z' },
      builtAt: '2026-10-01T10:05:00Z',
      stale: false,
      outdated: false,
      task: null,
      ...over,
    });
    const folded = foldDevelopmentCheckouts(
      [
        mk({
          id: '0.14.0+cez-rev2',
          branch: 'cez/rev2',
          worktree: '/wt/rev2',
          task: { id: 'rev2', title: '77: re-reviewing widget cache', status: 'done' },
          taskWorkflow: 'review-pr',
          hasBranchChanges: false,
          taskPr: 77,
        }),
        mk({
          id: '0.14.0+cez-impl',
          branch: 'cez/impl',
          worktree: '/wt/impl',
          task: { id: 'impl', title: 'Add widget cache', status: 'review' },
          taskWorkflow: 'quick-task',
          hasBranchChanges: true,
          taskPr: 77,
        }),
        mk({
          id: '0.14.0+cez-rev1',
          branch: 'cez/rev1',
          worktree: '/wt/rev1',
          task: { id: 'rev1', title: 'Review PR 77 widget cache', status: 'done' },
          taskWorkflow: 'review-pr',
          hasBranchChanges: false,
          taskPr: null,
        }),
        mk({
          id: '0.14.0+cez-orphan',
          branch: 'cez/orphan',
          worktree: '/wt/orphan',
          commit: { sha: 'fff9999', subject: 'chore: other', at: '2026-10-01T09:00:00Z' },
          task: { id: 'orphan', title: 'Review PR 88 external', status: 'done' },
          taskWorkflow: 'review-pr',
          hasBranchChanges: false,
          taskPr: 88,
        }),
        mk({
          id: '0.14.0+cez-empty',
          branch: 'cez/empty',
          worktree: '/wt/empty',
          commit: { sha: 'eee8888', subject: 'chore: base', at: '2026-10-01T08:00:00Z' },
          built: false,
          task: { id: 'empty', title: 'Inspect local defaults', status: 'done' },
          taskWorkflow: 'quick-task',
          hasBranchChanges: false,
        }),
        // No changes of its own, but built: still a checkout the user can switch to.
        mk({
          id: '0.14.0+cez-empty-built',
          branch: 'cez/empty-built',
          worktree: '/wt/empty-built',
          commit: { sha: 'ddd7777', subject: 'chore: base', at: '2026-10-01T07:30:00Z' },
          task: { id: 'empty-built', title: 'Try the base build', status: 'done' },
          taskWorkflow: 'quick-task',
          hasBranchChanges: false,
        }),
        mk({
          id: '0.14.0+main',
          branch: 'main',
          worktree: '/wt/main',
          commit: { sha: '0001111', subject: 'chore: main', at: '2026-10-01T07:00:00Z' },
          task: null,
        }),
      ],
      new Map([['cez/impl', 77]]),
    );

    expect(folded.map((entry) => entry.branch)).toEqual(['cez/impl', 'cez/empty-built', 'main']);
    expect(folded[0]).toMatchObject({
      pr: 77,
      reviews: [
        { id: 'rev2', title: '77: re-reviewing widget cache', status: 'done', branch: 'cez/rev2' },
        { id: 'rev1', title: 'Review PR 77 widget cache', status: 'done', branch: 'cez/rev1' },
      ],
    });
    expect('reviews' in folded[2]!).toBe(false);
  });

  it('reads a task row\'s PR from its fields in order, then its review title', () => {
    expect(taskPrOf({ prNumber: 5, markerRefs: { pr: 6 } }, 'Review PR 7')).toBe(5);
    expect(taskPrOf({ markerRefs: { pr: 6 }, prHead: { number: 8 } }, 'x')).toBe(6);
    expect(taskPrOf({ prHead: { number: 8 } }, 'x')).toBe(8);
    expect(taskPrOf({ pullRequestUrl: 'https://github.com/o/r/pull/9?x=1' }, 'x')).toBe(9);
    expect(taskPrOf({ referencedPullRequestUrl: 'https://gitlab.example/o/r/-/merge_requests/10' }, 'x')).toBe(10);
    expect(taskPrOf({ prRefs: [{ number: 11 }] }, 'x')).toBe(11);
    expect(taskPrOf({}, 'Re-review PR #12 cache')).toBe(12);
    expect(taskPrOf({}, '13: reviewing cache')).toBe(13);
    // Never a bad value or an unrelated title.
    expect(taskPrOf({ prNumber: -1, prHead: { number: 1.5 }, pullRequestUrl: 'https://github.com/o/r/pulls' }, 'Reviewer avatars')).toBeNull();
  });

  it('reads a task row\'s branch changes: read-only never, a diffStat says, else unknown', () => {
    expect(taskHasBranchChanges({ readOnly: true, diffStat: { files: 3 } })).toBe(false);
    expect(taskHasBranchChanges({ enforceReadOnly: true })).toBe(false);
    expect(taskHasBranchChanges({ diffStat: { files: 0, adds: 0, dels: 0 } })).toBe(false);
    expect(taskHasBranchChanges({ diffStat: { adds: 2 } })).toBe(true);
    expect(taskHasBranchChanges({})).toBeUndefined();
  });

  it('keeps implementing checkouts whose workflow or title only contains "review" (#2924 review)', () => {
    const mk = (id: string, title: string, workflow: string, hasBranchChanges?: boolean): CezarCheckout => ({
      id: `0.14.0+cez-${id}`, branch: `cez/${id}`, worktree: `/wt/${id}`, packageRoot: `/wt/${id}/packages/cezar`, version: '0.14.0', built: true, linked: false,
      commit: { sha: 'abc1234', subject: 'feat: x', at: '2026-10-01T10:00:00Z' }, builtAt: null, stale: false, outdated: false,
      task: { id, title, status: 'running' }, taskWorkflow: workflow, ...(hasBranchChanges === undefined ? {} : { hasBranchChanges }),
    });
    const folded = foldDevelopmentCheckouts([
      // No diffStat yet: an implementing workflow is never folded on its name.
      mk('impl', 'Add widget cache', 'implement-review-pr'),
      mk('avatars', 'Reviewer avatars on the list', 'quick-task'),
      // A review-titled quick task waits for its diff to say it wrote nothing.
      mk('titled', 'Review the widget cache', 'quick-task'),
      // The read-only review workflow folds (here: hidden, no PR to join) at once.
      mk('readonly', 'Check widget cache', 'review-pr'),
    ], new Map());
    expect(folded.map((entry) => entry.branch)).toEqual(['cez/impl', 'cez/avatars', 'cez/titled']);
  });
});
