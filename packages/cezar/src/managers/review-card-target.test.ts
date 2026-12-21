import { describe, expect, it } from 'vitest';
import { resolveReviewCardTarget } from './review-card-target.ts';

const prUrl = 'https://github.com/acme/widget/pull/42';
const pr = { host: 'github.com', owner: 'acme', repo: 'widget', number: 42, url: prUrl };

describe('review card target', () => {
  it('targets the declared PR when the text also mentions another one', () => {
    expect(resolveReviewCardTarget({ aboutPrs: [42], prUrls: [prUrl] })).toEqual({ number: 42, pr });
  });

  it('ignores a mention of a PR in another repository', () => {
    // The question text is not an input: a chip like [[pr:gadget/42]] can neither pick nor block the target.
    expect(resolveReviewCardTarget({ aboutPrs: [], prUrls: [prUrl] })).toEqual({ number: 42, pr });
  });

  it('refuses when about and the review link name different PRs', () => {
    const result = resolveReviewCardTarget({ aboutPrs: [41], prUrls: [prUrl] });
    expect(result).toEqual({ error: expect.stringContaining('#41') });
    expect(result).toEqual({ error: expect.stringContaining('#42') });
    expect(resolveReviewCardTarget({ aboutPrs: [41, 42], prUrls: [] })).toHaveProperty('error');
    expect(resolveReviewCardTarget({ aboutPrs: [], prUrls: [prUrl, 'https://github.com/acme/widget/pull/43'] }))
      .toHaveProperty('error');
  });

  it('has no target when no structured source names a PR', () => {
    expect(resolveReviewCardTarget({ aboutPrs: [], prUrls: [] })).toEqual({});
  });
});
