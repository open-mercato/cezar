import { githubReviewPrRef } from '@open-mercato/cezar-contract';

export type ReviewCardTarget = {
  /** The PR the card is about: `about`'s `{pr}`, else the saved draft's `prUrl`. */
  number?: number;
  url?: string;
  /** The project of a `[[pr:<project>/<number>]]` chip for the target number, for locating it without a task. */
  projectHint?: string;
};

/**
 * A review card's target PR, from its structured data only: `about` first, then the
 * saved `prUrl`. `[[pr:…]]` chips in the question text are references, never targets.
 */
export function resolveReviewCardTarget(input: {
  aboutPrs: readonly number[];
  prUrls: readonly string[];
  text: string;
}): ReviewCardTarget | { error: string } {
  const about = [...new Set(input.aboutPrs)];
  if (about.length > 1) return { error: 'This card names more than one pull request in "about". Open the latest card.' };
  const refs = input.prUrls.map(githubReviewPrRef);
  const url = refs[0];
  if (refs.some((ref) => !ref || ref.url.toLowerCase() !== url?.url.toLowerCase())) {
    return { error: 'This review card names conflicting or invalid GitHub pull request links.' };
  }
  if (about[0] !== undefined && url && url.number !== about[0]) {
    return { error: `This card is about pull request #${about[0]} but its review link points to #${url.number}. Open the latest card.` };
  }
  const number = about[0] ?? url?.number;
  if (number === undefined) return {};
  const projects = new Set([...input.text.matchAll(/\[\[pr:([^/\]\s]+)\/(\d+)\]\]/g)]
    .filter(([, , n]) => Number(n) === number).map(([, project]) => project!));
  const projectHint = projects.size === 1 ? [...projects][0] : undefined;
  return { number, ...(url ? { url: url.url } : {}), ...(projectHint ? { projectHint } : {}) };
}
