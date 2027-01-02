import { githubReviewPrRef, routineItemNeedsYou, type GoalRoutineItem } from '@open-mercato/cezar-contract';

/**
 * Read-time settling of a routine goal's rows that their own evidence cannot close (item-e188be):
 * a job's declared "decide on PR N" once PR N's review row is done.
 */

const prKey = (url: string | undefined) => githubReviewPrRef(url)?.url.toLowerCase();

/** A declared action naming a PR settles once that PR's review row is done (posted, skipped, approved or ended). */
export function settleDeclaredOnDonePrs(items: readonly GoalRoutineItem[]): GoalRoutineItem[] {
  const done = new Map<string, string | undefined>();
  for (const item of items) {
    if (!item.id.startsWith('routine:pr:') || item.state !== 'done' || item.subject?.kind !== 'pr') continue;
    const key = prKey(item.subject.url);
    if (key && !done.has(key)) done.set(key, item.doneAt);
  }
  if (!done.size) return [...items];
  return items.map((item) => {
    if (!item.id.startsWith('routine:follow-up:') || item.state !== 'open' || item.task || item.owner) return item;
    const key = prKey(item.resultUrl);
    if (!key || !done.has(key)) return item;
    const doneAt = done.get(key);
    return { ...item, state: 'done', ...(doneAt ? { doneAt } : {}) };
  });
}

export function routineSteps(items: readonly GoalRoutineItem[]): Array<{ itemId: string; title: string }> {
  return items.filter(routineItemNeedsYou).map((item) => ({ itemId: item.id, title: item.title }));
}
