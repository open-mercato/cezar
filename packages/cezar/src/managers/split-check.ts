/**
 * The cheap first pass before a goal manager suggests a split (AI-SORTING.md §3): topic words, no
 * model call. Only when it flags something does the goal turn hear the split guidance.
 */
import { CHANGE_PATH } from '@open-mercato/cezar-contract';

/** Words that say nothing about a topic: filler, and activity words (review, fix, test, QA, retry, rebase, merge, findings…). */
const STOP = new Set([
  'about', 'address', 'addressed', 'addressing', 'after', 'again', 'also', 'always', 'another', 'answer', 'answers',
  'approval', 'approve', 'approved', 'assess', 'assessing', 'auto', 'autofix', 'autofixing', 'before', 'better',
  'branch', 'build', 'change', 'changes', 'check', 'checking', 'checks', 'clean', 'cleanup', 'comment', 'comments',
  'commit', 'commits', 'conflict', 'conflicts', 'continue', 'continuing', 'could', 'daily', 'does', 'done', 'each',
  'every', 'faster', 'finding', 'findings', 'fixed', 'fixes', 'fixing', 'follow', 'followup', 'from', 'gets', 'goal',
  'have', 'here', 'hour', 'into', 'just', 'keep', 'last', 'less', 'like', 'make', 'making', 'merge', 'merged',
  'merging', 'more', 'most', 'much', 'need', 'needs', 'only', 'other', 'over', 'ping', 'please', 'polish', 'polishing',
  'post', 'posted', 'posting', 'really', 'rebase', 'rebased', 'rebasing', 'repost', 'reposting',
  'rereview', 'rerun', 'rerunning', 'resolve', 'resolving', 'retried', 'retry', 'retrying',
  'review', 'reviewed', 'reviewing', 'reviews', 'self', 'separately', 'should', 'some', 'start', 'still', 'take',
  'takes', 'task', 'test', 'tested', 'testing', 'tests', 'than', 'that', 'their', 'them', 'then', 'there', 'they',
  'thing', 'this', 'today', 'under', 'unrelated', 'update', 'updated', 'updating', 'verify', 'verifying', 'very',
  'want', 'week', 'what', 'when', 'where', 'which', 'while', 'will', 'with', 'within', 'without', 'work', 'would',
  'your',
]);

/** Leads that mark a message as separate work, whatever its words (AI-SORTING.md §3). */
const SEPARATE_LEAD = /^\s*(also|separately|and also|btw|by the way|another thing|unrelated)\b/i;

const CHANGE_IN_TEXT = new RegExp(String.raw`${CHANGE_PATH}(\d+)`, 'i');
const CHANGES_IN_TEXT = new RegExp(String.raw`${CHANGE_PATH}\d+`, 'gi');

/** Pull request number referenced in text (`[[pr:p/123]]`, `/pull/123`, `PR #123`, `#123`, or leading `123:`). */
export function extractPrNumber(text: string): number | undefined {
  const m =
    text.match(/\[\[pr:[^\]/\s]+\/(\d+)\]\]/) ??
    text.match(CHANGE_IN_TEXT) ??
    text.match(/\bpr\s*#?\s*(\d+)\b/i) ??
    text.match(/#(\d{2,})\b/) ??
    text.match(/^\s*(\d{3,6})\s*[:\-–—]/);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export function hasPrReference(text: string): boolean {
  return extractPrNumber(text) !== undefined;
}

function stripNonTopicNoise(text: string): string {
  return text
    // Commit hashes: `at c07881ab8` or standalone 7–40 char hex hashes containing both a digit and a–f letter.
    .replace(/\bat\s+[0-9a-f]{7,40}\b/gi, ' ')
    .replace(/\b(?=[0-9a-f]{7,40}\b)(?=.*\d)(?=.*[a-f])[0-9a-f]{7,40}\b/gi, ' ')
    // Pull request references and leading PR numbers.
    .replace(/\[\[pr:[^\]/\s]+\/\d+\]\]/g, ' ')
    .replace(CHANGES_IN_TEXT, ' ')
    .replace(/\bpr\s*#?\s*\d+\b/gi, ' ')
    .replace(/#\d+\b/g, ' ')
    .replace(/^\s*\d{2,6}\s*[:\-–—]\s*/, ' ')
    // Hyphenated activity phrases.
    .replace(/\b(?:re-?review(?:s|ed|ing)?|follow-?ups?|re-?runs?|request-changes|self-?review|auto-?review|auto-?fix(?:ing|ed)?)\b/gi, ' ');
}

const stem = (word: string): string => {
  for (const suffix of ['ing', 'ed', 'es', 's']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) return word.slice(0, -suffix.length);
  }
  return word;
};

/** Lowercase, stemmed topic words of four letters or more; activity words, PR numbers and commit hashes are stripped. */
export function topicWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const raw of stripNonTopicNoise(text).toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (/^\d+$/.test(raw)) continue;
    if (raw.length < 4 || STOP.has(raw)) continue;
    const word = stem(raw);
    if (!STOP.has(word)) words.add(word);
  }
  return words;
}

export interface SplitCheckGoal {
  id: string;
  title: string;
  purpose?: string;
  status: string;
}

export type SplitCandidate =
  | { reason: 'other-goal'; target: SplitCheckGoal; shared: string[] }
  | { reason: 'separate'; target?: SplitCheckGoal; shared: string[] };

const goalWords = (goal: SplitCheckGoal): Set<string> => topicWords(`${goal.title} ${goal.purpose ?? ''}`);
const overlap = (a: Set<string>, b: Set<string>): string[] => [...a].filter((word) => b.has(word));

/**
 * Whether `text` (a message, or a task's title) plausibly belongs elsewhere: it shares topic words
 * with another active goal and none with its own, or it opens with "also" / "separately".
 * A task/message tied to a pull request stays with the goal that owns that PR.
 */
export function splitCandidate(goal: SplitCheckGoal, others: SplitCheckGoal[], text: string, opts?: { prNumber?: number }): SplitCandidate | undefined {
  if (opts?.prNumber !== undefined) return undefined;
  const words = topicWords(text);
  const mine = overlap(words, goalWords(goal));
  let best: { goal: SplitCheckGoal; shared: string[] } | undefined;
  for (const other of others) {
    if (other.id === goal.id || other.status === 'done') continue;
    const shared = overlap(words, goalWords(other));
    if (shared.length > (best?.shared.length ?? 0)) best = { goal: other, shared };
  }
  const separate = SEPARATE_LEAD.test(text);
  if (best && mine.length === 0) return { reason: 'other-goal', target: best.goal, shared: best.shared };
  if (separate) return { reason: 'separate', ...(best && best.shared.length > mine.length ? { target: best.goal } : {}), shared: best?.shared ?? [] };
  return undefined;
}
