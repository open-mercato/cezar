import { z } from 'zod';

/** New View attention inputs from one goal’s linked work and its own conversation. */
export const goalAttentionSchema = z.object({
  unread: z.boolean(),
  tasks: z.array(z.object({
    projectId: z.string(),
    runId: z.string(),
    failure: z.enum(['failed', 'worktree']).optional(),
    routineQuestionId: z.string().nullable().optional(),
  })),
  pullRequests: z.array(z.object({ projectId: z.string(), number: z.number().int().positive(), url: z.string() })),
  decisions: z.array(z.object({
    messageId: z.string(),
    kind: z.enum(['question', 'approval']),
    title: z.string(),
  })),
});
