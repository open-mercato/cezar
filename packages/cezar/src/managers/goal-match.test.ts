import { describe, expect, it } from 'vitest';

import { clearGoal, clearGoalMatch, namesGoal } from './goal-match.ts';

describe('clearGoalMatch: when a message may land in an existing goal (item-a7bf0f)', () => {
  it('matches the title itself, whatever the case or punctuation', () => {
    expect(clearGoalMatch('make search faster!', 'Make search faster')).toBe(true);
    expect(clearGoalMatch('Search', 'Search')).toBe(true);
  });

  it('matches a text that says the whole title (the user named it)', () => {
    expect(namesGoal('Friendlier empty states for the trash view', 'Friendlier empty states')).toBe(true);
    expect(clearGoalMatch('Friendlier empty states for the trash view', 'Friendlier empty states')).toBe(true);
    // A one-word title is never "said" inside a sentence: that is one shared word.
    expect(namesGoal('Search is slow on phones', 'Search')).toBe(false);
  });

  it('matches near-exact: every topic word of the title plus at most one more', () => {
    expect(clearGoalMatch('Make the search faster on phones', 'Make search faster')).toBe(false); // one topic word: not enough
    expect(clearGoalMatch('Ship checkout redesign', 'Ship the checkout redesign')).toBe(true);
    expect(clearGoalMatch('Ship checkout redesign coupons', 'Ship the checkout redesign')).toBe(true);
    expect(clearGoalMatch('Ship checkout redesign coupons for holidays', 'Ship the checkout redesign')).toBe(false);
  });

  it('never matches on a few shared words', () => {
    expect(clearGoalMatch('Improve the dashboard for the mobile team', 'Improve the dashboard for the framework team')).toBe(false);
    expect(clearGoalMatch('The checkout redesign needs a coupon field', 'Ship checkout redesign')).toBe(false);
    expect(clearGoalMatch('The coupon field on checkout rejects lowercase codes', 'Ship the checkout redesign')).toBe(false);
  });

  it('picks the longest clearly meant title', () => {
    const goals = [{ title: 'Ship the checkout' }, { title: 'Ship the checkout v2' }];
    expect(clearGoal('Ship the checkout v2', goals)?.title).toBe('Ship the checkout v2');
    expect(clearGoal('Improve onboarding', goals)).toBeUndefined();
  });
});
