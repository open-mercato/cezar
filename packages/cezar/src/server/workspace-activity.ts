import { WORKSPACE_ACTIVITY_MAX_RUNS, type WorkspaceActivityFrame } from '@open-mercato/cezar-contract';

import { isActivityStep, seedActivity, slimActivityEvent, type ActivityEvent } from '../runs/activity-seed.ts';
import type { RunStore } from '../runs/store.ts';
import { onRunEvent } from './sse-subscriptions.ts';

/**
 * `GET /workspace/activity`: several running tasks' activity on ONE connection. The goal's working
 * line used to open a per-run event stream per running task; with the workspace stream and the
 * open task's own stream that used up the browser's six HTTP/1.1 connections per host, and every
 * other request (opening a branch included) queued until one closed.
 */

export { slimActivityEvent };
export interface ActivityRunKey { projectId: string; runId: string }
export interface ActivitySource { store: RunStore; dataDir: string }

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
      const step = isActivityStep(event);
      if (!step) {
        if (now() - heardAt < HEARD_THROTTLE_MS) return;
        heardAt = now();
      }
      const slim = slimActivityEvent(event);
      if (!seeded) early.push(slim);
      else send({ projectId, runId, events: [slim] });
    }));
    seeds.push(seedActivity(source.dataDir, runId).catch(() => [] as ActivityEvent[]).then((seed) => {
      seeded = true;
      send({ projectId, runId, seed: true, events: [...seed, ...early] });
    }));
  }
  await Promise.all(seeds);
  return () => {
    for (const off of offs) off();
  };
}
