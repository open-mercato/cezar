import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Goal } from '@open-mercato/cezar-contract';
import { atomicWriteJsonSync } from '../workspace/config.ts';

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
  doneBy: z.string().optional(),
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

/** Routine PR ends (routine steps' evidence). The checklist ticks it once logged are no longer written. */
export function recordTickHistory(
  path: string, _goal: Goal, ensureDir: () => void,
  routine: readonly RoutinePrCheck[] = [], aliases: ReadonlyMap<string, string> = new Map(),
): void {
  const history = readTickHistory(path);
  const ticked = new Set(history.ticked.map((id) => aliases.get(id) ?? id).filter((id) => id.startsWith('routine:')));
  const routinePrs = { ...history.routinePrs };
  const events: TickEvent[] = [];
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
