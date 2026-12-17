import { z } from 'zod';
import { goalKindSchema, linkGoalRoutineInputSchema } from './goals.ts';
import { taskStateSchema } from './task-state.ts';

/**
 * Migration sort (AI-SORTING.md § 1, F7): every piece of existing work lands in a goal. The AI's
 * answer is `goalProposalSchema`; the review the user edits and applies is `migrationProposalSchema`,
 * stored server-side until applied or dropped.
 */

const boundedId = z.string().min(1).max(300);
const clipField = (max: number) => (value: string) => {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
const proposalConfidence = z.number().min(0).max(1).catch(0.5).default(0.5);

/** What the model answers. Anything that does not parse is "no suggestion". */
export const goalProposalSchema = z.object({
  goals: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        title: z.string().trim().min(1).transform(clipField(160)),
        why: z.string().catch('').default('').transform(clipField(400)),
        // A model drops or mis-types it now and then; a missing one reads as a guess, never a lost sort.
        confidence: proposalConfidence,
      }),
    )
    .max(60),
  assignments: z
    .array(
      z.object({
        itemId: boundedId,
        goalId: z
          .string()
          .max(80)
          .nullable()
          .optional()
          .transform((value) => {
            if (!value) return null;
            const trimmed = value.trim();
            return trimmed ? trimmed : null;
          }),
        confidence: proposalConfidence,
      }),
    )
    .max(5000),
});
export type GoalProposal = z.infer<typeof goalProposalSchema>;

/** The merge call's answer (AI-SORTING.md § 1): the batches' goals, named and de-duplicated. */
export const goalMergeSchema = z.object({
  goals: z
    .array(
      z.object({
        title: z.string().trim().min(1).transform(clipField(160)),
        why: z.string().catch('').default('').transform(clipField(400)),
        /** The batch goals this one stands for. */
        ids: z.array(z.string().trim().min(1).max(80)).min(1).max(60),
      }),
    )
    .min(1)
    .max(60),
});
export type GoalMerge = z.infer<typeof goalMergeSchema>;

/** A task (with its pull request, if any) or a routine, as the review lists it. */
export const sortItemSchema = z.object({
  /** `task:<projectId>/<runId>` or `routine:<routineId>`. */
  id: boundedId,
  kind: z.enum(['task', 'routine']),
  title: z.string(),
  projectId: z.string().optional(),
  /** The project's display name, or the routine's schedule line. */
  where: z.string(),
  taskState: taskStateSchema.optional(),
  prNumber: z.number().int().positive().optional(),
  runId: z.string().optional(),
  routine: linkGoalRoutineInputSchema.optional(),
  /** The sort is not sure this belongs where it put it. */
  notSure: z.boolean(),
  /** The workspace it would join on its own (its starter, or the smallest one that sees its project); `null` = none sees it, so the "All projects" one made at apply. */
  managerId: z.string().nullable(),
});
export type SortItem = z.infer<typeof sortItemSchema>;

export const sortGoalSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(160),
  why: z.string().max(400),
  /** False = "Check this": the goal itself is a guess. */
  sure: z.boolean(),
  kind: goalKindSchema,
  /** The workspace it is created in; `null` = the "All projects" workspace made at apply. */
  managerId: z.string().nullable(),
  itemIds: z.array(boundedId).max(5000),
});
export type SortGoal = z.infer<typeof sortGoalSchema>;

/** Why the sort started from a guess by project instead of the AI's answer. */
export const sortFallbackSchema = z.enum(['manual', 'no-agent', 'failed', 'no-answer', 'below-threshold']);
export type SortFallback = z.infer<typeof sortFallbackSchema>;

/** An agent account the first-visit sort can run on, ordered Main → Backup → other accounts. */
export const sortAccountSchema = z.object({
  /** Stable key, e.g. `claude:second` or `claude:default`. */
  id: z.string().min(1).max(160),
  runner: z.string().min(1).max(40),
  agentProfile: z.string().min(1).max(120).optional(),
  /** Display name, e.g. `Claude · Second Co`. */
  label: z.string().min(1).max(160),
  /** Main model that will run when configured (absent = runner's default main model). */
  model: z.string().min(1).max(120).optional(),
  role: z.enum(['main', 'backup']).optional(),
  available: z.boolean(),
  /** Plain-words reason when unavailable (e.g. out of credits/limits until a reset time). */
  unavailableReason: z.string().max(240).optional(),
});
export type SortAccount = z.infer<typeof sortAccountSchema>;

/** Plain-words details when an AI sort attempt fails, so the UI offers retry with another account. */
export const sortFailureSchema = z.object({
  accountId: z.string().min(1).max(160).optional(),
  accountLabel: z.string().min(1).max(160).optional(),
  reason: z.string().min(1).max(320),
});
export type SortFailure = z.infer<typeof sortFailureSchema>;

export const migrationProposalSchema = z.object({
  version: z.literal(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  source: z.enum(['ai', 'project']),
  fallback: sortFallbackSchema.optional(),
  /** Set when `fallback === 'failed'`: names the account and why it failed in plain words. */
  failure: sortFailureSchema.optional(),
  /** Account, model, cost and duration of an AI sort, when known. */
  accountId: z.string().min(1).max(160).optional(),
  accountLabel: z.string().min(1).max(160).optional(),
  model: z.string().min(1).max(120).optional(),
  costUsd: z.number().min(0).optional(),
  durationMs: z.number().int().min(0).optional(),
  /** The AI found only a few clear goals; most items are best guesses. */
  unsure: z.boolean(),
  goals: z.array(sortGoalSchema).max(200),
  items: z.array(sortItemSchema).max(5000),
  /** Finished work older than the window: it goes to Earlier work, unread. */
  earlier: z.number().int().min(0),
});
export type MigrationProposal = z.infer<typeof migrationProposalSchema>;

/** One emerging goal in the live background sort progress stream. */
export const sortJobGoalSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().trim().min(1).max(160),
  itemCount: z.number().int().min(0),
  merged: z.boolean().optional(),
});
export type SortJobGoal = z.infer<typeof sortJobGoalSchema>;

/** Live and persisted status of the background migration sort job (prototype #uc=prep, #uc=prep-fail). */
export const sortJobSchema = z.object({
  status: z.enum(['idle', 'running', 'ready', 'failed']),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  accountId: z.string().max(160).optional(),
  accountLabel: z.string().max(160).optional(),
  model: z.string().max(120).optional(),
  readUpto: z.number().int().min(0),
  readTotal: z.number().int().min(0),
  parallel: z.number().int().min(1),
  goals: z.array(sortJobGoalSchema).max(200),
  newestGoalId: z.string().max(120).optional(),
  recentTitles: z.array(z.string().max(200)).max(10),
  /** Real merge, finished-goal filing, and stale-workspace closing lines as they happen. */
  notes: z.array(z.string().max(300)).max(80),
  failure: sortFailureSchema.optional(),
});
export type SortJob = z.infer<typeof sortJobSchema>;

/** `GET /workspace/new-view/sort`: the stored review, live job progress, or what a new one would read. */
export const sortStateResponseSchema = z.object({
  proposal: migrationProposalSchema.nullable(),
  /** Live or settled background sort job state. */
  job: sortJobSchema.optional(),
  /** Items a new sort would read, and finished ones older than the window. */
  count: z.number().int().min(0),
  earlier: z.number().int().min(0),
  managers: z.number().int().min(0),
  /** Whether a model is there to ask, which account is preselected, and all candidate accounts. */
  ai: z.object({
    available: z.boolean(),
    reason: sortFallbackSchema.optional(),
    selectedAccountId: z.string().min(1).max(160).optional(),
    accounts: z.array(sortAccountSchema).max(60).optional(),
  }),
});
export type SortStateResponse = z.infer<typeof sortStateResponseSchema>;

export const proposeSortInputSchema = z.object({
  mode: z.enum(['ai', 'project']),
  accountId: z.string().min(1).max(160).optional(),
});
export type ProposeSortInput = z.infer<typeof proposeSortInputSchema>;

/** The user's edits: names and which goal each item is in. Every item must be in exactly one goal. */
export const saveSortInputSchema = z.object({
  goals: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        title: z.string().trim().min(1).max(160),
        itemIds: z.array(boundedId).max(5000),
      }),
    )
    .min(1)
    .max(200),
});
export type SaveSortInput = z.infer<typeof saveSortInputSchema>;

export const applySortInputSchema = z.object({
  /** The workspace the client just made for goals and items with `managerId: null` and their Earlier work. */
  newWorkspaceId: z.string().regex(/^[a-z0-9-]{1,64}$/).optional(),
});
export type ApplySortInput = z.infer<typeof applySortInputSchema>;

export const applySortResponseSchema = z.object({
  created: z.array(z.object({ managerId: z.string(), goalId: z.string(), title: z.string(), kind: goalKindSchema, tasks: z.number().int().min(0), routines: z.number().int().min(0) })),
  /** Items that could not be linked (the goal was full, or the task is gone). */
  skipped: z.number().int().min(0),
  /** Goals filed directly into Done because all their items were already finished (#uc=prep-tidy). */
  filedGoals: z.number().int().min(0).optional(),
  /** Stale workspaces closed because all their work finished in a past month (#uc=prep-tidy). */
  closedWorkspaces: z.number().int().min(0).optional(),
  /** Tasks created while the sort ran and placed into their best goal at Switch. */
  placedAfter: z.number().int().min(0).optional(),
});
export type ApplySortResponse = z.infer<typeof applySortResponseSchema>;

/** `DELETE /workspace/new-view/sort`: the review is dropped; a new sort starts from scratch. */
export const dropSortResponseSchema = z.object({ ok: z.literal(true) });
export type DropSortResponse = z.infer<typeof dropSortResponseSchema>;
