import { z } from 'zod';

import { providerIdSchema } from './workspace.ts';
import { runIndexEntrySchema } from './runs.ts';
import { setupPlanResponseSchema } from './new-view-setup.ts';
import { taskStateSchema } from './task-state.ts';

export const NOW_SIGN_IN_LIMIT = 200;
export const NOW_FAILED_ROUTINE_LIMIT = 100;
export const BRIEF_RUN_LIMIT = 120;
export const BRIEF_CHANGE_LIMIT = 100;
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
export const briefChangeSchema = z.object({
  projectId: id,
  runId: id,
  goalId: id,
  goalTitle: z.string(),
  title: z.string(),
  at: z.string(),
  taskState: taskStateSchema,
});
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
  tidy: setupPlanResponseSchema.shape.tidy,
  candidates: z.array(briefHintRunSchema).max(BRIEF_RUN_LIMIT),
  changes: z.array(briefChangeSchema).max(BRIEF_CHANGE_LIMIT),
  changeCounts: z.object({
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
