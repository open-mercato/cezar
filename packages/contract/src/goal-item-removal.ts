import { z } from 'zod';

// Derived task rows include the two 200-character ids plus "task:" and "/".
export const goalItemRemovalIdSchema = z.string().min(1).max(406);
const idSchema = z.uuid();
const taskSchema = z.object({ projectId: z.string().min(1).max(200), runId: z.string().min(1).max(200) });

/** Stored on the server-authored goal-chat message. Chat intake cannot set this field. */
export const goalItemRemovalSchema = z.object({
  itemId: goalItemRemovalIdSchema,
  title: z.string().min(1),
  kind: z.enum(['saved', 'gap', 'pr', 'task']),
  done: z.boolean(),
  tasks: z.array(taskSchema).max(2000),
  attemptId: idSchema,
  status: z.enum(['pending', 'failed', 'completed']),
});
export type GoalItemRemoval = z.infer<typeof goalItemRemovalSchema>;

export const goalItemRemovalMailboxSchema = goalItemRemovalSchema.extend({
  workspaceId: z.string(),
  goalId: z.string(),
  wakePid: z.number().int().positive(),
});

export const goalItemRemovalRequestInputSchema = z.strictObject({ retry: idSchema.optional() });
export const goalItemRemovalRequestResponseSchema = z.object({ request: goalItemRemovalSchema });
export type GoalItemRemovalRequestResponse = z.infer<typeof goalItemRemovalRequestResponseSchema>;

export const goalItemRemovalCompleteInputSchema = z.strictObject({ requestId: idSchema });
export const goalItemRemovalCompleteResponseSchema = z.object({ ok: z.literal(true) });
export type GoalItemRemovalCompleteResponse = z.infer<typeof goalItemRemovalCompleteResponseSchema>;
