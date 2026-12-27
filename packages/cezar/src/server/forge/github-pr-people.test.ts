import { beforeEach, describe, expect, it, vi } from 'vitest';
import { githubPrPeopleSchema } from '@open-mercato/cezar-contract';
import { __clearPrPeopleCacheForTests, __prPeopleCacheSizeForTests, fetchPrPeople, normalizePrPeople } from './github-pr-people.ts';

const reply = (pullRequest: unknown) => ({ data: { repository: { pullRequest } } });
const review = (login: string, state: string) => ({ author: { login, avatarUrl: `https://example.test/${login}.png` }, state });
const asked = (requestedReviewer: unknown) => ({ requestedReviewer });

describe('normalizePrPeople', () => {
  it('gives each reviewer one row: asked again wins, then a verdict, then a comment, most urgent first', () => {
    const people = normalizePrPeople(reply({
      author: { login: 'mira-dev' },
      labels: { nodes: [{ name: 'feature', color: '4f9d69' }, null] },
      latestReviews: { nodes: [review('mira-dev', 'COMMENTED'), review('ola-k', 'COMMENTED'), review('teo-lin', 'COMMENTED'), review('ada-b', 'PENDING'), review('sam-w', 'CHANGES_REQUESTED'), review('kit-m', 'APPROVED')] },
      latestOpinionatedReviews: { nodes: [review('ola-k', 'APPROVED'), review('sam-w', 'CHANGES_REQUESTED'), review('kit-m', 'APPROVED')] },
      reviewRequests: { nodes: [asked({ __typename: 'User', login: 'kit-m' }), asked({ __typename: 'Team', name: 'widget-team' })] },
    }))!;
    expect(people.reviewers.map(({ login, state, team }) => [login, state, team])).toEqual([
      ['sam-w', 'changes-requested', undefined], ['kit-m', 'waiting', undefined], ['widget-team', 'waiting', true],
      ['teo-lin', 'commented', undefined], ['ola-k', 'approved', undefined],
    ]);
    expect(people.labels).toEqual([{ name: 'feature', color: '4f9d69' }]);
    expect(githubPrPeopleSchema.parse(people)).toEqual(people);
  });

  it('counts a dismissed verdict as a comment, names a hidden team, and survives a deleted author', () => {
    expect(normalizePrPeople(reply({
      author: null,
      latestReviews: { nodes: [review('ola-k', 'DISMISSED')] },
      latestOpinionatedReviews: { nodes: [review('ola-k', 'DISMISSED')] },
      reviewRequests: { nodes: [asked(null)] },
    }))).toMatchObject({ author: { login: 'ghost' }, reviewers: [{ login: 'a team', team: true, state: 'waiting' }, { login: 'ola-k', state: 'commented' }], labels: [] });
  });

  it('counts every hidden team request', () => {
    expect(normalizePrPeople(reply({
      author: { login: 'mira-dev' },
      reviewRequests: { nodes: [asked(null), asked(null), asked({ __typename: 'Team', name: null })] },
    }))?.reviewers).toEqual(Array(3).fill({ login: 'a team', team: true, state: 'waiting' }));
  });
});

describe('fetchPrPeople', () => {
  beforeEach(__clearPrPeopleCacheForTests);
  const repo = { owner: 'acme', repo: 'widget' };

  it('answers from its cache until a refresh', async () => {
    const run = vi.fn(async () => JSON.stringify(reply({ author: { login: 'mira-dev' } })));
    await fetchPrPeople(run, repo, 7);
    expect((await fetchPrPeople(run, repo, 7))?.author.login).toBe('mira-dev');
    expect(run).toHaveBeenCalledTimes(1);
    await fetchPrPeople(run, repo, 7, true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('drops expired entries when it stores a new one', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const run = async () => JSON.stringify(reply({ author: { login: 'mira-dev' } }));
      await fetchPrPeople(run, repo, 1);
      now.mockReturnValue(1_030_000);
      await fetchPrPeople(run, repo, 2);
      expect(__prPeopleCacheSizeForTests()).toBe(2);
      now.mockReturnValue(1_060_000);
      await fetchPrPeople(run, repo, 3);
      expect(__prPeopleCacheSizeForTests()).toBe(2);
    } finally {
      now.mockRestore();
    }
  });

  it('says nothing instead of throwing when GitHub cannot be read', async () => {
    expect(await fetchPrPeople(async () => { throw new Error('offline'); }, repo, 8)).toBeUndefined();
  });
});
