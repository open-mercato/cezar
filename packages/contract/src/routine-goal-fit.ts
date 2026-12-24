/**
 * Whether a routine looks like a goal's work, by name and prompt against the goal's title and
 * purpose. Shared by the server's goal-for-a-routine pick and the goal panel's "these look like
 * this goal's work" suggestion (spec 2026-12-16-multi-project-automations § 3).
 */

const ROUTINE_STOP = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'check', 'checks', 'do', 'does', 'each',
  'every', 'for', 'from', 'get', 'has', 'have', 'hour', 'hours', 'in', 'into', 'is', 'it', 'its',
  'keep', 'make', 'my', 'new', 'of', 'on', 'only', 'or', 'our', 'out', 'run', 'runs', 'should',
  'that', 'the', 'their', 'them', 'this', 'time', 'to', 'up', 'watch', 'what', 'when', 'with', 'your',
]);

/** A score this high is a clear fit. */
export const ROUTINE_GOAL_FIT_MIN = 5;

export function routineTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/)) {
    if (raw.length < 2 || /^\d+$/.test(raw) || ROUTINE_STOP.has(raw)) continue;
    const stemmed = raw.length > 4 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
    if (!ROUTINE_STOP.has(stemmed)) out.add(stemmed);
  }
  return out;
}

/** Title words count 3, purpose words 1, the whole title inside the routine's text 5. */
export function routineGoalFitScore(goal: { title: string; purpose?: string | undefined }, routineName: string, routinePrompt: string): number {
  const routineWords = routineTerms(`${routineName} ${routinePrompt}`);
  const normRoutine = `${routineName} ${routinePrompt}`.toLowerCase();
  const titleWords = routineTerms(goal.title);
  const purposeWords = routineTerms(goal.purpose ?? '');
  let score = 0;
  for (const word of routineWords) {
    if (titleWords.has(word)) score += 3;
    else if (purposeWords.has(word)) score += 1;
  }
  const normTitle = goal.title.trim().toLowerCase();
  if (normTitle.length >= 4 && normRoutine.includes(normTitle)) score += 5;
  return score;
}
