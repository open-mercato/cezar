import { Hono } from 'hono';
import { runForecastQuerySchema } from '@open-mercato/cezar-contract';
import { activeMsFromEvents, forecastRun } from '../runs/forecast.ts';
import type { RunStore } from '../runs/store.ts';
import type { ProjectContext } from './project-context.ts';
import { queryZodValidator } from './validators.ts';

type ProjectApiEnv = { Variables: { project: ProjectContext } };

/** Keyed by the event log's mtime, so a run that takes another turn is read again. */
const activeCache = new WeakMap<RunStore, Map<string, { mtimeMs: number; activeMs: number | undefined }>>();

function activeMsReader(store: RunStore) {
  let cache = activeCache.get(store);
  if (!cache) activeCache.set(store, (cache = new Map()));
  return (runId: string): number | undefined => {
    const mtimeMs = store.eventsMtimeMs(runId);
    if (mtimeMs === undefined) return undefined;
    const hit = cache.get(runId);
    if (hit?.mtimeMs === mtimeMs) return hit.activeMs;
    const activeMs = activeMsFromEvents(store.readEvents(runId) as Array<{ type?: unknown; ts?: unknown }>);
    cache.set(runId, { mtimeMs, activeMs });
    return activeMs;
  };
}

/** Project-scoped `GET /run-forecast` (spec 2026-11-30-run-forecast): history only, no model call. */
export function runForecastRoutes() {
  return new Hono<ProjectApiEnv>().get('/run-forecast', queryZodValidator(runForecastQuerySchema), (c) => {
    const { store } = c.get('project');
    const runs = store.listRuns();
    const cache = activeCache.get(store);
    if (cache && cache.size > runs.length) {
      // A deleted run's entry goes with it.
      const live = new Set(runs.map((run) => run.id));
      for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
    }
    return c.json(forecastRun(runs, c.req.valid('query'), activeMsReader(store)), 200);
  });
}
