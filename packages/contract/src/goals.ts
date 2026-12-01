import { z } from 'zod';
import {
  managerMemoryKeySchema,
  managerMessageSchema,
  mergeProposalsModeSchema,
  workspaceAutonomySchema,
  workspaceNotifyModeSchema,
} from './managers.ts';
import { runStatusSchema } from './runs.ts';
import { taskStateSchema } from './task-state.ts';

/**
 * Goals per workspace (manager): persistent goals with their own chat, memory, settings, and
 * links to existing tasks and routines (manager jobs and project automations).
 */

export const goalIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
const managerIdParam = z.string().regex(/^[a-z0-9-]{1,64}$/);
const boundedId = z.string().min(1).max(200);

export const goalKindSchema = z.enum(['once', 'ongoing']);
export type GoalKind = z.infer<typeof goalKindSchema>;

export const goalStatusSchema = z.enum(['active', 'paused', 'done']);
export type GoalStatus = z.infer<typeof goalStatusSchema>;

/** `inherit` (or omitted) follows the workspace's own setting. */
export const goalMergeProposalsSettingSchema = z.union([z.literal('inherit'), mergeProposalsModeSchema]);
export type GoalMergeProposalsSetting = z.infer<typeof goalMergeProposalsSettingSchema>;

export const goalAutonomySettingSchema = z.union([z.literal('inherit'), workspaceAutonomySchema]);
export type GoalAutonomySetting = z.infer<typeof goalAutonomySettingSchema>;

export const goalNotifyModeSettingSchema = z.union([z.literal('inherit'), workspaceNotifyModeSchema]);
export type GoalNotifyModeSetting = z.infer<typeof goalNotifyModeSettingSchema>;

export const goalSettingsSchema = z.object({
  mergeProposals: goalMergeProposalsSettingSchema.optional(),
  autonomy: goalAutonomySettingSchema.optional(),
  notifyMode: goalNotifyModeSettingSchema.optional(),
});
export type GoalSettings = z.infer<typeof goalSettingsSchema>;

/** Link from an existing task (`projectId`/`runId`) to a goal. */
export const goalTaskRefSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
  linkedAt: z.string(),
});
export type GoalTaskRef = z.infer<typeof goalTaskRefSchema>;

/** Link from an existing manager job or project automation to a goal. */
export const goalRoutineRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manager-job'),
    jobId: z.string().min(1).max(64),
    /** True when the routine was enabled and got paused because its goal was paused or marked done. */
    pausedWithGoal: z.boolean().optional(),
    linkedAt: z.string(),
  }),
  z.object({
    kind: z.literal('automation'),
    projectId: boundedId,
    automationId: boundedId,
    pausedWithGoal: z.boolean().optional(),
    linkedAt: z.string(),
  }),
]);
export type GoalRoutineRef = z.infer<typeof goalRoutineRefSchema>;

/** Stable composite routine id used across routine read model and unlink routes. */
export function routineIdOf(ref: { kind: 'manager-job'; jobId: string } | { kind: 'automation'; projectId: string; automationId: string }): string {
  return ref.kind === 'manager-job' ? `job:${ref.jobId}` : `automation:${ref.projectId}:${ref.automationId}`;
}

export const goalSchema = z.object({
  id: goalIdSchema,
  managerId: managerIdParam,
  title: z.string().trim().min(1).max(160),
  purpose: z.string().trim().max(2000).optional(),
  kind: goalKindSchema,
  status: goalStatusSchema,
  doneAt: z.string().optional(),
  pausedAt: z.string().optional(),
  /** Project ids this goal scopes to; empty/absent inherits all projects connected to the workspace. */
  projects: z.array(boundedId).max(200).optional(),
  settings: goalSettingsSchema.optional(),
  taskRefs: z.array(goalTaskRefSchema).max(2000),
  routineRefs: z.array(goalRoutineRefSchema).max(500),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Goal = z.infer<typeof goalSchema>;

/** A goal plus derived counts and effective settings for lists and headers. */
export const goalSummarySchema = goalSchema.extend({
  taskCount: z.number().int().min(0),
  activeTaskCount: z.number().int().min(0),
  waitingTaskCount: z.number().int().min(0),
  routineCount: z.number().int().min(0),
  memoryCount: z.number().int().min(0),
  effectiveMergeProposals: mergeProposalsModeSchema,
});
export type GoalSummary = z.infer<typeof goalSummarySchema>;

/** A task linked to a goal, resolved with the shared 7-state `taskState`. */
export const goalTaskEntrySchema = z.object({
  projectId: z.string(),
  runId: z.string(),
  linkedAt: z.string(),
  title: z.string(),
  status: runStatusSchema,
  taskState: taskStateSchema,
  workflow: z.string(),
  branch: z.string().optional(),
  prNumber: z.number().int().positive().optional(),
  prUrl: z.string().optional(),
  lastActivityAt: z.string(),
  createdAt: z.string(),
  finishedAt: z.string().optional(),
  idleClosedAt: z.string().optional(),
  awaitingAnswerSince: z.string().optional(),
  costUsd: z.number().optional(),
});
export type GoalTaskEntry = z.infer<typeof goalTaskEntrySchema>;

// ---- route params & inputs -----------------------------------------------------------------

export const goalParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
});

export const goalMemoryParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  key: managerMemoryKeySchema,
});

export const goalTaskLinkParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  projectId: boundedId,
  runId: boundedId,
});

export const goalRoutineLinkParamSchema = z.object({
  id: managerIdParam,
  goalId: goalIdSchema,
  routineId: z.string().min(1).max(500),
});

export const createGoalInputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  purpose: z.string().trim().max(2000).optional(),
  kind: goalKindSchema.optional(),
  projects: z.array(boundedId).max(200).optional(),
  settings: goalSettingsSchema.optional(),
});
export type CreateGoalInput = z.infer<typeof createGoalInputSchema>;

export const updateGoalInputSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  purpose: z.string().trim().max(2000).nullable().optional(),
  kind: goalKindSchema.optional(),
  projects: z.array(boundedId).max(200).nullable().optional(),
  settings: goalSettingsSchema.optional(),
});
export type UpdateGoalInput = z.infer<typeof updateGoalInputSchema>;

export const resumeGoalInputSchema = z.object({
  /** When true, re-enables linked routines that were paused with this goal. */
  resumeRoutines: z.boolean().optional(),
});
export type ResumeGoalInput = z.infer<typeof resumeGoalInputSchema>;

export const linkGoalTaskInputSchema = z.object({
  projectId: boundedId,
  runId: boundedId,
});
export type LinkGoalTaskInput = z.infer<typeof linkGoalTaskInputSchema>;

export const linkGoalRoutineInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manager-job'),
    jobId: z.string().min(1).max(64),
  }),
  z.object({
    kind: z.literal('automation'),
    projectId: boundedId,
    automationId: boundedId,
  }),
]);
export type LinkGoalRoutineInput = z.infer<typeof linkGoalRoutineInputSchema>;

export const sendGoalMessageInputSchema = z.object({
  text: z.string().trim().min(1).max(100_000),
});
export type SendGoalMessageInput = z.infer<typeof sendGoalMessageInputSchema>;

// ---- responses -----------------------------------------------------------------------------

export const goalListResponseSchema = z.object({
  goals: z.array(goalSummarySchema),
});
export type GoalListResponse = z.infer<typeof goalListResponseSchema>;

export const goalResponseSchema = z.object({
  goal: goalSummarySchema,
});
export type GoalResponse = z.infer<typeof goalResponseSchema>;

export const goalLifecycleResponseSchema = z.object({
  goal: goalSummarySchema,
  pausedRoutineIds: z.array(z.string()),
  resumedRoutineIds: z.array(z.string()).optional(),
});
export type GoalLifecycleResponse = z.infer<typeof goalLifecycleResponseSchema>;

export const goalMessageResponseSchema = z.object({
  message: managerMessageSchema,
});
export type GoalMessageResponse = z.infer<typeof goalMessageResponseSchema>;
