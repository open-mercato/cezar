import { describe, expect, it, vi } from 'vitest';
import { fetchBranchPrs } from './github.ts';

describe('batched PR head lookup', () => {
  it('scopes matching to both the branch name and the head repository', async () => {
    const updatedAt = '2026-12-01T10:00:00Z';
    const headSha = '0123456789abcdef0123456789abcdef01234567';
    const node = (number: number, headRepo: string, headRefName: string) => ({
      number, url: `https://github.com/upstream/shop/pull/${number}`, title: `Outcome for ${headRepo} (${number})`, state: 'OPEN',
      isDraft: true, headRefName, headRepository: { nameWithOwner: headRepo }, updatedAt, mergedAt: null, closedAt: null,
    });
    const run = vi.fn(async () => JSON.stringify({ data: { repository: {
      open0: { nodes: [node(2610, 'someone-else/shop', 'cez/new-view'), node(2616, 'contributor/shop', 'cez/new-view')] },
      ended0: { nodes: [{ ...node(2000, 'contributor/shop', 'cez/new-view'), state: 'MERGED', mergedAt: updatedAt, headRefOid: headSha }] },
      open1: { nodes: [node(2616, 'contributor/shop', 'cez/new-view')] },
      ended1: { nodes: [] },
    } } }));
    const repo = { owner: 'upstream', name: 'shop' };
    const result = await fetchBranchPrs(run, repo, 'Contributor/Shop', ['cez/new-view', 'cez/old']);
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('headRefName: "cez/new-view"'), repo);
    expect(run).toHaveBeenCalledWith(expect.stringContaining('number url title state'), repo);
    expect(run).toHaveBeenCalledWith(expect.stringContaining('headRefName headRefOid'), repo);
    expect(result.get('cez/new-view')).toEqual([
      expect.objectContaining({ number: 2616, title: 'Outcome for contributor/shop (2616)', status: 'draft', updatedAt }),
      expect.objectContaining({ number: 2000, title: 'Outcome for contributor/shop (2000)', status: 'merged', endedAt: updatedAt, headSha }),
    ]);
    expect(result.get('cez/old')).toEqual([]);
  });

  it('distinguishes an unavailable branch lookup from an authoritative empty one', async () => {
    const run = vi.fn(async () => JSON.stringify({ data: { repository: {
      open0: { nodes: [] }, ended0: null, open1: { nodes: [] }, ended1: { nodes: [] },
    } } }));
    const result = await fetchBranchPrs(run, { owner: 'upstream', name: 'shop' }, 'contributor/shop', ['missing', 'none']);
    expect(result.has('missing')).toBe(false);
    expect(result.get('none')).toEqual([]);
  });

  it('uses the exact base ref and omits ambiguous, default-branch and cross-repository parents', async () => {
    const url = (number: number) => `https://github.com/upstream/shop/pull/${number}`;
    const parent = { number: 2318, url: url(2318) };
    const node = (number: number, name: string, totalCount: number, match = parent) => ({
      number, url: url(number), state: 'OPEN', isDraft: false, headRefName: 'cez/legacy',
      headRepository: { nameWithOwner: 'contributor/shop' }, updatedAt: '2026-12-01T10:00:00Z',
      mergedAt: null, closedAt: null,
      baseRef: { name, associatedPullRequests: { totalCount, nodes: [match] } },
    });
    const run = vi.fn(async () => JSON.stringify({ data: { repository: {
      defaultBranchRef: { name: 'main' },
      open0: { nodes: [
        node(2341, 'cez/checkout', 1),
        node(2342, 'cez/checkout', 2),
        node(2343, 'main', 1),
        node(2344, 'cez/checkout', 1, { ...parent, url: 'https://github.com/elsewhere/shop/pull/2318' }),
        node(2345, 'cez/checkout', 1, { number: 2345, url: url(2345) }),
      ] },
      ended0: { nodes: [] },
    } } }));
    const result = await fetchBranchPrs(run, { owner: 'upstream', name: 'shop' }, 'contributor/shop', ['cez/legacy']);
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.get('cez/legacy')?.map((pr) => [pr.number, pr.basePr])).toEqual([
      [2341, parent], [2342, undefined], [2343, undefined], [2344, undefined], [2345, undefined],
    ]);
  });
});
