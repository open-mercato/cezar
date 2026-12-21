import { describe, expect, it } from 'vitest';
import { resolveReviewCardTarget } from './review-card-target.ts';

const prUrl = 'https://github.com/acme/widget/pull/42';

describe('review card target', () => {
  it('targets the declared PR when the text also mentions another one', () => {
    expect(resolveReviewCardTarget({
      aboutPrs: [42],
      prUrls: [prUrl],
      text: 'Approve [[pr:widget/42]]? It is pinned 3 commits newer than [[pr:widget/7]].',
    })).toEqual({ number: 42, url: prUrl, projectHint: 'widget' });
  });

  it('ignores a mention of a PR in another repository', () => {
    expect(resolveReviewCardTarget({
      aboutPrs: [42],
      prUrls: [prUrl],
      text: 'Approve [[pr:widget/42]]? Note: pinned 5 commits newer than [[pr:gadget/9001]] and [[pr:gadget/42]].',
    })).toEqual({ number: 42, url: prUrl });
    expect(resolveReviewCardTarget({ aboutPrs: [], prUrls: [prUrl], text: 'See [[pr:gadget/9001]].' }))
      .toEqual({ number: 42, url: prUrl });
  });

  it('refuses when about and the review link name different PRs', () => {
    const result = resolveReviewCardTarget({ aboutPrs: [41], prUrls: [prUrl], text: 'Approve [[pr:widget/42]]?' });
    expect(result).toEqual({ error: expect.stringContaining('#41') });
    expect(result).toEqual({ error: expect.stringContaining('#42') });
    expect(resolveReviewCardTarget({ aboutPrs: [41, 42], prUrls: [], text: '' })).toHaveProperty('error');
    expect(resolveReviewCardTarget({ aboutPrs: [], prUrls: [prUrl, 'https://github.com/acme/widget/pull/43'], text: '' }))
      .toHaveProperty('error');
  });

  it('has no target when only the text names a PR', () => {
    expect(resolveReviewCardTarget({ aboutPrs: [], prUrls: [], text: 'Approve [[pr:widget/42]] or PR #43?' })).toEqual({});
  });
});
