import { z } from 'zod';

import { ARTIFACT_PATH_RE } from './artifacts.ts';
import { forYouActionContextSchema } from './for-you-history.ts';

/**
 * The Questions inbox (spec `.ai/specs/2026-11-17-questions-inbox.md`): every open question from
 * managers (`CEZ:ASK` decision cards) and tasks (ask cards) in one list, with the reason each one
 * closed. Managers and tasks both describe their questions with these shapes.
 */

/** What a card says it is about. A declared PR/issue/task that reaches a final state expires the card;
 *  `{ task, ask }` names a task's own question, so a manager's relayed copy and the original are one. */
export const questionAboutRefSchema = z.union([
  z.strictObject({ pr: z.number().int().positive() }),
  z.strictObject({ issue: z.number().int().positive() }),
  z.strictObject({
    /** `<projectId>/<runId>`. */
    task: z.string().min(3).max(300),
    /** The task's question: its card `id`, else its `requestId`. */
    ask: z.string().min(1).max(200).optional(),
  }),
]);
export type QuestionAboutRef = z.infer<typeof questionAboutRefSchema>;
export const QUESTION_ABOUT_MAX = 5;
export const questionAboutSchema = z.array(questionAboutRefSchema).min(1).max(QUESTION_ABOUT_MAX);
export type QuestionAbout = z.infer<typeof questionAboutSchema>;

/**
 * The task asset a card asks about (design `question-card-asset-link.html`, Variant A): a file in
 * that task's Assets, so the card can show it beside the options. `task` (`<projectId>/<runId>`)
 * defaults to the task that asked; a manager relaying a task's question fills it in.
 */
export const QUESTION_ASSETS_MAX = 3;
export const questionAssetSchema = z.strictObject({
  file: z.string().regex(ARTIFACT_PATH_RE),
  task: z.string().min(3).max(300).regex(/^[^/\s]+\/[^/\s]+$/).optional(),
  label: z.string().min(1).max(40).optional(),
});
export type QuestionAsset = z.infer<typeof questionAssetSchema>;
export const questionAssetsSchema = z.array(questionAssetSchema).min(1).max(QUESTION_ASSETS_MAX);
/** An option's place in its question's asset: an element id (`variant-a`). */
export const questionAssetViewSchema = z.string().min(1).max(80).regex(/^[A-Za-z][A-Za-z0-9_.:-]*$/);

/** A card's stable name: asking again with it replaces the older card, `CEZ:ASK-CLOSE <id>` withdraws it. */
export const questionCardIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export const questionCloseReasonSchema = z.enum(['answered', 'dismissed', 'replaced', 'retracted', 'expired', 'ended', 'pr-ended']);
export type QuestionCloseReason = z.infer<typeof questionCloseReasonSchema>;

export const questionClosedSchema = z.object({
  reason: questionCloseReasonSchema,
  at: z.string(),
  /** One line for the Closed row: the agent's reason, "PR #2891 merged", how the task ended. */
  detail: z.string().max(300).optional(),
  /** This review expired after the forge confirmed that the PR head changed. */
  prHeadMoved: z.literal(true).optional(),
  /** The newer card's id in the same chat or run (`replaced`). */
  replacedBy: z.string().optional(),
  /** Exact task request that replaced this ask, even when both share a stable card id. */
  replacedByRequestId: z.string().optional(),
  /** The answer, when `answered`. */
  answer: z.string().max(4000).optional(),
  /** Answered on the linked copy: `task:<projectId>/<runId>` or `manager:<managerId>`. */
  answeredIn: z.string().optional(),
});
export type QuestionClosed = z.infer<typeof questionClosedSchema>;

/** Suspected out of date. The card stays open and still counts; the agent is asked to confirm. */
export const questionStaleReasonSchema = z.enum(['replied-in-chat', 'task-moved-on', 'new-commits', 'manager-acted', 'mentioned-work-ended', 'partly-reasked']);
export type QuestionStaleReason = z.infer<typeof questionStaleReasonSchema>;
export const questionStaleSchema = z.object({
  why: questionStaleReasonSchema,
  /** The note's text, e.g. "you replied 4m after it was asked". */
  detail: z.string().max(300),
  since: z.string(),
});
export type QuestionStale = z.infer<typeof questionStaleSchema>;

/**
 * What a question that PUBLISHES something would publish (a GitHub review and its inline comments,
 * a comment, a PR body, a release note), shown in the card before the user picks. Optional: a card
 * without it renders as before. The `Post items:` line carries the kept subset and, for a review,
 * whether to include a body.
 */
export const QUESTION_PREVIEW_ITEMS_MAX = 50;
export const questionPreviewItemIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
const previewUrlSchema = z.string().max(2000).regex(/^https?:\/\/\S+$/);

export const questionPreviewItemSchema = z.object({
  /** Stable name in the `Post items:` answer line; absent = its 1-based position. */
  id: questionPreviewItemIdSchema.optional(),
  file: z.string().min(1).max(500).optional(),
  line: z.number().int().positive().optional(),
  /** GitHub diff coordinates. Older drafts specify only a file and line. */
  side: z.enum(['LEFT', 'RIGHT']).optional(),
  /** The exact text that would be posted. */
  body: z.string().min(1).max(8000),
  /** The diff hunk the comment sits on, shown collapsed. */
  hunk: z.string().max(8000).optional(),
  /** The review's own label (`critical`, `important`, `nit`, …). */
  severity: z.string().min(1).max(24).optional(),
  /** Why the reviewer suggested the comment. This is separate from the text to post. */
  why: z.string().min(1).max(2000).optional(),
});
export type QuestionPreviewItem = z.infer<typeof questionPreviewItemSchema>;

export const questionPreviewKindSchema = z.enum(['review', 'comment', 'pr-body', 'release-note', 'other']);
export const questionReviewStateSchema = z.enum(['comment', 'approve', 'request-changes']);
export type QuestionReviewState = z.infer<typeof questionReviewStateSchema>;

const reviewPublishBase = {
  action: questionReviewStateSchema,
  prNumber: z.number().int().positive(),
  prUrl: previewUrlSchema.optional(),
  commentCount: z.number().int().min(0).max(QUESTION_PREVIEW_ITEMS_MAX),
  includesBody: z.boolean().optional(),
  report: z.string().max(300).optional(),
  projectId: z.string().min(1).max(128).optional(),
  /** A reviewer found by the server, independent of the card's task-question link. */
  reviewer: z.string().max(300).optional(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/i).optional(),
  /** Bound to the live head at approval because the saved draft had no reviewed commit. */
  liveHead: z.literal(true).optional(),
  /** One identifier per delivery attempt. Stale Retry clicks and late results use this same fence. */
  attemptId: z.uuid(),
  startedAt: z.string(),
  taskQuestionKey: z.string().max(400).optional(),
  workspace: z.literal(true).optional(),
  publication: z.literal('pr-comment').optional(),
};

const reviewThreadResultIds = z.array(z.string().max(128)).max(60);
export const reviewPublishThreadsSchema = z.object({
  resolved: reviewThreadResultIds,
  unconfirmed: reviewThreadResultIds,
});
export type ReviewPublishThreads = z.infer<typeof reviewPublishThreadsSchema>;
export const reviewPublishFailureSchema = z.enum(['closed', 'merged', 'moved', 'transient', 'unverified', 'refused', 'ambiguous']);
export type ReviewPublishFailure = z.infer<typeof reviewPublishFailureSchema>;

export const reviewPublishReceiptSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('discarded'),
    prNumber: z.number().int().positive().optional(),
    prUrl: previewUrlSchema.optional(),
    workspace: z.literal(true).optional(),
    report: z.string().max(300).optional(),
    attemptId: z.uuid().optional(),
    taskQuestionKey: z.string().max(400).optional(),
    taskQuestionSettled: z.literal(true).optional(),
  }),
  z.object({ ...reviewPublishBase, status: z.literal('posting') }),
  z.object({ ...reviewPublishBase, status: z.literal('redone'), newHeadSha: z.string().regex(/^[a-f0-9]{40}$/i) }),
  z.object({
    ...reviewPublishBase,
    status: z.literal('posted'),
    reviewUrl: previewUrlSchema,
    /** Verified by reading this exact review back from the forge. Absent on older receipts. */
    submittedAt: z.iso.datetime({ offset: true }).optional(),
    /** Settlement of the exact linked question is independent of forge publication. */
    taskQuestionSettled: z.literal(true).optional(),
    threads: reviewPublishThreadsSchema.optional(),
  }),
  z.object({
    ...reviewPublishBase,
    status: z.literal('failed'),
    error: z.string().max(600),
    /** A forge response named this review before a later step failed. Readback only. */
    forgeReviewId: z.number().int().positive().optional(),
    forgeCommentId: z.number().int().positive().optional(),
    failure: reviewPublishFailureSchema.optional(),
    redoHeadSha: z.string().regex(/^[a-f0-9]{40}$/i).optional(),
    canPostComment: z.literal(true).optional(),
    /** Selected inline comments (`file:line`) the PR diff no longer resolves. Nothing was posted. */
    staleComments: z.array(z.string().max(520)).max(QUESTION_PREVIEW_ITEMS_MAX).optional(),
    /** The PR head moved past the reviewed commit. */
    headMoved: z.literal(true).optional(),
    /** GitHub refused the review (422) without naming the comment: each of `staleComments` is only a suspect. */
    staleUnsure: z.literal(true).optional(),
    /** Revise is running: this review task re-reviews the diff since the reviewed head; its new preview replaces the card (item-c419f8). */
    revising: z.object({
      task: z.string().min(3).max(300),
      since: z.string(),
      headSha: z.string().regex(/^[a-f0-9]{40}$/i),
      started: z.literal(true).optional(),
    }).optional(),
    /** The last Revise failed; the card offers it again. */
    revisionError: z.string().max(600).optional(),
    /** True only when it is safe to show the draft for a new explicit approval. */
    retryable: z.boolean(),
  }),
]);
export type ReviewPublishReceipt = z.infer<typeof reviewPublishReceiptSchema>;

/** The failed receipt's text when selected comments no longer match the PR diff (PR #2818). */
export function staleCommentsMessage(stale: readonly string[], headMoved: boolean): string {
  const count = stale.length === 1 ? 'A selected comment no longer matches' : `${stale.length} selected comments no longer match`;
  return `${count} the pull request diff: ${stale.join(', ')}.${headMoved ? ' The pull request changed since this review.' : ''} Nothing was posted.`;
}

export const REVIEW_DISCARD_ANSWER = 'Don’t post. Publish nothing; keep the drafts local.';
export const REVIEW_DRAFT_EDITS_PREFIX = 'Review draft edits: ';
const reviewDraftEditsSchema = z.array(z.strictObject({
  id: questionPreviewItemIdSchema,
  body: z.string().max(8000).refine((body) => Boolean(body.trim())),
})).max(QUESTION_PREVIEW_ITEMS_MAX);

export function parseReviewDraftEdits(answer: string) {
  const lines = answer.split('\n').filter((line) => /^[\t ]*Review draft edits[\t ]*:/.test(line));
  if (lines.length === 0) return [];
  const [line] = lines;
  if (lines.length !== 1 || !line?.startsWith(REVIEW_DRAFT_EDITS_PREFIX)) return null;
  try {
    return reviewDraftEditsSchema.parse(JSON.parse(line.slice(REVIEW_DRAFT_EDITS_PREFIX.length)));
  } catch {
    return null;
  }
}


/** Match the explicit review controls. Revisions and free-form replies keep their normal path. */
export function reviewPublishChoice(answer: string) {
  const first = answer.split('\n', 1)[0] ?? '';
  if (first.endsWith(`: ${REVIEW_DISCARD_ANSWER}`)) {
    return answer === first ? { action: 'discard' as const } : undefined;
  }
  if (!first.endsWith(': Post selected') || answer.split('\n').filter((line) => line.startsWith(PREVIEW_KEPT_PREFIX)).length !== 1) return undefined;
  const selection = parsePreviewKept(answer);
  return selection?.state ? { action: selection.state, selection } : undefined;
}

export const questionPreviewSchema = z.object({
  kind: questionPreviewKindSchema.optional(),
  /** One line: what the review found. */
  summary: z.string().min(1).max(500).optional(),
  /** The recommended review state and why. */
  recommendation: z.object({
    state: questionReviewStateSchema.optional(),
    reason: z.string().min(1).max(800),
  }).optional(),
  /** Content published as a whole (a review's top comment, a PR body, a release note), verbatim. */
  body: z.string().min(1).max(20_000).optional(),
  items: z.array(questionPreviewItemSchema).max(QUESTION_PREVIEW_ITEMS_MAX).refine(
    (items) => new Set(items.map((item, index) => item.id ?? String(index + 1))).size === items.length,
    { message: 'item ids must be unique' },
  ).optional(),
  /** Items recovered from stored review output need their selection mapped back to those drafts. */
  recoveredItems: z.literal(true).optional(),
  /** The pull request the content goes to; the card links its diff. */
  prUrl: previewUrlSchema.optional(),
  /** Reviewed commit shown with this draft, when the source recorded one. */
  reviewHeadSha: z.string().regex(/^[a-f0-9]{40}$/i).optional(),
  /** `<projectId>/<runId>` of the task whose report backs the content; the card links it. */
  report: z.string().min(3).max(300).regex(/^[^/\s]+\/[^/\s]+$/).optional(),
  links: z.array(z.object({ label: z.string().min(1).max(80), url: previewUrlSchema })).max(8).optional(),
});
export type QuestionPreview = z.infer<typeof questionPreviewSchema>;

export const REVIEW_CHAT_REQUIRED = 'A typed reply cannot publish this review. Use Post selected or Discard on the review card.';

/**
 * The one rule the card and the poster share (#2616 item-bef856): `kind: 'review'`, or no kind with a
 * recommendation (a state is optional), makes these drafts a review. Returns them as a review, else undefined.
 */
export function reviewDraftPreview<P extends QuestionPreview>(preview: P | undefined): (P & { kind: 'review' }) | undefined {
  if (preview?.kind === 'review') return preview as P & { kind: 'review' };
  return preview?.kind === undefined && preview?.recommendation !== undefined ? { ...preview, kind: 'review' } : undefined;
}

export function isReviewPreview(preview: QuestionPreview | undefined): boolean {
  return reviewDraftPreview(preview) !== undefined;
}

/** Refusals a publish card can act on: each names why and the next step the card offers. */
export const REVIEW_CARD_REPLACED = 'Replaced, open the newer card.';
export const REVIEW_DRAFTS_MISSING = 'This card has no review drafts to post. Redo the review to get fresh drafts.';
export const REVIEW_HEAD_MOVED = 'The pull request moved past the reviewed commit. Redo the review on the new head.';
export const REVIEW_DRAFTS_CHANGED = 'The drafts changed since this card loaded. Retry to load them, then choose again.';
export const REVIEW_ATTEMPT_UNCONFIRMED = 'GitHub has not confirmed the earlier posting attempt. Check its status on the card before posting again.';
// Why a click could not publish, before anything reached GitHub. The card keeps the selection,
// and the server answers a resend of the same answer with the saved receipt, so Retry never posts twice.
const KEPT = 'Your selection is still on this card.';
export const REVIEW_SESSION_UNAVAILABLE = `Your computer is unavailable to publish this review. ${KEPT}`;
export const REVIEW_PREVIEW_ONLY = `This trial cockpit only previews publishing and cannot post to GitHub. ${KEPT}`;
export const REVIEW_FORGE_UNREACHABLE = `This cockpit’s GitHub sign-in cannot reach this pull request. Check its GitHub access, then retry. ${KEPT}`;
export const REVIEW_NOT_DIRECT = `This request reached cezar through a proxy, so it cannot use this computer’s GitHub sign-in. Open the cockpit directly on this computer. ${KEPT}`;
export const REVIEW_QUEUE_EXPIRED = `This queued approval expired before it reached your computer. Retry to send it now. ${KEPT}`;
export const REVIEW_DESKTOP_LINK_LOST = `The desktop app lost its link to the local cezar server, so nothing was posted. Retry, or reload the window if it keeps failing. ${KEPT}`;
export const REVIEW_SERVER_UNREACHABLE = `The local cezar server did not answer. Check that cezar is running, then retry; a retry never posts the review twice. ${KEPT}`;
export const REVIEW_SIGNED_OUT = `This cockpit’s sign-in expired. Reload the page, then retry. ${KEPT}`;
export const REVIEW_ROUTE_MISSING = `The cockpit sent this review to an address the local cezar server does not know, so nothing was posted. Reload the page, then retry. ${KEPT}`;
export const REVIEW_ORIGIN_REFUSED = `The local cezar server refused this request because it did not come from this cockpit page. Reload the page, then retry. ${KEPT}`;
// The server's answer to a request that carried no publish authority at all; the desktop hop reads it.
export const REVIEW_COCKPIT_ERROR = 'Open this review in the cockpit to use its publish controls.';
// A malformed call the cockpit refuses itself: a resend would fail the same way, so no Retry.
export const REVIEW_DESKTOP_CALL_INVALID = 'The desktop app could not send this request. Reload the window, then choose again.';
export type ReviewRefusalStep = 'open-newer' | 'redo' | 'retry' | 'check' | 'resend';

const RESENDABLE: readonly string[] = [
  REVIEW_SESSION_UNAVAILABLE, REVIEW_FORGE_UNREACHABLE, REVIEW_QUEUE_EXPIRED, REVIEW_DESKTOP_LINK_LOST,
  REVIEW_SERVER_UNREACHABLE, REVIEW_SIGNED_OUT, REVIEW_ORIGIN_REFUSED, REVIEW_ROUTE_MISSING,
];

export function reviewRefusalStep(error: string | undefined): ReviewRefusalStep | undefined {
  if (error === REVIEW_CARD_REPLACED) return 'open-newer';
  if (error === REVIEW_DRAFTS_MISSING || error === REVIEW_HEAD_MOVED) return 'redo';
  if (error === REVIEW_DRAFTS_CHANGED) return 'retry';
  if (error === REVIEW_ATTEMPT_UNCONFIRMED) return 'check';
  if (error !== undefined && RESENDABLE.includes(error)) return 'resend';
  return undefined;
}

export function reviewChoiceNeedsChat(answer: string, preview: QuestionPreview | undefined) {
  const choice = reviewPublishChoice(answer);
  return choice !== undefined && (isReviewPreview(preview) || (preview?.kind === undefined && choice.action !== 'discard'));
}


type PreviewItemsShape = {
  readonly kind?: string | undefined;
  readonly body?: string | undefined;
  readonly items?: ReadonlyArray<{ readonly id?: string | undefined; readonly body: string }> | undefined;
  readonly [key: string]: unknown;
};

export function hasReviewDraftBody(preview: Pick<PreviewItemsShape, 'kind' | 'body'> | undefined): preview is { kind: 'review'; body: string } {
  return preview?.kind === 'review' && Boolean(preview.body?.trim());
}

/** Each item's id in the answer line: its own, else its 1-based position. */
export function previewItemIds(preview: PreviewItemsShape): string[] {
  return (preview.items ?? []).map((item, index) => item.id ?? String(index + 1));
}

export const PREVIEW_KEPT_PREFIX = 'Post items:';
const PREVIEW_KEPT_RE = /^Post items: ("none"|none|[A-Za-z0-9._, -]+?)(?: · skip: ([A-Za-z0-9._, -]+?))?(?: · state: (comment|approve|request-changes))?(?: · body: (keep|skip))?$/m;
export type QuestionReviewBodyChoice = 'keep' | 'skip';

/**
 * The answer's kept-subset line. A review body gets its own choice even without inline items.
 * Ids are listed in preview order, and unknown ids are ignored.
 */
export function formatPreviewKept(preview: PreviewItemsShape, kept: Iterable<string>, state?: QuestionReviewState, body: QuestionReviewBodyChoice = 'keep'): string | undefined {
  const ids = previewItemIds(preview);
  const hasBody = hasReviewDraftBody(preview);
  if (ids.length === 0 && !hasBody && !(preview.kind === 'review' && state === 'approve')) return undefined;
  const bodyChoice = preview.kind === 'review' ? (hasBody ? body : 'skip') : undefined;
  const keep = new Set(kept);
  const posted = ids.filter((id) => keep.has(id));
  const skipped = ids.filter((id) => !keep.has(id));
  const selection = preview.kind === 'review' && posted.length === 1 && posted[0] === 'none' ? '"none"' : posted.join(', ') || 'none';
  return `${PREVIEW_KEPT_PREFIX} ${selection}${skipped.length > 0 ? ` · skip: ${skipped.join(', ')}` : ''}${state ? ` · state: ${state}` : ''}${bodyChoice ? ` · body: ${bodyChoice}` : ''}`;
}

/** Read the kept subset (and the picked review state) back from an answer, or undefined without a `Post items:` line. */
export function parsePreviewKept(answer: string): { kept: string[]; skipped: string[]; state?: QuestionReviewState; body?: QuestionReviewBodyChoice } | undefined {
  const match = PREVIEW_KEPT_RE.exec(answer);
  if (!match) return undefined;
  const list = (value: string | undefined) => (value ?? '').split(',').map((id) => id.trim()).filter(Boolean);
  const state = match[3] as QuestionReviewState | undefined;
  const body = match[4] as QuestionReviewBodyChoice | undefined;
  const skipped = list(match[2]);
  // The documented bare sentinel always means empty. A sole item named none must be quoted.
  const kept = match[1] === '"none"' ? ['none'] : match[1] === 'none' ? [] : list(match[1]);
  if (kept.some((id) => skipped.includes(id))) return undefined;
  return { kept, skipped, ...(state ? { state } : {}), ...(body ? { body } : {}) };
}

export const questionOptionSchema = z.object({
  label: z.string(),
  description: z.string().optional(),
  /** Where this option sits in the question's asset (`questionAssetViewSchema`). */
  view: z.string().optional(),
});
export const questionQuestionSchema = z.object({
  id: z.string().optional(),
  header: z.string(),
  question: z.string(),
  multiSelect: z.boolean().optional(),
  /** 1-based index into the card's `assets`; the first when absent, none when 0 (a merged card). */
  asset: z.number().int().nonnegative().optional(),
  options: z.array(questionOptionSchema),
});
export type QuestionQuestion = z.infer<typeof questionQuestionSchema>;

export const questionSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manager'), managerId: z.string(), name: z.string() }),
  z.object({ kind: z.literal('task'), projectId: z.string(), runId: z.string(), title: z.string(), status: z.string() }),
]);
export type QuestionSource = z.infer<typeof questionSourceSchema>;

export const questionTaskRefSchema = z.object({ projectId: z.string(), runId: z.string() });

/** A read-time note that the reviewed PR was confirmed merged or closed. The card stays open
 *  (it is never persisted as closed): the user discards it (#2616). */
export const questionPrEndedSchema = z.object({ state: z.enum(['merged', 'closed']) });
export type QuestionPrEnded = z.infer<typeof questionPrEndedSchema>;

export const questionItemSchema = z.object({
  /** `m:<managerId>:<messageId>[:<goalId>]` or `r:<projectId>:<runId>:<requestId>` (`questionKey`). */
  key: z.string(),
  source: questionSourceSchema,
  /** A manager card asked in a goal's chat, and that goal's title (item-cfec0d). */
  goalId: z.string().optional(),
  goalTitle: z.string().optional(),
  cardId: z.string().optional(),
  askedAt: z.string(),
  questions: z.array(questionQuestionSchema),
  about: questionAboutSchema.optional(),
  /** The task assets the card asks about, each with its task filled in. */
  assets: questionAssetsSchema.optional(),
  /** What the card would publish, shown before the user picks. */
  preview: questionPreviewSchema.optional(),
  /** Tasks the card names (`[[task:…]]`), for the Source task block. */
  sourceTasks: z.array(questionTaskRefSchema).optional(),
  stale: questionStaleSchema.optional(),
  prEnded: questionPrEndedSchema.optional(),
  /** Open longer than the Older threshold: still answerable, not counted. */
  older: z.boolean(),
  /** The other copy of the same question (a manager relaying a task's question). */
  linked: z.object({ key: z.string(), source: questionSourceSchema }).optional(),
  closed: questionClosedSchema.optional(),
});
export type QuestionItem = z.infer<typeof questionItemSchema>;

export const questionCountsSchema = z.object({
  /** Open, not Older. Flagged (stale) questions count. A linked pair counts once. */
  live: z.number().int().min(0),
  older: z.number().int().min(0),
});
export type QuestionCounts = z.infer<typeof questionCountsSchema>;

/** A `questions` topic frame: the counts, plus a digest of the open list that changes even when
 *  they do not (one card replaced by another). Optional: an older server sends counts alone. */
export const questionsTopicFrameSchema = questionCountsSchema.extend({
  revision: z.string().max(64).optional(),
});
export type QuestionsTopicFrame = z.infer<typeof questionsTopicFrameSchema>;

export const questionsResponseSchema = z.object({
  open: z.array(questionItemSchema),
  /** Closed in the last 7 days, newest first, at most 50. */
  closed: z.array(questionItemSchema),
  counts: questionCountsSchema,
  /** Days before an open question moves to Older; 0 = off. */
  olderAfterDays: z.number().int().min(0),
});
export type QuestionsResponse = z.infer<typeof questionsResponseSchema>;

export const questionKeyParamSchema = z.object({ key: z.string().min(3).max(400) });
export const answerQuestionInputSchema = z.strictObject({
  text: z.string().trim().min(1).max(100_000),
  /** A manager's card whose manager is inactive: the user confirmed reactivating it (spec 2026-11-19-manager-deactivate). */
  reactivate: z.literal(true).optional(),
  /** Sent from For you: the answer is logged in its history (spec 2026-12-18-for-you-history). */
  forYou: forYouActionContextSchema.optional(),
});
export type AnswerQuestionInput = z.infer<typeof answerQuestionInputSchema>;
export const questionMutationResponseSchema = z.object({ ok: z.literal(true), item: questionItemSchema, actionId: z.string().optional() });
export type QuestionMutationResponse = z.infer<typeof questionMutationResponseSchema>;

export const taskReviewPublicationSchema = z.object({
  answer: z.string().max(100_000),
  preview: questionPreviewSchema.optional(),
  receipt: reviewPublishReceiptSchema,
});
export type TaskReviewPublication = z.infer<typeof taskReviewPublicationSchema>;

/** The run record's own copy of a task's question (`RunRecord.asks`). Bodies are bounded like the card. */
export const taskAskRecordSchema = z.object({
  requestId: z.string(),
  askedAt: z.string(),
  cardId: z.string().optional(),
  about: questionAboutSchema.optional(),
  /** Never costs the record: a bad value is dropped. */
  assets: questionAssetsSchema.optional().catch(undefined),
  questions: z.array(questionQuestionSchema).max(20),
  /** Dropped once the card closes: runs.json keeps no drafts nobody can act on. */
  preview: questionPreviewSchema.optional(),
  reviewPublication: taskReviewPublicationSchema.optional().catch(undefined),
  closed: questionClosedSchema.optional(),
  stale: questionStaleSchema.optional(),
});
export type TaskAskRecord = z.infer<typeof taskAskRecordSchema>;
export const TASK_ASKS_MAX = 10;

export type QuestionKey =
  | { kind: 'manager'; managerId: string; messageId: string; goalId?: string }
  | { kind: 'task'; projectId: string; runId: string; requestId: string };

/** A goal chat's card appends its goal; the workspace chat's three-part key is unchanged. */
export function questionKey(key: QuestionKey): string {
  if (key.kind === 'task') return `r:${key.projectId}:${key.runId}:${key.requestId}`;
  return key.goalId ? `m:${key.managerId}:${key.messageId}:${key.goalId}` : `m:${key.managerId}:${key.messageId}`;
}

export function parseQuestionKey(key: string): QuestionKey | undefined {
  const parts = key.split(':');
  if (parts[0] === 'm' && parts.length === 3 && parts[1] && parts[2]) return { kind: 'manager', managerId: parts[1], messageId: parts[2] };
  if (parts[0] === 'm' && parts.length === 4 && parts[1] && parts[2] && parts[3]) return { kind: 'manager', managerId: parts[1], messageId: parts[2], goalId: parts[3] };
  if (parts[0] === 'r' && parts.length === 4 && parts[1] && parts[2] && parts[3]) return { kind: 'task', projectId: parts[1], runId: parts[2], requestId: parts[3] };
  return undefined;
}

export const QUESTIONS_OLDER_DEFAULT_DAYS = 7;
export const QUESTIONS_CLOSED_WINDOW_DAYS = 7;
export const QUESTIONS_CLOSED_MAX = 50;

/** A question's text split at its first line that is exactly `---` (#2477). */
export interface QuestionTextParts {
  /** The words shown as the question. */
  main: string;
  /** The words below the `---` line, folded under "Details"; absent when nothing follows it. */
  details?: string;
}

/**
 * Split a question at its first `---` line: the words above it stay the question, the rest folds
 * under a collapsed "Details" on the cards (#2477). `trimEnd` lets a CRLF's `\r` and trailing blanks
 * match; an indented `---`, `----` or `***` never does. A rule with nothing after it is dropped; one
 * with nothing above it leaves the text whole, so the card never shows an empty question.
 */
export function splitQuestionText(text: string): QuestionTextParts {
  const lines = text.split('\n');
  const marker = lines.findIndex((line) => line.trimEnd() === '---');
  if (marker === -1) return { main: text };
  const main = lines.slice(0, marker).join('\n').trimEnd();
  if (main.trim() === '') return { main: text };
  const details = lines.slice(marker + 1).join('\n').trim();
  return details === '' ? { main } : { main, details };
}

/** A question as one line (closed rows, the Now list, notifications): the part above `---`, its line breaks flattened. */
export function questionSummary(text: string): string {
  // Split, not a `\s*\n\s*` regex: that backtracks quadratically on a long run of spaces (CodeQL).
  return splitQuestionText(text).main.split('\n').map((line) => line.trim()).filter(Boolean).join(' ');
}

/** The two parts of a card the replace rule reads; a manager ask and a task's ask record both have them. */
export interface QuestionCardShape {
  id?: string | undefined;
  questions: ReadonlyArray<{ header: string }>;
}

const questionHeaderKey = (header: string): string => header.trim().toLowerCase().replace(/\s+/g, '-');

/**
 * Close rule "replaced" (spec 2026-11-17-questions-inbox): the same card `id`, or, for an older card
 * without one, ONE newer card re-asking every one of its headers. Partial overlap never replaces.
 */
export function questionCardReplaces(newer: QuestionCardShape, older: QuestionCardShape): boolean {
  if (newer.id !== undefined && older.id === newer.id) return true;
  if (older.id !== undefined || older.questions.length === 0) return false;
  const headers = new Set(newer.questions.map((question) => questionHeaderKey(question.header)));
  return older.questions.every((question) => headers.has(questionHeaderKey(question.header)));
}

/** Shares some of the older card's headers without replacing it: the older card is flagged `partly-reasked`. */
export function questionCardPartlyReasked(newer: QuestionCardShape, older: QuestionCardShape): boolean {
  if (questionCardReplaces(newer, older)) return false;
  const headers = new Set(newer.questions.map((question) => questionHeaderKey(question.header)));
  return older.questions.some((question) => headers.has(questionHeaderKey(question.header)));
}

/** The re-asked headers, for the flag's note. */
export function questionCardSharedHeaders(newer: QuestionCardShape, older: QuestionCardShape): string[] {
  const headers = new Set(newer.questions.map((question) => questionHeaderKey(question.header)));
  return older.questions.filter((question) => headers.has(questionHeaderKey(question.header))).map((question) => question.header);
}

/** Follow only the run's persisted replacement chain to the selected, still-open request. */
export function reviewAskIsSuccessor(asks: readonly Pick<TaskAskRecord, 'requestId' | 'cardId' | 'askedAt' | 'closed'>[], linked: string, selected: string, linkedAt: string): boolean {
  const directlyNamed = asks.find((ask) => ask.requestId === linked);
  const initial = directlyNamed ?? asks.filter((ask) => ask.cardId === linked && Date.parse(ask.askedAt) <= Date.parse(linkedAt)).at(-1);
  if (!initial) return false;
  let index = asks.indexOf(initial);
  while (index >= 0 && index < asks.length) {
    const current = asks[index]!;
    if (current.requestId === selected) return current.closed === undefined;
    const closed = current.closed;
    if (closed?.reason !== 'replaced') return false;
    const successors = asks.flatMap((ask, next) => {
      if (next <= index) return [];
      const matches = closed.replacedByRequestId
        ? ask.requestId === closed.replacedByRequestId
        : closed.replacedBy !== undefined && (ask.requestId === closed.replacedBy || ask.cardId === closed.replacedBy);
      return matches ? [next] : [];
    });
    if (successors.length !== 1) return false;
    index = successors[0]!;
  }
  return false;
}
