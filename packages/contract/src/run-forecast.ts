import { z } from 'zod';

/**
 * Run forecast (spec `.ai/specs/2026-11-30-run-forecast.md`): what a task is likely to cost in
 * tokens, time and dollars, read from this project's own finished runs. No model call.
 */

export const runForecastQuerySchema = z.object({
  /** `workflow` names a catalog workflow; `skill` a one-step skill chain. Absent = quick-task. */
  source: z.enum(['workflow', 'skill']).optional(),
  ref: z.string().trim().min(1).max(200).optional(),
  runner: z.string().trim().min(1).max(64).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  /** Prompt length in characters; nearer lengths weigh more. */
  chars: z.coerce.number().int().min(0).max(1_000_000).optional(),
});
export type RunForecastQuery = z.infer<typeof runForecastQuerySchema>;

/** How closely the samples match the request, tightest first. */
export const runForecastBasisSchema = z.enum(['source-runner-model', 'source-runner', 'source', 'runner', 'project']);
export type RunForecastBasis = z.infer<typeof runForecastBasisSchema>;

export const runForecastRangeSchema = z.object({
  p25: z.number(),
  median: z.number(),
  p75: z.number(),
});
export type RunForecastRange = z.infer<typeof runForecastRangeSchema>;

export const runForecastSchema = z.union([
  z.object({ available: z.literal(false) }),
  z.object({
    available: z.literal(true),
    basis: runForecastBasisSchema,
    samples: z.number().int(),
    tokens: runForecastRangeSchema,
    durationMs: runForecastRangeSchema,
    /** Only when enough of the samples reported a cost. */
    costUsd: runForecastRangeSchema.optional(),
  }),
]);
export type RunForecast = z.infer<typeof runForecastSchema>;
