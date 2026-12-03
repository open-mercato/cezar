import { z } from 'zod';
import { goalKindSchema, linkGoalRoutineInputSchema } from './goals.ts';
import { managerIdParamSchema } from './managers.ts';
import { taskStateSchema } from './task-state.ts';

/**
 * First visit of the new view (spec 2026-11-26-manager-workspace, F7): what cezar found, the goals
 * it suggests from it, and the one reversible step that creates them. Managers already ARE
 * workspaces and their jobs and the projects' automations already read as routines; the step only
 * adds goals and goal links, so Classic shows exactly what it showed before.
 */

const boundedId = z.string().min(1).max(200);

/** Why open tasks were grouped together; the review says it in one line. */
export const setupGroupReasonSchema = z.enum(['chat', 'tag', 'pr', 'title', 'open', 'routine']);
export type SetupGroupReason = z.infer<typeof setupGroupReasonSchema>;

export const setupTaskSchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  title: z.string(),
  taskState: taskStateSchema,
  prNumber: z.number().int().positive().optional(),
});
export type SetupTask = z.infer<typeof setupTaskSchema>;

export const setupRoutineSchema = z.object({
  /** `routineIdOf` of the job or automation. */
  routineId: z.string(),
  name: z.string(),
  /** One line on when it runs, e.g. "Every day at 02:00". */
  when: z.string(),
  link: linkGoalRoutineInputSchema,
});
export type SetupRoutine = z.infer<typeof setupRoutineSchema>;

export const setupSuggestionSchema = z.object({
  /** Stable across plans (e.g. `tag:frontend`, `pr:storefront/2318`), so applying twice reuses the goal. */
  key: z.string().min(1).max(300),
  title: z.string().min(1).max(160),
  purpose: z.string().max(2000).optional(),
  kind: goalKindSchema,
  reason: setupGroupReasonSchema,
  /** One line, e.g. "Started from your message “Make checkout faster”". */
  why: z.string(),
  tasks: z.array(setupTaskSchema),
  routines: z.array(setupRoutineSchema),
});
export type SetupSuggestion = z.infer<typeof setupSuggestionSchema>;

export const setupWorkspaceSchema = z.object({
  /** The manager this workspace is; `null` for the one "All projects" workspace cezar would create. */
  managerId: z.string().nullable(),
  name: z.string(),
  /** Project ids, or `all`. */
  projects: z.union([z.literal('all'), z.array(z.string())]),
  memoryCount: z.number().int().min(0),
  goalCount: z.number().int().min(0),
  suggestions: z.array(setupSuggestionSchema),
  /** Routines that stay with the workspace itself (no goal suggested for them). */
  workspaceRoutines: z.array(setupRoutineSchema),
});
export type SetupWorkspace = z.infer<typeof setupWorkspaceSchema>;

export const setupStatusSchema = z.enum([
  /** Nothing here yet: the first-run screen. */
  'new',
  /** Existing data, never reviewed: the first-visit review. */
  'pending',
  /** Existing data with nothing to group (every open task and routine already has a goal). */
  'nothing',
  'applied',
  /** The first run started a workspace from nothing: the review is not offered (`/w/setup` still can). */
  'fresh',
]);
export type SetupStatus = z.infer<typeof setupStatusSchema>;

export const setupPlanResponseSchema = z.object({
  status: setupStatusSchema,
  at: z.string().optional(),
  found: z.object({
    projects: z.array(z.object({ id: z.string(), name: z.string(), tasks: z.number().int().min(0) })),
    tasks: z.number().int().min(0),
    openTasks: z.number().int().min(0),
    automations: z.number().int().min(0),
    managers: z.number().int().min(0),
    jobs: z.number().int().min(0),
  }),
  workspaces: z.array(setupWorkspaceSchema),
  /** Goals the last apply created that still exist; undo removes exactly these. */
  created: z.array(z.object({ managerId: z.string(), goalId: z.string(), key: z.string(), title: z.string().optional() })),
  /** Finished goals filed as done and quiet workspaces closed during Switch (#uc=prep-tidy). */
  tidy: z.object({ filedGoals: z.number().int().min(0), closedWorkspaces: z.number().int().min(0) }).optional(),
});
export type SetupPlanResponse = z.infer<typeof setupPlanResponseSchema>;

export const applySetupGoalSchema = z.object({
  key: z.string().min(1).max(300),
  title: z.string().trim().min(1).max(160),
  purpose: z.string().trim().max(2000).optional(),
  kind: goalKindSchema,
  tasks: z.array(z.object({ projectId: boundedId, runId: boundedId })).max(2000),
  routines: z.array(linkGoalRoutineInputSchema).max(500),
});
export type ApplySetupGoal = z.infer<typeof applySetupGoalSchema>;

export const applySetupInputSchema = z.object({
  workspaces: z
    .array(
      z.object({
        managerId: z.string().regex(/^[a-z0-9-]{1,64}$/),
        goals: z.array(applySetupGoalSchema).max(200),
      }),
    )
    .max(100),
});
export type ApplySetupInput = z.infer<typeof applySetupInputSchema>;

export const setupResultResponseSchema = z.object({
  status: setupStatusSchema,
  created: z.array(z.object({ managerId: z.string(), goalId: z.string(), key: z.string() })),
  /** Goals an earlier apply had made that this one reused instead of duplicating. */
  reused: z.number().int().min(0),
  /** Goals undo removed. */
  removed: z.number().int().min(0),
  /** Goals undo kept because they were worked in after apply (chat or memory); they are the user's now. */
  kept: z.number().int().min(0),
  /** Tasks and routines apply left alone: already in a goal setup did not make, or the goal was full. */
  skipped: z.number().int().min(0),
});
export type SetupResultResponse = z.infer<typeof setupResultResponseSchema>;

/** A first-run workspace may complete setup only while it is the sole workspace. */
export const setupFreshQuerySchema = z.object({
  managerId: managerIdParamSchema.shape.id.optional(),
});

/** `GET /workspace/new-view/setup/branches/:projectId` — the first run's branch select. */
export const setupBranchesParamSchema = z.object({ projectId: boundedId });
export const setupBranchesResponseSchema = z.object({
  /** The branch checked out now; the select's default. Absent on a detached HEAD or an unreadable repo. */
  head: z.string().optional(),
  /** Local branches, HEAD first. Empty when git could not answer. */
  branches: z.array(z.string()),
});
export type SetupBranchesResponse = z.infer<typeof setupBranchesResponseSchema>;
