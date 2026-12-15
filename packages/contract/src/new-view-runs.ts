import { z } from 'zod';

import { providerIdSchema } from './workspace.ts';
import { runIndexEntrySchema } from './runs.ts';
import { routineRunDestinationSchema, routineSourceSchema } from './routines.ts';
import { setupPlanResponseSchema } from './new-view-setup.ts';
import { taskStateSchema } from './task-state.ts';

export const NOW_SIGN_IN_LIMIT = 200;
export const NOW_FAILED_ROUTINE_LIMIT = 100;
export const BRIEF_RUN_LIMIT = 120;
export const BRIEF_CHANGE_LIMIT = 100;
export const BRIEF_FACT_LIMIT = 1_024;
/** Brief activity is a rolling 14 days of server time. Full histories live on tasks and routines. */
export const BRIEF_RETENTION_MS = 14 * 24 * 60 * 60 * 1_000;
export const BRIEF_FAILED_ROUTINE_LIMIT = 12;
export const BRIEF_GOAL_DECISION_LIMIT = 24;
export const PR_RUN_LIMIT = 40;

const id = z.string().min(1).max(200);
export const nowSignInRunSchema = z.object({
  projectId: id,
  id,
  title: z.string(),
  provider: providerIdSchema,
  profileId: z.string(),
});
export const nowFailedRoutineSchema = z.object({
  managerId: id,
  id,
  name: z.string(),
  at: z.string(),
  summary: z.string(),
});
export type NowFailedRoutine = z.infer<typeof nowFailedRoutineSchema>;

export const nowRunsResponseSchema = z.object({
  failingRoutines: z.array(nowFailedRoutineSchema).max(NOW_FAILED_ROUTINE_LIMIT),
  signIns: z.array(nowSignInRunSchema).max(NOW_SIGN_IN_LIMIT),
});
export type NowSignInRun = z.infer<typeof nowSignInRunSchema>;
export type NowRunsResponse = z.infer<typeof nowRunsResponseSchema>;

export const briefRunsQuerySchema = z.object({ since: z.iso.datetime() });
export const briefFactIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const briefFactSchema = z.object({ id: briefFactIdSchema, at: z.iso.datetime() });
export type BriefFact = z.infer<typeof briefFactSchema>;
export const briefRunsSelectionSchema = briefRunsQuerySchema.extend({
  tasksSeenThrough: z.iso.datetime().optional(),
  seenFacts: z.array(briefFactIdSchema).max(BRIEF_FACT_LIMIT),
});
export type BriefRunsSelection = z.infer<typeof briefRunsSelectionSchema>;

/** Keep the newest facts. Above capacity, expire the entire oldest overflow timestamp so
 * a discarded acknowledgment cannot make the same fact reappear on the next read. */
export function boundBriefFacts<T extends BriefFact>(since: string, facts: readonly T[]): { since: string; facts: T[] } {
  const recent = facts.filter((fact) => fact.at > since).sort((a, b) => b.at.localeCompare(a.at));
  const overflow = recent[BRIEF_FACT_LIMIT];
  return overflow ? { since: overflow.at, facts: recent.filter((fact) => fact.at > overflow.at) } : { since, facts: recent };
}
const briefTaskChangeSchema = z.object({
  kind: z.literal('task'),
  projectId: id,
  runId: id,
  goalId: id.optional(),
  goalTitle: z.string().optional(),
  title: z.string(),
  at: z.string(),
  prNumber: z.number().optional(),
  prUrl: z.url({ protocol: /^https?$/ }).optional(),
  taskState: z.enum(['landed', 'done', 'waiting_on_you', 'failed', 'in_progress']),
});
const briefRoutineChangeSchema = z.object({
  kind: z.literal('routine'),
  routineId: id,
  runId: z.string(),
  goalId: id.nullable(),
  goalTitle: z.string().optional(),
  name: z.string(),
  at: z.string(),
  outcome: z.enum(['done', 'failed', 'cancelled']),
  summary: z.string(),
  destination: routineRunDestinationSchema.omit({ refs: true, url: true }).extend({
    url: z.url({ protocol: /^https?$/ }).optional(),
  }),
  subject: z.object({
    kind: z.enum(['pr', 'issue']),
    label: z.string(),
    url: z.url({ protocol: /^https?$/ }),
  }).optional(),
});
export const briefChangeSchema = z.discriminatedUnion('kind', [briefTaskChangeSchema, briefRoutineChangeSchema]);
const briefFailedRoutineSchema = briefRoutineChangeSchema.extend({
  outcome: z.literal('failed'),
  source: routineSourceSchema,
  canRerun: z.boolean(),
});
const briefGoalDecisionSchema = z.object({
  goalId: id,
  goalTitle: z.string(),
  messageId: z.string(),
  title: z.string(),
  at: z.string(),
});
export type BriefGoalDecision = z.infer<typeof briefGoalDecisionSchema>;
export type BriefTaskChange = z.infer<typeof briefTaskChangeSchema>;
export type BriefRoutineChange = z.infer<typeof briefRoutineChangeSchema>;
export type BriefFailedRoutine = z.infer<typeof briefFailedRoutineSchema>;
export const briefHintRunSchema = z.object({
  projectId: id,
  id,
  title: z.string(),
  createdAt: z.string(),
  taskState: taskStateSchema,
  prNumber: z.number().optional(),
});
export type BriefHintRun = z.infer<typeof briefHintRunSchema>;

export const briefRunsResponseSchema = z.object({
  /** Effective exclusive floor for activity, after applying retention. */
  since: z.iso.datetime(),
  /** Server snapshot through which this response covers task transitions. */
  asOf: z.iso.datetime(),
  tidy: setupPlanResponseSchema.shape.tidy,
  candidates: z.array(briefHintRunSchema).max(BRIEF_RUN_LIMIT),
  changes: z.array(briefChangeSchema).max(BRIEF_CHANGE_LIMIT),
  /** Unseen landing and routine facts, including those outside the visible row cap. */
  newFacts: z.array(briefFactSchema).max(BRIEF_FACT_LIMIT),
  enabledRoutineCount: z.number().int().nonnegative(),
  failedRoutines: z.array(briefFailedRoutineSchema).max(BRIEF_FAILED_ROUTINE_LIMIT),
  failedRoutineCount: z.number().int().nonnegative(),
  goalDecisions: z.array(briefGoalDecisionSchema).max(BRIEF_GOAL_DECISION_LIMIT),
  goalDecisionCount: z.number().int().nonnegative(),
  changeCounts: z.object({
    landed: z.number().int().nonnegative(),
    routine: z.number().int().nonnegative(),
    done: z.number().int().nonnegative(),
    waiting_on_you: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    in_progress: z.number().int().nonnegative(),
  }),
});
export type BriefChange = z.infer<typeof briefChangeSchema>;
export type BriefRunsResponse = z.infer<typeof briefRunsResponseSchema>;

export const runReferenceQuerySchema = z.object({
  projectId: id,
  runId: id.optional(),
  pr: z.string().regex(/^[1-9]\d{0,14}$/).optional(),
}).refine(({ runId, pr }) => (runId === undefined) !== (pr === undefined), 'Specify one run id or PR number');
export const runReferenceResponseSchema = z.object({
  runs: z.array(runIndexEntrySchema).max(PR_RUN_LIMIT),
});
export type RunReferenceResponse = z.infer<typeof runReferenceResponseSchema>;
