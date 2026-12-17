import { githubReviewPrRef, routineItemNeedsYou, type GoalChecklistUserItem, type GoalRoutineItem, type ManagerMessage } from '@open-mercato/cezar-contract';

/**
 * Read-time settling of a routine goal's rows that their own evidence cannot close (item-e188be):
 * a job's declared "decide on PR N" once PR N's review row is done, and a manager-added item that
 * only restates the routine task its reply started.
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

const taskKey = (ref: { projectId: string; runId: string }) => `${ref.projectId}/${ref.runId}`;

/** The one task the manager's reply to `messageId` started or named, before the user spoke again. */
function replyTask(messages: readonly ManagerMessage[], messageId: string): string | undefined {
  const start = messages.findIndex((message) => message.id === messageId);
  if (start < 0) return undefined;
  const tasks = new Set<string>();
  for (const message of messages.slice(start + 1)) {
    if (message.kind === 'user') break;
    if (message.kind !== 'assistant') continue;
    for (const ref of message.jobStartedTasks ?? message.sourceTasks ?? []) tasks.add(taskKey(ref));
  }
  return tasks.size === 1 ? tasks.values().next().value : undefined;
}

/** A manager-added item with no task of its own mirrors the routine PR row its reply started: done when that row is. */
export function settleMineOnRoutineRows(
  mine: readonly GoalChecklistUserItem[] | undefined,
  items: readonly GoalRoutineItem[],
  messages: readonly ManagerMessage[],
): GoalChecklistUserItem[] | undefined {
  if (!mine?.length || !items.length) return mine ? [...mine] : undefined;
  const rows = new Map(items.flatMap((item) => item.id.startsWith('routine:pr:') && item.task ? [[taskKey(item.task), item] as const] : []));
  let changed = false;
  const next = mine.map((item) => {
    if (item.done || item.task || item.addedBy !== 'manager' || !item.fromMessageId) return item;
    const task = replyTask(messages, item.fromMessageId);
    const row = task ? rows.get(task) : undefined;
    if (row?.state !== 'done') return item;
    changed = true;
    return { ...item, done: true, ...(row.doneAt ? { doneAt: row.doneAt } : {}) };
  });
  return changed ? next : [...mine];
}

export function routineSteps(items: readonly GoalRoutineItem[]): Array<{ itemId: string; title: string }> {
  return items.filter(routineItemNeedsYou).map((item) => ({ itemId: item.id, title: item.title }));
}
