import { join } from 'node:path';

import { WORKSPACE_ACTIVITY_MAX_RUNS, type WorkspaceActivityFrame } from '@open-mercato/cezar-contract';

import { readEventsTail } from '../runs/event-history.ts';
import type { RunStore } from '../runs/store.ts';
import { onRunEvent } from './sse-subscriptions.ts';

/**
 * `GET /workspace/activity`: several running tasks' activity on ONE connection. The goal's working
 * line used to open a per-run event stream per running task; with the workspace stream and the
 * open task's own stream that used up the browser's six HTTP/1.1 connections per host, and every
 * other request (opening a branch included) queued until one closed.
 */

type ActivityEvent = WorkspaceActivityFrame['events'][number];
export interface ActivityRunKey { projectId: string; runId: string }
export interface ActivitySource { store: RunStore; dataDir: string }

/** Bytes of each run's file tail read to seed its line: a few recent steps, never a transcript. */
const SEED_MAX_BYTES = 128 * 1024;
const SEED_EVENTS = 6;
/** Non-step events (token deltas) only say "still alive": at most one per run this often. */
export const HEARD_THROTTLE_MS = 2_000;

/** `p/r,p/r` → unique keys, capped; malformed entries are skipped. */
export function parseActivityRuns(raw: string): ActivityRunKey[] {
  const seen = new Set<string>();
  const keys: ActivityRunKey[] = [];
  for (const entry of raw.split(',')) {
    const slash = entry.indexOf('/');
    if (slash <= 0 || slash === entry.length - 1) continue;
    const projectId = entry.slice(0, slash);
    const runId = entry.slice(slash + 1);
    if (runId.includes('/') || seen.has(entry)) continue;
    seen.add(entry);
    keys.push({ projectId, runId });
    if (keys.length >= WORKSPACE_ACTIVITY_MAX_RUNS) break;
  }
  return keys;
}

/** Whether the working line shows this event as a step (mirrors the cockpit's `activityOf`). */
function isStep(event: { type?: unknown; item?: unknown }): boolean {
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
  if (isStep(event)) {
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
export async function seedActivity(source: ActivitySource, runId: string): Promise<ActivityEvent[]> {
  const { events } = await readEventsTail(join(source.dataDir, 'runs', `${runId}.ndjson`), { afterSeq: 0, maxBytes: SEED_MAX_BYTES });
  const steps = events.filter(isStep).slice(-SEED_EVENTS);
  const last = events.at(-1);
  const seed = steps.map(slimActivityEvent);
  if (last && !isStep(last)) seed.push(slimActivityEvent(last));
  return seed;
}

/**
 * Subscribe to every resolvable run, then seed each from its file. `send` gets one frame per run
 * seed and one per live step; other live events go out at most once per `HEARD_THROTTLE_MS`.
 * Returns the unsubscribe.
 */
export async function followActivity(
  keys: readonly ActivityRunKey[],
  resolve: (projectId: string) => ActivitySource | undefined,
  send: (frame: WorkspaceActivityFrame) => void,
  now: () => number = Date.now,
): Promise<() => void> {
  const offs: Array<() => void> = [];
  const seeds: Array<Promise<void>> = [];
  for (const { projectId, runId } of keys) {
    const source = resolve(projectId);
    if (!source?.store.getRun(runId)) continue;
    let seeded = false;
    const early: ActivityEvent[] = [];
    let heardAt = -Infinity;
    offs.push(onRunEvent(source.store, runId, (event) => {
      const step = isStep(event);
      if (!step) {
        if (now() - heardAt < HEARD_THROTTLE_MS) return;
        heardAt = now();
      }
      const slim = slimActivityEvent(event);
      if (!seeded) early.push(slim);
      else send({ projectId, runId, events: [slim] });
    }));
    seeds.push(seedActivity(source, runId).catch(() => [] as ActivityEvent[]).then((seed) => {
      seeded = true;
      send({ projectId, runId, seed: true, events: [...seed, ...early] });
    }));
  }
  await Promise.all(seeds);
  return () => {
    for (const off of offs) off();
  };
}
