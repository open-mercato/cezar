import { z } from 'zod';

/**
 * For you history, the Timeline (spec 2026-12-18-for-you-history): what the user decided in For you
 * and what came of it, from one append-only log per workspace. Imports only zod: questions, goals
 * and managers import it.
 */
export const FOR_YOU_ACTION_KINDS = ['ask', 'approve', 'publish', 'nopost', 'try', 'restart', 'handback', 'reopen', 'keep'] as const;
export const forYouActionKindSchema = z.enum(FOR_YOU_ACTION_KINDS);
export type ForYouActionKind = z.infer<typeof forYouActionKindSchema>;

const id = z.string().min(1).max(200);

/** Sent by For you with an action, so the route can log it. Chat cards send none and log nothing. */
export const forYouActionContextSchema = z.object({
  itemKey: z.string().min(1).max(400),
  title: z.string().min(1).max(500),
  device: z.enum(['phone', 'desktop']).optional(),
  workspace: z.object({ id, name: z.string().max(200) }).optional(),
  goal: z.object({ id, title: z.string().max(500) }).optional(),
  sourceMessageId: id.optional(),
  task: z.object({ projectId: id, runId: id }).optional(),
});
export type ForYouActionContext = z.infer<typeof forYouActionContextSchema>;

const reviewCommentSchema = z.object({
  id: z.string().max(80).optional(),
  file: z.string().max(500).optional(),
  line: z.number().int().positive().optional(),
  body: z.string().max(8000),
});

/** The exact decision, as it went out. */
export const forYouDecisionSchema = z.object({
  /** `ask`: the question, its options and the answer sent (a chip's label or the user's own words). */
  question: z.string().max(2000).optional(),
  options: z.array(z.string().max(300)).max(20).optional(),
  chosen: z.string().max(300).optional(),
  text: z.string().max(20_000).optional(),
  /** `approve`. */
  decision: z.enum(['approve', 'reject', 'dismiss']).optional(),
  /** `try`. */
  verdict: z.enum(['good', 'not-yet']).optional(),
  note: z.string().max(1000).optional(),
  /** `publish`: what was posted, verbatim; `nopost` keeps the draft it did not post. */
  review: z.object({
    state: z.enum(['comment', 'approve', 'request-changes']).optional(),
    body: z.string().max(20_000).optional(),
    posted: z.array(reviewCommentSchema).max(50),
    skipped: z.array(reviewCommentSchema).max(50),
    prUrl: z.string().max(2048).optional(),
  }).optional(),
  /** `handback`. */
  need: z.enum(['fix-checks', 'resolve-conflicts', 'create-pr', 'failed', 'waiting']).optional(),
  /** The goal-chat message the action sent, when it sent one. */
  messageId: id.optional(),
});
export type ForYouDecision = z.infer<typeof forYouDecisionSchema>;

export const FOR_YOU_OUTCOME_TYPES = ['task', 'pr', 'merge', 'message', 'preview'] as const;
export const forYouOutcomeSchema = z.object({
  type: z.enum(FOR_YOU_OUTCOME_TYPES),
  /** A run id, `#<pr>` or a message id. */
  ref: z.string().max(400),
  state: z.string().max(40).optional(),
  label: z.string().max(300).optional(),
  task: z.object({ projectId: id, runId: id }).optional(),
});
export type ForYouOutcome = z.infer<typeof forYouOutcomeSchema>;

export const FOR_YOU_CLOSED_WHY = ['manager-read', 'task-moved', 'merged', 'kept', 'replaced'] as const;

/** One line of `for-you-actions.ndjson`. */
export const forYouActionLineSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('action'),
    id,
    at: z.string(),
    actor: z.literal('user'),
    device: z.enum(['phone', 'desktop']).optional(),
    itemKey: z.string().max(400),
    kind: forYouActionKindSchema,
    title: z.string().max(500),
    workspace: z.object({ id, name: z.string().max(200) }).optional(),
    goal: z.object({ id, title: z.string().max(500) }).optional(),
    source: z.object({ messageId: id }).optional(),
    task: z.object({ projectId: id, runId: id }).optional(),
    decision: forYouDecisionSchema,
    /** `reopen`, `keep` and a changed answer: the action they act on. */
    replaces: id.optional(),
  }),
  z.object({ type: z.literal('outcome'), actionId: id, at: z.string(), outcome: forYouOutcomeSchema }),
  z.object({ type: z.literal('closed'), actionId: id, at: z.string(), why: z.enum(FOR_YOU_CLOSED_WHY) }),
]);
export type ForYouActionLine = z.infer<typeof forYouActionLineSchema>;
export type ForYouActionRecord = Extract<ForYouActionLine, { type: 'action' }>;

/** What the user can still do about it, computed on read. */
export const forYouChangeSchema = z.object({
  changeable: z.boolean(),
  /** One line: "Until Juno reads it", "Merged", "Juno replied". */
  why: z.string().max(300),
  /** Changeable: Reopen puts it back in For you. Settled: the honest next step, in the chat. */
  next: z.enum(['reopen', 'keep', 'revert-request', 'follow-up']).optional(),
});
export type ForYouChange = z.infer<typeof forYouChangeSchema>;

export const forYouHistoryEntrySchema = z.object({
  id,
  at: z.string(),
  device: z.enum(['phone', 'desktop']).optional(),
  itemKey: z.string(),
  kind: forYouActionKindSchema,
  title: z.string(),
  workspace: z.object({ id: z.string(), name: z.string() }).optional(),
  goal: z.object({ id: z.string(), title: z.string() }).optional(),
  source: z.object({ messageId: z.string() }).optional(),
  task: z.object({ projectId: z.string(), runId: z.string() }).optional(),
  decision: forYouDecisionSchema,
  replaces: z.string().optional(),
  /** Oldest first. */
  outcomes: z.array(forYouOutcomeSchema.extend({ at: z.string() })),
  change: forYouChangeSchema,
  /** Reopened and not yet decided again: it sits in For you. */
  reopened: z.boolean().optional(),
  reopenedAt: z.string().optional(),
});
export type ForYouHistoryEntry = z.infer<typeof forYouHistoryEntrySchema>;

export const forYouHistoryQuerySchema = z.object({
  /** `<workspaceId>~<goalId>`. */
  goal: z.string().max(401).optional(),
  /** One workspace's entries (the phone's workspace stack); `-` is entries in none of the listed workspaces. */
  workspace: z.string().max(200).optional(),
  kind: forYouActionKindSchema.optional(),
  changeable: z.enum(['true']).optional(),
  /** `<at>|<id>` of the last entry already shown (a bare `<at>` still pages by time). */
  cursor: z.string().max(241).optional(),
});
export type ForYouHistoryQuery = z.infer<typeof forYouHistoryQuerySchema>;

export const forYouHistoryResponseSchema = z.object({
  /** Newest first; `reopen` and `keep` fold into the entry they act on. */
  entries: z.array(forYouHistoryEntrySchema),
  nextCursor: z.string().optional(),
  /** Across every filter but `changeable`, for the chip. */
  changeableCount: z.number().int().nonnegative(),
  /** Every workspace and goal with an entry, for the filters. */
  goals: z.array(z.object({ workspaceId: z.string(), goalId: z.string(), title: z.string() })),
});
export type ForYouHistoryResponse = z.infer<typeof forYouHistoryResponseSchema>;

export const forYouActionParamSchema = z.object({ actionId: id });

/** `POST /workspace/for-you/history/:actionId/reopen` and `…/keep`. */
export const forYouHistoryActionResponseSchema = z.object({
  actionId: z.string(),
  entry: forYouHistoryEntrySchema,
});
export type ForYouHistoryActionResponse = z.infer<typeof forYouHistoryActionResponseSchema>;

/** `POST /workspace/for-you/history/:actionId/change`: a reopened answer, answered again. */
export const forYouChangeAnswerInputSchema = z.object({
  text: z.string().trim().min(1).max(20_000),
  chosen: z.string().max(300).optional(),
  device: z.enum(['phone', 'desktop']).optional(),
});
export type ForYouChangeAnswerInput = z.infer<typeof forYouChangeAnswerInputSchema>;

/** The action routes' optional `actionId` (logged only when the request carried `forYou`). */
export const forYouActionIdSchema = z.object({ actionId: z.string().optional() });

/** One verb per entry: "Answered", "Merged", "Posted a review". */
export function forYouActionVerb(entry: Pick<ForYouHistoryEntry, 'kind' | 'decision' | 'replaces'>): string {
  const { decision } = entry;
  switch (entry.kind) {
    case 'ask': return entry.replaces ? 'Changed your answer' : decision.chosen ? `Answered “${decision.chosen}”` : 'Answered in your own words';
    case 'approve': return decision.decision === 'reject' ? 'Declined' : decision.decision === 'dismiss' ? 'Dismissed' : 'Approved';
    case 'publish': return `Posted a review${decision.review?.state === 'request-changes' ? ' · Request changes' : decision.review?.state === 'approve' ? ' · Approve' : ''}`;
    case 'nopost': return 'Did not post the review';
    case 'try': return decision.verdict === 'good' ? 'Tried it · Looks good' : 'Tried it · Not yet';
    case 'restart': return 'Asked for a preview restart';
    case 'handback': return 'Handed it to the manager';
    case 'reopen': return 'Reopened';
    case 'keep': return 'Kept';
  }
}
