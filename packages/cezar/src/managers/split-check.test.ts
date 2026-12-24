import { describe, expect, it } from 'vitest';
import { extractPrNumber, hasPrReference, splitCandidate, topicWords } from './split-check.ts';

const reviews = { id: 'reviews', title: 'Keep pull requests reviewed', purpose: 'Every pull request gets a review within an hour of the request.', status: 'active' };
const search = { id: 'search', title: 'Make search faster', purpose: 'Search answers in under 300 ms. The slowest searches take 640 ms today.', status: 'active' };
const checkout = { id: 'checkout', title: 'Ship the checkout redesign', purpose: 'Customers check out on one page instead of three.', status: 'active' };
const others = [reviews, search, checkout];

describe('topicWords', () => {
  it('keeps stemmed topic words and drops filler, activity words, PR numbers, and commit hashes', () => {
    expect([...topicWords('Keep pull requests reviewed')].sort()).toEqual(['pull', 'request']);
    expect([...topicWords('Speed up the search filters, also #2318')].sort()).toEqual(['filter', 'search', 'speed']);
    expect([...topicWords('Re-review PR #2463 at c07881ab8')]).toEqual([]);
    expect([...topicWords('2517: fix review findings, QA follow-up, retry rebase, post approved')]).toEqual([]);
  });

  it('extracts PR numbers from PR labels, hashes, URLs, and leading numbers', () => {
    expect(extractPrNumber('Review PR #2463 at c07881ab8')).toBe(2463);
    expect(extractPrNumber('2517: fix review findings')).toBe(2517);
    expect(extractPrNumber('https://github.com/org/repo/pull/184')).toBe(184);
    expect(extractPrNumber('Fix search filters')).toBeUndefined();
    expect(hasPrReference('PR 2491 follow-up')).toBe(true);
    expect(hasPrReference('Search filters')).toBe(false);
  });
});

describe('splitCandidate (AI-SORTING.md §3)', () => {
  it('flags a task that shares words with another goal and none with its own', () => {
    const flagged = splitCandidate(reviews, others, 'Speed up the search filters');
    expect(flagged).toMatchObject({ reason: 'other-goal', target: { id: 'search' }, shared: ['search'] });
  });

  it('leaves work that shares a word with its own goal alone', () => {
    expect(splitCandidate(reviews, others, 'Review the search pull request')).toBeUndefined();
    expect(splitCandidate(search, others, 'Measure where search time goes')).toBeUndefined();
  });

  it('never proposes splitting PR-tied tasks away from their goal', () => {
    expect(splitCandidate(reviews, others, 'Speed up the search filters', { prNumber: 2463 })).toBeUndefined();
    expect(splitCandidate(reviews, others, 'Review PR #2463 at c07881ab8')).toBeUndefined();
  });

  it('says nothing when no goal matches at all', () => {
    expect(splitCandidate(reviews, others, 'Rename the logger')).toBeUndefined();
  });

  it('flags a lead word as separate work, with a target when one fits', () => {
    expect(splitCandidate(reviews, others, 'Also rename the logger')).toEqual({ reason: 'separate', shared: [] });
    expect(splitCandidate(reviews, others, 'btw the checkout page is slow')).toMatchObject({ reason: 'other-goal', target: { id: 'checkout' } });
  });

  it('never targets its own goal or a done one', () => {
    expect(splitCandidate(search, [search], 'Speed up the search filters')).toBeUndefined();
    expect(splitCandidate(reviews, [{ ...search, status: 'done' }], 'Speed up the search filters')).toBeUndefined();
  });
});
