import type { RunForecast, RunForecastBasis, RunForecastQuery, RunForecastRange } from '@open-mercato/cezar-contract';
import type { RunRecord } from './store.ts';

/** Spec 2026-11-30-run-forecast: below this a tier says nothing and the next, looser one answers. */
export const FORECAST_MIN_SAMPLES = 3;
/** The nearest prompts by length; older history past this adds noise, not signal. */
export const FORECAST_MAX_SAMPLES = 30;
const QUICK_TASK = 'quick-task';
/** Inline chains (spec 008) carry this name; a skill run is one with a single step named for it. */
const INLINE_CHAIN = '(planned)';

type ForecastRun = Pick<RunRecord, 'id' | 'status' | 'workflow' | 'task' | 'steps' | 'startedAt' | 'finishedAt' | 'tokensUsed' | 'costUsd' | 'runner' | 'model' | 'actualModel' | 'waitingSince'>;

interface Sample {
  id: string;
  source: string;
  runner?: string;
  model?: string;
  chars: number;
  tokens: number;
  durationMs: number;
  endedAt: number;
  costUsd?: number;
}

function sourceKey(run: ForecastRun): string {
  if (run.workflow === INLINE_CHAIN) {
    return run.steps.length === 1 && run.steps[0] ? `skill:${run.steps[0].name}` : INLINE_CHAIN;
  }
  return `workflow:${run.workflow}`;
}

function toSample(run: ForecastRun): Sample | undefined {
  // Work that reached the review gate, or an interactive turn parked on the user (quick-task ends
  // there). A failed or cancelled run's spend is not the price of the task.
  const end = run.status === 'waiting' ? run.waitingSince : run.status === 'review' || run.status === 'done' ? run.finishedAt : undefined;
  if (!run.startedAt || !end || !(run.tokensUsed > 0)) return undefined;
  const durationMs = Date.parse(end) - Date.parse(run.startedAt);
  if (!Number.isFinite(durationMs) || durationMs <= 0) return undefined;
  const runner = run.runner;
  const model = run.model ?? run.actualModel;
  return {
    id: run.id,
    source: sourceKey(run),
    ...(runner ? { runner: String(runner) } : {}),
    ...(model ? { model } : {}),
    chars: run.task.length,
    tokens: run.tokensUsed,
    durationMs,
    endedAt: Date.parse(end),
    ...(typeof run.costUsd === 'number' && run.costUsd > 0 ? { costUsd: run.costUsd } : {}),
  };
}

function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

function range(values: number[]): RunForecastRange {
  const sorted = [...values].sort((a, b) => a - b);
  return { p25: quantile(sorted, 0.25), median: quantile(sorted, 0.5), p75: quantile(sorted, 0.75) };
}

/**
 * Agent working time from a run's event log: every `turn.started` to the turn event that closes it.
 * The wall clock from start to finish also counts a human reading the reply, which is not the
 * task's price. Turns are paired by `turnId` (parallel steps interleave them) and overlapping
 * spans are merged, so concurrent turns count once. Undefined when the log holds no closed turn.
 */
export function activeMsFromEvents(
  events: ReadonlyArray<{ type?: unknown; ts?: unknown; turnId?: unknown; stepId?: unknown }>,
): number | undefined {
  const open = new Map<string, number>();
  const spans: Array<[number, number]> = [];
  for (const event of events) {
    if (typeof event.type !== 'string' || !event.type.startsWith('turn.') || typeof event.ts !== 'string') continue;
    const at = Date.parse(event.ts);
    if (!Number.isFinite(at)) continue;
    const key = `${typeof event.stepId === 'string' ? event.stepId : ''}/${typeof event.turnId === 'string' ? event.turnId : ''}`;
    if (event.type === 'turn.started') {
      // A repeated start for the same turn keeps the earlier instant.
      if (!open.has(key)) open.set(key, at);
      continue;
    }
    const startedAt = open.get(key);
    if (startedAt === undefined) continue;
    open.delete(key);
    if (at > startedAt) spans.push([startedAt, at]);
  }
  if (spans.length === 0) return undefined;
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let [from, to] = spans[0]!;
  for (const [start, end] of spans.slice(1)) {
    if (start <= to) {
      to = Math.max(to, end);
    } else {
      total += to - from;
      [from, to] = [start, end];
    }
  }
  return total + (to - from);
}

/**
 * Forecast a task from finished runs. `{ available: false }` when no tier has enough history.
 * `activeMs` reads a run's agent working time; it is asked only for the chosen samples, and a run
 * it cannot answer for keeps its wall-clock span.
 */
export function forecastRun(
  runs: readonly ForecastRun[],
  query: RunForecastQuery,
  activeMs: (runId: string) => number | undefined = () => undefined,
): RunForecast {
  // Newest first: with no prompt length, and among equal lengths (a stable sort), recent history wins.
  const samples = runs.flatMap((run) => toSample(run) ?? []).sort((a, b) => b.endedAt - a.endedAt);
  const source = query.source === 'skill' && query.ref ? `skill:${query.ref}` : `workflow:${query.ref ?? QUICK_TASK}`;
  const tiers: Array<[RunForecastBasis, (s: Sample) => boolean]> = [
    ['source-runner-model', (s) => s.source === source && query.runner !== undefined && s.runner === query.runner && query.model !== undefined && s.model === query.model],
    ['source-runner', (s) => s.source === source && query.runner !== undefined && s.runner === query.runner],
    ['source', (s) => s.source === source],
    ['runner', (s) => query.runner !== undefined && s.runner === query.runner],
    ['project', () => true],
  ];
  for (const [basis, match] of tiers) {
    let pool = samples.filter(match);
    if (pool.length < FORECAST_MIN_SAMPLES) continue;
    if (query.chars !== undefined) {
      const target = Math.log(query.chars + 50);
      pool = [...pool].sort((a, b) => Math.abs(Math.log(a.chars + 50) - target) - Math.abs(Math.log(b.chars + 50) - target));
    }
    pool = pool.slice(0, FORECAST_MAX_SAMPLES);
    const costs = pool.flatMap((s) => (s.costUsd === undefined ? [] : [s.costUsd]));
    return {
      available: true,
      basis,
      samples: pool.length,
      tokens: range(pool.map((s) => s.tokens)),
      durationMs: range(pool.map((s) => activeMs(s.id) ?? s.durationMs)),
      ...(costs.length >= FORECAST_MIN_SAMPLES ? { costUsd: range(costs) } : {}),
    };
  }
  return { available: false };
}
