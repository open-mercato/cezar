import { describe, expect, it, vi } from 'vitest';
import { fetchBranchPrs } from './github.ts';

describe('batched PR head lookup', () => {
  it('scopes matching to both the branch name and the head repository', async () => {
    const updatedAt = '2026-12-01T10:00:00Z';
    const node = (number: number, headRepo: string, headRefName: string) => ({
      number, url: `https://github.com/upstream/shop/pull/${number}`, title: `Outcome for ${headRepo} (${number})`, state: 'OPEN',
      isDraft: true, headRefName, headRepository: { nameWithOwner: headRepo }, updatedAt, mergedAt: null, closedAt: null,
    });
    const run = vi.fn(async () => JSON.stringify({ data: { repository: {
      open0: { nodes: [node(2610, 'someone-else/shop', 'cez/new-view'), node(2616, 'contributor/shop', 'cez/new-view')] },
      ended0: { nodes: [{ ...node(2000, 'contributor/shop', 'cez/new-view'), state: 'MERGED', mergedAt: updatedAt }] },
      open1: { nodes: [node(2616, 'contributor/shop', 'cez/new-view')] },
      ended1: { nodes: [] },
    } } }));
    const repo = { owner: 'upstream', name: 'shop' };
    const result = await fetchBranchPrs(run, repo, 'Contributor/Shop', ['cez/new-view', 'cez/old']);
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('headRefName: "cez/new-view"'), repo);
    expect(run).toHaveBeenCalledWith(expect.stringContaining('number url title state'), repo);
    expect(result.get('cez/new-view')).toEqual([
      expect.objectContaining({ number: 2616, title: 'Outcome for contributor/shop (2616)', status: 'draft', updatedAt }),
      expect.objectContaining({ number: 2000, title: 'Outcome for contributor/shop (2000)', status: 'merged', endedAt: updatedAt }),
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
});
