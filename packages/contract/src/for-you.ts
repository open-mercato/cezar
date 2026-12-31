import { z } from 'zod';

import { attentionItemSchema } from './attention.ts';
import { forYouActionContextSchema } from './for-you-history.ts';
import { goalHandedBackSchema, goalPreviewReadySchema, goalTryItSchema } from './goals.ts';

/**
 * For you, Next up (spec 2026-12-18-for-you-next-up): one ranked list of what only the user can do,
 * built on the server from the attention list and the goals' branches. The phone shows the first as
 * a focus card and the rest as Up next.
 */
export const FOR_YOU_KINDS = ['approve', 'ask', 'publish', 'wait', 'try', 'restart', 'failed', 'branch'] as const;
export const forYouKindSchema = z.enum(FOR_YOU_KINDS);
export type ForYouKind = z.infer<typeof forYouKindSchema>;

/** The order For you asks in: what unblocks the most work first; oldest first within a kind. */
export const FOR_YOU_RANK: Record<ForYouKind, number> = { approve: 0, ask: 1, publish: 2, wait: 3, try: 4, restart: 5, failed: 6, branch: 7 };

/** What "Let the manager handle it" hands back. */
export const forYouHandBackNeedSchema = goalHandedBackSchema.shape.need;
export type ForYouHandBackNeed = z.infer<typeof forYouHandBackNeedSchema>;

export const forYouItemSchema = z.object({
  /** Stable while the ask is the same: the attention key, or `try|restart|branch:<workspace>/<goal>/<project>/<run>`. */
  key: z.string(),
  kind: forYouKindSchema,
  title: z.string(),
  detail: z.string().optional(),
  /** When it started waiting on the user. */
  since: z.string(),
  workspace: z.object({ id: z.string(), name: z.string() }).optional(),
  goal: z.object({ id: z.string(), title: z.string() }).optional(),
  /** The goal-chat message it came from: the card's own message, else the one whose turn started the task. */
  source: z.object({ messageId: z.string() }).optional(),
  task: z.object({
    projectId: z.string(),
    runId: z.string(),
    branch: z.string().optional(),
    prNumber: z.number().int().positive().optional(),
    prUrl: z.string().optional(),
  }).optional(),
  /** `approve`, `ask`, `publish`, `wait`, `failed`: the attention item it answers. */
  attention: attentionItemSchema.optional(),
  /** `branch`: what the branch needs. */
  branchNeed: z.enum(['fix-checks', 'resolve-conflicts', 'create-pr']).optional(),
  tryIt: goalTryItSchema.optional(),
  previewReady: goalPreviewReadySchema.optional(),
  /** Set when the goal's manager can take it over (`POST /workspace/for-you/hand-back`). */
  handBack: forYouHandBackNeedSchema.optional(),
  /** Put back from the history (spec 2026-12-18-for-you-history): the action it reopens. */
  reopenedFrom: z.object({ actionId: z.string(), at: z.string(), what: z.string(), reopenedAt: z.string() }).optional(),
  /** A reopened `ask`: the options it had, answered again through the history's change route. */
  options: z.array(z.string()).optional(),
  /** A reopened `ask`: what its question said below `---`; `title` is the question alone. */
  questionDetails: z.string().optional(),
});
export type ForYouItem = z.infer<typeof forYouItemSchema>;

export const forYouQuerySchema = z.object({
  /** The briefing's start: the user's last visit. Defaults to the start of the server's day. */
  since: z.string().max(40).optional(),
});
export type ForYouQuery = z.infer<typeof forYouQuerySchema>;

const forYouBriefingSchema = z.object({
  since: z.string(),
  merged: z.array(z.object({ projectId: z.string(), number: z.number().int().positive(), title: z.string() })),
  goalsDone: z.number().int().nonnegative(),
  goalsMoving: z.number().int().nonnegative(),
});

export const forYouResponseSchema = z.object({
  /** Ranked: `FOR_YOU_RANK`, then oldest first. */
  items: z.array(forYouItemSchema),
  /** Work going on without the user: tasks running or queued, failures and hand-backs the managers have. */
  moving: z.object({ running: z.number().int().nonnegative(), retrying: z.number().int().nonnegative() }),
  /** The one-line header, from the same data: no model turn. */
  briefing: forYouBriefingSchema,
  /** The history's door: what the user did today, and how much of it can still change. */
  history: z.object({ today: z.number().int().nonnegative(), changeable: z.number().int().nonnegative() }),
  /** Every workspace in the managers' order, with its own briefing and quiet-line counts: the phone's workspace stack. */
  workspaces: z.array(z.object({
    id: z.string(),
    name: z.string(),
    briefing: forYouBriefingSchema,
    running: z.number().int().nonnegative(),
    retrying: z.number().int().nonnegative(),
    today: z.number().int().nonnegative(),
  })),
});
export type ForYouResponse = z.infer<typeof forYouResponseSchema>;
export type ForYouWorkspace = ForYouResponse['workspaces'][number];

/** `POST /workspace/for-you/hand-back` (user only): the goal's manager takes this one. */
export const forYouHandBackInputSchema = z.object({
  workspaceId: z.string().min(1).max(200),
  goalId: z.string().min(1).max(200),
  projectId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200),
  need: forYouHandBackNeedSchema,
  forYou: forYouActionContextSchema.optional(),
});
export type ForYouHandBackInput = z.infer<typeof forYouHandBackInputSchema>;

export const forYouHandBackResponseSchema = z.object({
  handedBack: goalHandedBackSchema,
  /** The goal-chat message that asked the manager, when it was sent. */
  messageId: z.string().optional(),
  actionId: z.string().optional(),
});
export type ForYouHandBackResponse = z.infer<typeof forYouHandBackResponseSchema>;

/** `POST …/goals/:goalId/tasks/:projectId/:runId/preview-restart` (user only). */
export const goalPreviewRestartInputSchema = z.object({ forYou: forYouActionContextSchema.optional() });
export type GoalPreviewRestartInput = z.infer<typeof goalPreviewRestartInputSchema>;
export const goalPreviewRestartResponseSchema = z.object({
  previewReady: goalPreviewReadySchema,
  messageId: z.string().optional(),
  actionId: z.string().optional(),
});
export type GoalPreviewRestartResponse = z.infer<typeof goalPreviewRestartResponseSchema>;

/** The briefing header's words: "Since 09:12 · #409 merged · 4 goals moving". */
export function forYouBriefingLine(briefing: ForYouResponse['briefing'], clock: string): string {
  const merged = briefing.merged.length === 1 ? `#${briefing.merged[0]!.number} merged`
    : briefing.merged.length > 1 ? `${briefing.merged.length} PRs merged` : '';
  const done = briefing.goalsDone ? `${briefing.goalsDone} ${briefing.goalsDone === 1 ? 'goal' : 'goals'} done` : '';
  const moving = briefing.goalsMoving ? `${briefing.goalsMoving} ${briefing.goalsMoving === 1 ? 'goal' : 'goals'} moving` : '';
  return [`Since ${clock}`, merged, done, moving].filter(Boolean).join(' · ');
}
