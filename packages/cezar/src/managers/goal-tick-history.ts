import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { goalChecklistDoneBySchema, isAutomaticDoneBy, type Goal, type GoalChecklistUserItem } from '@open-mercato/cezar-contract';
import { atomicWriteJsonSync } from '../workspace/config.ts';
import type { GoalRunsByProject } from './goal-prs.ts';

const HISTORY_LIMIT = 100;
const tickSchema = z.object({
  at: z.string(),
  itemId: z.string(),
  done: z.boolean(),
  source: z.enum(['goal-write', 'goal-detail', 'forge']),
  reason: z.enum([
    'saved-tick', 'saved-untick', 'task-relinked', 'landing-verified', 'landing-cleared',
    'landing-observed', 'landing-rejected', 'linked-task-unavailable', 'landing-unverified',
    'routine-pr-ended', 'routine-pr-reopened',
  ]),
  runId: z.string().optional(),
  previousRunId: z.string().optional(),
  doneBy: goalChecklistDoneBySchema.optional(),
  runStatus: z.string().optional(),
  projectId: z.string().optional(),
  prUrl: z.string().optional(),
  endedAt: z.string().optional(),
  supersededBy: z.string().optional(),
  prNumber: z.number().optional(),
  prEnd: z.enum(['closed', 'merged']).optional(),
});
const routinePrEndSchema = z.object({
  status: z.enum(['merged', 'closed']),
  url: z.string(),
  title: z.string().optional(),
  endedAt: z.string().optional(),
  checkedAt: z.number(),
  supersededBy: z.string().optional(),
});
export type RoutinePrEnd = z.infer<typeof routinePrEndSchema>;
export type RoutinePrCheck = {
  itemId: string; projectId: string; runId: string; number: number; url: string;
  checkedAt: number; end?: RoutinePrEnd;
};
const historySchema = z.object({
  routinePrs: z.record(z.string(), routinePrEndSchema).optional(),
  ticked: z.array(z.string()),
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
    const reason = item.done ? isAutomaticDoneBy(item.doneBy) ? 'landing-observed' : 'saved-tick'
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

/** Older routine ids were only project and number. The projection supplies unambiguous aliases. */
export function withRoutineChecklistIds(goal: Goal, aliases: ReadonlyMap<string, string>): Goal {
  const remap = <T>(record: Record<string, T> | undefined) => record && Object.fromEntries(
    Object.entries(record).flatMap(([id, value]) => {
      const nextId = aliases.get(id) ?? id;
      return nextId === id || !Object.hasOwn(record, nextId) ? [[nextId, value] as const] : [];
    }),
  );
  const { checklist, checklistOrder } = goal;
  const hasLegacyMetadata = [...aliases.keys()].some((id) =>
    checklistOrder?.includes(id) || checklist?.ticked?.[id] !== undefined ||
    checklist?.tickedAt?.[id] !== undefined || checklist?.dismissed?.[id] !== undefined);
  if (!hasLegacyMetadata) return goal;
  const ticked = remap(checklist?.ticked);
  const tickedAt = remap(checklist?.tickedAt);
  const dismissed = remap(checklist?.dismissed);
  return {
    ...goal,
    ...(checklistOrder ? { checklistOrder: [...new Set(checklistOrder.map((id) => aliases.get(id) ?? id))] } : {}),
    ...(checklist ? { checklist: { ...checklist, ...(ticked ? { ticked } : {}), ...(tickedAt ? { tickedAt } : {}), ...(dismissed ? { dismissed } : {}) } } : {}),
  };
}

function readTickHistory(path: string): z.infer<typeof historySchema> {
  try {
    return historySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { ticked: [], events: [] };
  }
}

export function readRoutinePrEnds(path: string): Readonly<Record<string, RoutinePrEnd>> {
  return readTickHistory(path).routinePrs ?? {};
}

/** The current ticks outlive the rolling log, so a long-ago tick can still be seen reopening. */
export function recordTickHistory(
  path: string, goal: Goal, checks: readonly TickCheck[], ensureDir: () => void,
  routine: readonly RoutinePrCheck[] = [], aliases: ReadonlyMap<string, string> = new Map(),
): void {
  const history = readTickHistory(path);
  const ids = new Set(goal.checklist?.mine?.map(({ id }) => id));
  const ticked = new Set(history.ticked.map((id) => aliases.get(id) ?? id).filter((id) => ids.has(id) || id.startsWith('routine:')));
  const routinePrs = { ...history.routinePrs };
  const events: TickEvent[] = [];
  for (const { wasDone, ...event } of checks) {
    const before = wasDone === true || ticked.has(event.itemId);
    if (before !== event.done) events.push(event);
    if (event.done) ticked.add(event.itemId);
    else ticked.delete(event.itemId);
  }
  for (const { itemId, projectId, runId, number, url, checkedAt, end } of routine) {
    const previous = routinePrs[itemId];
    if (previous && (previous.status === 'merged' || previous.checkedAt > checkedAt)) continue;
    if (end) {
      // Preserve the first observation time when the forge returns the same evidence again.
      const current = previous && { ...end, checkedAt: previous.checkedAt };
      routinePrs[itemId] = current && isDeepStrictEqual(previous, current) ? previous : end;
    } else {
      delete routinePrs[itemId];
    }
    const done = Boolean(end);
    if (ticked.has(itemId) === done) continue;
    if (done) ticked.add(itemId);
    else ticked.delete(itemId);
    events.push({
      at: new Date(checkedAt).toISOString(), itemId, done, source: 'forge',
      reason: done ? 'routine-pr-ended' : 'routine-pr-reopened',
      projectId, runId, prNumber: number, prUrl: url,
      ...(end ? { prEnd: end.status, endedAt: end.endedAt, supersededBy: end.supersededBy } : {}),
    });
  }
  const next = {
    ...history,
    ...(Object.keys(routinePrs).length || history.routinePrs ? { routinePrs } : {}),
    ticked: [...ticked],
    events: [...history.events, ...events].slice(-HISTORY_LIMIT),
  };
  if (isDeepStrictEqual(history, next)) return;
  ensureDir();
  atomicWriteJsonSync(path, next);
}
