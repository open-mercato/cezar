import { join } from 'node:path';

import type { WorkspaceActivityFrame } from '@open-mercato/cezar-contract';

import { readEventsTail } from './event-history.ts';

/**
 * A run's recent activity, slimmed for a working line. Shared by the workspace activity stream
 * and goal branch sessions, so it lives beside the event files rather than in server/.
 */

export type ActivityEvent = WorkspaceActivityFrame['events'][number];

/** Bytes of each run's file tail read to seed its line: a few recent steps, never a transcript. */
const SEED_MAX_BYTES = 128 * 1024;
const SEED_EVENTS = 6;

/** Whether the working line shows this event as a step (mirrors the cockpit's `activityOf`). */
export function isActivityStep(event: { type?: unknown; item?: unknown }): boolean {
  if (event.type !== 'item.started' && event.type !== 'item.completed') return false;
  const kind = (event.item as { kind?: unknown } | undefined)?.kind;
  return kind === 'tool' || (event.type === 'item.started' && (kind === 'reasoning' || kind === 'message'));
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** The fields the line reads; never a tool's input or output. */
export function slimActivityEvent(event: { type?: unknown; ts?: unknown; item?: unknown }): ActivityEvent {
  const slim: ActivityEvent = { type: typeof event.type === 'string' ? event.type : '' };
  const ts = text(event.ts);
  if (ts) slim.ts = ts;
  if (isActivityStep(event)) {
    const raw = event.item as Record<string, unknown>;
    const item: NonNullable<ActivityEvent['item']> = {};
    for (const key of ['kind', 'title', 'name', 'toolKind'] as const) {
      const value = text(raw[key]);
      if (value !== undefined) item[key] = value.slice(0, 300);
    }
    slim.item = item;
  }
  return slim;
}

/** A run's seed: its last few steps plus its newest event, which dates the last sign of life. */
export async function seedActivity(dataDir: string, runId: string): Promise<ActivityEvent[]> {
  const { events } = await readEventsTail(join(dataDir, 'runs', `${runId}.ndjson`), { afterSeq: 0, maxBytes: SEED_MAX_BYTES });
  const steps = events.filter(isActivityStep).slice(-SEED_EVENTS);
  const last = events.at(-1);
  const seed = steps.map(slimActivityEvent);
  if (last && !isActivityStep(last)) seed.push(slimActivityEvent(last));
  return seed;
}
