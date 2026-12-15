import { describe, expect, it } from 'vitest';
import { parseRemote } from '../git-remotes.ts';
import { prReviewHome, prReviewProject, type ProjectRemote } from './pr-review.ts';
import type { ManagerProjectSource } from './snapshot.ts';

const source = (id: string): ManagerProjectSource => ({ id, name: id, root: `/p/${id}`, available: true, runs: () => [], automationFailures: () => [] });
const remotes = (table: Record<string, string[]>) => async (root: string): Promise<ProjectRemote[]> =>
  (table[root.slice(3)] ?? []).flatMap((url) => { const parsed = parseRemote(url); return parsed ? [{ ...parsed, url }] : []; });
const task = 'review https://github.com/acme/widgets/pull/484';

describe('the project a PR review runs in (item-2d27cf)', () => {
  it('moves a review named in another project to the one whose remote holds the PR repo', async () => {
    const sources = [source('shop'), source('widgets')];
    // The real case: launched in the workspace's first project, whose remote is another repo.
    const shop = { shop: ['https://github.com/acme/shop.git'] };
    for (const url of ['git@github.com:acme/widgets.git', 'ssh://git@github.com/Acme/Widgets', 'https://GitHub.com/acme/widgets/',
      'git@github-work:acme/widgets.git']) {
      expect(await prReviewHome({ projectId: 'shop', task }, sources, remotes({ ...shop, widgets: [url] })), url).toBe('widgets');
    }
    // A review-pr task carries the bare URL.
    expect(await prReviewHome({ projectId: 'shop', task: 'https://github.com/acme/widgets/pull/484', workflow: 'review-pr' }, sources,
      remotes({ ...shop, widgets: ['https://github.com/acme/widgets.git'] }))).toBe('widgets');
  });

  it('prefers the remote that is the PR repo over a fork, and an exact host over an SSH alias', async () => {
    const sources = [source('fork'), source('alias'), source('upstream')];
    const table = {
      fork: ['git@github.com:me/widgets.git'],
      alias: ['git@github-work:acme/widgets.git'],
      upstream: ['git@github.com:me/widgets.git', 'https://github.com/acme/widgets.git'],
    };
    expect(await prReviewHome({ projectId: 'fork', task }, sources, remotes(table))).toBe('upstream');
    expect(await prReviewProject({ number: 484, repo: { host: 'github.com', owner: 'acme', repo: 'widgets' } }, sources, remotes(table)))
      .toEqual({ projectId: 'upstream' });
    expect(await prReviewHome({ projectId: 'fork', task }, sources.slice(0, 2), remotes(table))).toBe('alias');
  });

  it('keeps the named project when it holds the repo, when none does, and for other work', async () => {
    const sources = [source('a'), source('b')];
    const both = remotes({ a: ['https://github.com/acme/widgets.git'], b: ['https://github.com/acme/widgets.git'] });
    expect(await prReviewHome({ projectId: 'b', task }, sources, both)).toBe('b');
    const fork = remotes({ a: ['https://github.com/acme/shop.git'], b: ['https://github.com/me/widgets.git'] });
    expect(await prReviewHome({ projectId: 'a', task }, sources, fork)).toBe('a');
    const holder = remotes({ b: ['https://github.com/acme/widgets.git'] });
    expect(await prReviewHome({ projectId: 'a', task: 'review #484' }, sources, holder)).toBe('a');
    expect(await prReviewHome({ projectId: 'a', task: 'fix https://github.com/acme/widgets/pull/484' }, sources, holder)).toBe('a');
  });
});
