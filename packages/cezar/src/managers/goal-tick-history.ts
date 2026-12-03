import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Goal, GoalChecklistUserItem } from '@open-mercato/cezar-contract';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import type { GoalRunsByProject } from './goal-prs.ts';

const HISTORY_LIMIT = 100;
const tickSchema = z.object({
  at: z.string(),
  itemId: z.string(),
  done: z.boolean(),
  source: z.enum(['goal-write', 'goal-detail']),
  reason: z.enum([
    'saved-tick', 'saved-untick', 'task-relinked', 'landing-verified', 'landing-cleared',
    'landing-observed', 'landing-rejected', 'linked-task-unavailable', 'landing-unverified',
  ]),
  runId: z.string().optional(),
  previousRunId: z.string().optional(),
  doneBy: z.enum(['user', 'manager', 'landed']).optional(),
  runStatus: z.string().optional(),
  prNumber: z.number().optional(),
  prEnd: z.enum(['closed', 'merged']).optional(),
});
const historySchema = z.object({
  ticked: z.array(z.string()).max(100),
  events: z.array(tickSchema).max(HISTORY_LIMIT),
});
type TickEvent = z.infer<typeof tickSchema>;
type TickCheck = TickEvent & { wasDone?: boolean };

function savedDone(item: GoalChecklistUserItem | undefined): boolean {
  return Boolean(item?.done || (item?.fixedIn && !item.reopened));
}

export function savedTickChecks(before: Goal | undefined, goal: Goal): TickCheck[] {
  const previous = new Map(before?.checklist?.mine?.map((item) => [item.id, item]));
  return (goal.checklist?.mine ?? []).flatMap((item): TickCheck[] => {
    const old = previous.get(item.id);
    const wasDone = savedDone(old) || (item.reopened === true && !old?.reopened);
    const done = savedDone(item);
    const relinked = old !== undefined && (old.task?.runId !== item.task?.runId || old.task?.projectId !== item.task?.projectId);
    if (wasDone === done && !relinked) return [];
    const reason = item.reopened ? 'saved-untick'
      : relinked ? 'task-relinked'
        : done ? item.fixedIn && !item.done ? 'landing-verified' : 'saved-tick'
          : old?.fixedIn ? 'landing-cleared' : 'saved-untick';
    return [{
      at: goal.updatedAt, itemId: item.id, done, source: 'goal-write', reason, wasDone,
      runId: item.task?.runId, previousRunId: relinked ? old.task?.runId : undefined, doneBy: item.doneBy,
    }];
  });
}

export function observedTickChecks(goal: Goal, visible: Goal, runs: GoalRunsByProject, at: string): TickCheck[] {
  const originals = new Map(goal.checklist?.mine?.map((item) => [item.id, item]));
  return (visible.checklist?.mine ?? []).map<TickCheck>((item) => {
    const saved = originals.get(item.id);
    const run = item.task && runs.get(item.task.projectId)?.get(item.task.runId);
    const reason = item.done ? item.doneBy === 'landed' ? 'landing-observed' : 'saved-tick'
      : saved?.reopened || !item.task ? 'saved-untick'
        : savedDone(saved) ? 'landing-rejected'
          : !run ? 'linked-task-unavailable' : 'landing-unverified';
    return {
      at, itemId: item.id, done: item.done, source: 'goal-detail', reason,
      runId: item.task?.runId, doneBy: item.doneBy, runStatus: run?.status,
      prNumber: run?.prNumber, prEnd: run?.prEnded?.state,
    };
  });
}

/** The current ticks outlive the rolling log, so a long-ago tick can still be seen reopening. */
export function recordTickHistory(path: string, goal: Goal, checks: readonly TickCheck[], ensureDir: () => void): void {
  let history: z.infer<typeof historySchema>;
  try {
    history = historySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    history = { ticked: [], events: [] };
  }
  const ids = new Set(goal.checklist?.mine?.map(({ id }) => id));
  const ticked = new Set(history.ticked.filter((id) => ids.has(id)));
  const events: TickEvent[] = [];
  for (const { wasDone, ...event } of checks) {
    const before = wasDone === true || ticked.has(event.itemId);
    if (before !== event.done) events.push(event);
    if (event.done) ticked.add(event.itemId);
    else ticked.delete(event.itemId);
  }
  if (!events.length && ticked.size === history.ticked.length && history.ticked.every((id) => ticked.has(id))) return;
  ensureDir();
  atomicWriteJsonSync(path, { ticked: [...ticked], events: [...history.events, ...events].slice(-HISTORY_LIMIT) });
}
