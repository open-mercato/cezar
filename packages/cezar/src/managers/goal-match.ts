import { topicWords } from './split-check.ts';

/**
 * When a message may land in an existing goal on its own (item-a7bf0f follow-up): only a CLEAR
 * match. Sharing a few words with a goal's title is not one; that work starts a new goal or a
 * quick task, and the closest goal stays one pick away on the card.
 */

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Topic words a near-exact match may add to the title ("Make search faster on phones"). */
export const NEAR_EXACT_EXTRA_WORDS = 1;

/** The text says the goal's whole title (two words or more), or is it. The user named the goal. */
export function namesGoal(text: string, title: string): boolean {
  const said = normalize(text);
  const name = normalize(title);
  if (!name) return false;
  return said === name || (name.includes(' ') && ` ${said} `.includes(` ${name} `));
}

/**
 * The goal is clearly what the text means: it names the goal, or it is the title near-exactly (every
 * topic word of a title with two or more, plus at most one of its own).
 */
export function clearGoalMatch(text: string, title: string): boolean {
  if (namesGoal(text, title)) return true;
  const titleWords = topicWords(title);
  if (titleWords.size < 2) return false;
  const said = topicWords(text);
  if (![...titleWords].every((word) => said.has(word))) return false;
  return [...said].filter((word) => !titleWords.has(word)).length <= NEAR_EXACT_EXTRA_WORDS;
}

/** The goal the text clearly means, the longest title first ("Ship the checkout v2" over "Ship the checkout"). */
export function clearGoal<T extends { title: string }>(text: string, goals: readonly T[]): T | undefined {
  return [...goals].sort((a, b) => b.title.length - a.title.length).find((goal) => clearGoalMatch(text, goal.title));
}
