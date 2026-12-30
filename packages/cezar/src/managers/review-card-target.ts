import { githubReviewPrRef } from '@open-mercato/cezar-contract';

export type ReviewCardTarget = {
  /** The PR the card is about: `about`'s `{pr}`, else the saved draft's `prUrl`. */
  number?: number;
  /** The parsed saved `prUrl`; its repository, not any text chip, decides the project. */
  pr?: NonNullable<ReturnType<typeof githubReviewPrRef>>;
};

/**
 * A review card's target PR, from its structured data only: `about` first, then the
 * saved `prUrl`. `[[pr:…]]` chips in the question text are references, never targets.
 */
export function resolveReviewCardTarget(input: {
  aboutPrs: readonly number[];
  prUrls: readonly string[];
}): ReviewCardTarget | { error: string } {
  const about = [...new Set(input.aboutPrs)];
  if (about.length > 1) return { error: 'This card names more than one pull request in "about". Open the latest card.' };
  const refs = input.prUrls.map(githubReviewPrRef);
  const pr = refs[0];
  if (refs.some((ref) => !ref || ref.url.toLowerCase() !== pr?.url.toLowerCase())) {
    return { error: 'This review card names conflicting or invalid GitHub pull request links.' };
  }
  if (about[0] !== undefined && pr && pr.number !== about[0]) {
    return { error: `This card is about pull request #${about[0]} but its review link points to #${pr.number}. Open the latest card.` };
  }
  const number = about[0] ?? pr?.number;
  return { ...(number !== undefined ? { number } : {}), ...(pr ? { pr } : {}) };
}
