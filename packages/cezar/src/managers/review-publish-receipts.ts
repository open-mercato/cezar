import { randomUUID } from 'node:crypto';
import {
  newerAskCardId,
  parseQuestionKey,
  REVIEW_ATTEMPT_UNCONFIRMED,
  REVIEW_CARD_REPLACED,
  REVIEW_DRAFTS_CHANGED,
  REVIEW_DRAFTS_MISSING,
  REVIEW_HEAD_MOVED,
  reviewDraftPreview,
  githubReviewPrRef,
  hasReviewDraftBody,
  type QuestionPreview,
  parseReviewDraftEdits,
  parseReviewThreadSelection,
  previewItemIds,
  reviewDraftPrKey,
  REVIEW_CHAT_REQUIRED,
  reviewPublishChoice,
  reviewPublishReceiptSchema,
  type GoalReviewReceiptInput,
  type ManagerMessage,
  type QuestionItem,
  type ReviewPublishReceipt,
  type ReviewPublishFailure,
  type ReviewPublishThreads,
  type ReviewThreadSelection,
} from '@open-mercato/cezar-contract';
import { parsePrUrls } from '../workflows/pr-checkout.ts';
import type { QuestionResult } from '../questions/types.ts';
import { taskDraftReference } from '../runs/task-drafts.ts';
import { openAsk } from './questions.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
type Attempt = Exclude<ReviewPublishReceipt, { status: 'discarded' | 'redone' }>;
type Failed = Extract<Attempt, { status: 'failed' }>;
export type Revising = Failed & { revising: NonNullable<Failed['revising']> };
type SettledReview = Extract<ReviewPublishReceipt, { status: 'posted' | 'discarded' }>;
export type ReviewReceiptScope = { managerId: string; goalId?: string; messageId: string };
type Scope = ReviewReceiptScope;
type Refusal = { error: string; status: 404 | 409 };
type Reply = { message: ManagerMessage } | Refusal;
type Evidence = { text?: string; error?: string };
export type ReviewPostingOutcome = { reviewUrl: string; submittedAt?: string; threads?: ReviewPublishThreads } | {
  error: string;
  retryable: boolean;
  failure?: ReviewPublishFailure;
  forgeReviewId?: number;
  forgeCommentId?: number;
  redoHeadSha?: string;
  canPostComment?: true;
  staleComments?: string[];
  headMoved?: true;
  staleUnsure?: true;
};
export type ApprovedReview = { receipt: Attempt; answer: string; preview: QuestionPreview; requireCurrentHead?: true };
/** Approves just this saved draft and answer. A string is a refusal shown on the receipt. */
export type AuthorizeReview = ((approved: ApprovedReview) => Promise<string | undefined>) & { queued?: true };
export const REVIEW_SESSION_UNAVAILABLE = 'Your computer is unavailable to publish this review. Your selection is still on this card.';
export type ReviewTargetHint = { number?: number | undefined; url?: string | undefined; headSha?: string | undefined };
export type ReviseCard = { candidates: string[]; preview: QuestionPreview; cardId?: string | undefined; projectIds: string[] };
export type RevisionStart = { task: string; headSha: string; started?: true } | { error: string };
export type RevisionState = { preview: QuestionPreview; requestId?: string } | { error: string } | undefined;
export type ReviewBinding = { prUrl: string; headSha: string; projectId?: string | undefined; reviewer?: string; liveHead?: true };

export interface ReviewPublishDeps {
  goalMessage(scope: Scope & { goalId: string }): ManagerMessage | undefined;
  workspaceMessage(scope: Scope): ManagerMessage | undefined;
  /** The card's own chat (the goal's, else the workspace's), to find a newer card that replaced it. */
  chat?(scope: Scope): readonly ManagerMessage[];
  workspaceGoalMatches?(scope: Scope & { goalId: string }, message: Assistant): Promise<boolean>;
  decorate(managerId: string, message: Assistant): Promise<Assistant>;
  taskQuestions(managerId: string): Promise<QuestionItem[]>;
  confirmSuccessor?(scope: Scope, report: string, linked: string, picked: string, linkedAt: string): Promise<boolean>;
  nextSeq(scope: Scope & { goalId: string }): number;
  persist(scope: Scope, message: Assistant): ManagerMessage;
  closeWorkspace(scope: Scope): void;
  closeTask(key: string): Promise<QuestionResult>;
  pin?(scope: Scope, report: string, hint: ReviewTargetHint): Promise<ReviewBinding | { error: string; missingTask?: true }>;
  locate?(scope: Scope, hint: ReviewTargetHint, projectHint?: string): Promise<ReviewBinding | { error: string }>;
  publish?(scope: Scope, approved: ApprovedReview, exactApproval: () => boolean): Promise<ReviewPostingOutcome>;
  reconcile?(scope: Scope, receipt: Attempt): Promise<ReviewPostingOutcome | undefined>;
  /** Revise (item-c419f8): continue the card's review task, or start one, at the PR's current head. */
  redo?(scope: Scope, receipt: Failed, exactApproval: () => boolean, card: ReviseCard): Promise<RevisionStart>;
  /** The running revision: its review task's new preview, a failure, or undefined while it works. */
  revision?(scope: Scope, receipt: Revising): Promise<RevisionState>;
  deliver?(scope: Scope, receipt: Attempt, answer: string, instructions: string): Promise<{ refused: string } | undefined>;
  evidence?(scope: Scope, receipt: Attempt): Promise<Evidence>;
  verify?(receipt: Attempt, url: string): Promise<string | undefined>;
  validateThreadTarget?(selection: ReviewThreadSelection): Promise<boolean>;
  /** The dispatch tree a `<projectId>/<runId>` belongs to (its root run), or undefined when unknown. */
  reviewTree?(ref: string): Promise<string | undefined>;
  now?: () => number;
}

const RESULT_LIMIT_MS = 15 * 60_000;
const UNCERTAIN = 'The posting result could not be confirmed. Check GitHub before posting again.';
const QUESTION_CLOSED = { error: 'This review card is closed. Open the latest card.', status: 409 } as const;
// A PR link or chip in the question text is only a reference, never a target (#3061).
const NO_TARGET = {
  error: 'This review card does not identify a GitHub pull request. Links in the question text do not count: the card needs the PR in "about" or the review link.',
  status: 409,
} as const;
const REVISING = { error: 'The comments are being revised for the new changes. This card comes back here when they are ready.', status: 409 } as const;
const TASK_STOPPED_ASKING = 'The task is no longer asking about these drafts. Redo the review to post again.';
type DraftSource = { from: 'workspace' | 'task' | 'card'; preview: QuestionPreview };

/**
 * The poster's half of the card's draft resolver (#2616 item-bef856): post the stored source whose
 * bytes the card rendered. Without a rendered copy (discard, chat-only deps) the first source wins.
 */
export function resolveShownDraft(sources: readonly DraftSource[], shown: QuestionPreview | undefined): DraftSource | undefined {
  return shown ? sources.find((source) => exactDraft(source.preview, shown)) : sources[0];
}

/** A refusal for a stored attempt the user cannot replace from the card. */
function settledAttempt(receipt: ReviewPublishReceipt): Refusal {
  return receipt.status === 'failed' && !receipt.retryable ? { error: REVIEW_ATTEMPT_UNCONFIRMED, status: 409 } : QUESTION_CLOSED;
}

export function reviewResultInstruction(attemptId: string) {
  return [
    'This is an approved review publish choice. Forward the approved answer below verbatim if a posting task handles it.',
    'Pass these result instructions to that posting task separately, and do not submit the same approval twice.',
    `After GitHub confirms submission, report the exact review HTML link (#pullrequestreview-ID) on its own line as CEZ:REVIEW-RESULT ${attemptId} <url>.`,
    `If posting fails, report it on its own line as CEZ:REVIEW-ERROR ${attemptId} <error>. If a task posts it, repeat its result line once it settles.`,
  ].join('\n');
}

function taskRefMatches(ask: NonNullable<Assistant['ask']>, item: QuestionItem) {
  if (item.source.kind !== 'task') return false;
  const ref = `${item.source.projectId}/${item.source.runId}`;
  return ask.preview?.report === ref || ask.about?.some((about) => 'task' in about && about.task === ref) === true;
}

function exactDraft(a: QuestionPreview, b: QuestionPreview) {
  const identity = (preview: QuestionPreview) => JSON.stringify([
    preview.report ?? null, preview.reviewHeadSha?.toLowerCase() ?? null, reviewDraftPrKey(preview.prUrl) ?? null, preview.body ?? null,
    previewItemIds(preview), preview.items?.map(({ file, line, side, body }) => [file, line, side, body]) ?? [],
  ]);
  return identity(a) === identity(b);
}

/** Every review task the card names, most specific first: the receipt's, the preview's, the card's links, the turn's quoted tasks. */
export function reviseCandidates(message: Assistant): string[] {
  const receipt = message.reviewPublishReceipt;
  const named = [
    receipt && 'report' in receipt ? receipt.report : undefined,
    receipt && 'reviewer' in receipt ? receipt.reviewer : undefined,
    message.ask?.preview?.report,
    ...(message.ask?.about ?? []).flatMap((ref) => 'task' in ref ? [ref.task] : []),
    ...(message.sourceTasks ?? []).map((ref) => `${ref.projectId}/${ref.runId}`),
  ];
  return [...new Set(named.filter((ref): ref is string => !!ref && /^[^/\s]+\/[^/\s]+$/.test(ref)))];
}

function receiptOf(message: ManagerMessage | undefined) {
  return message?.kind === 'assistant' && message.reviewPublishReceipt ? message as Assistant & { reviewPublishReceipt: ReviewPublishReceipt } : undefined;
}

export function createReviewPublishReceipts(deps: ReviewPublishDeps) {
  const now = deps.now ?? Date.now;
  const active = new Map<string, Promise<Reply>>();
  const checks = new Map<string, Promise<Reply>>();
  const posting = new Map<string, Promise<void>>();
  const settlements = new Map<string, Promise<Reply>>();
  const stored = (scope: Scope) => {
    const goal = scope.goalId ? deps.goalMessage({ ...scope, goalId: scope.goalId }) : undefined;
    const workspace = deps.workspaceMessage(scope);
    if (goal?.kind === 'assistant' && goal.reviewPublishReceipt?.workspace && receiptOf(workspace)) {
      return { ...workspace, seq: goal.seq } as ManagerMessage;
    }
    return goal ?? workspace;
  };
  async function belongsToGoal(scope: Scope): Promise<boolean> {
    if (!scope.goalId) return true;
    const goal = deps.goalMessage({ ...scope, goalId: scope.goalId });
    if (goal && (goal.kind !== 'assistant' || !goal.reviewPublishReceipt?.workspace)) return true;
    const original = deps.workspaceMessage(scope);
    return original?.kind === 'assistant'
      && (await deps.workspaceGoalMatches?.({ ...scope, goalId: scope.goalId }, original)) === true;
  }
  // A workspace card may be open simultaneously in its own transcript and a goal.
  const scopeKey = ({ managerId, messageId }: Scope) => JSON.stringify([managerId, messageId]);

  function update(scope: Scope, attemptId: string, change: (receipt: Attempt) => ReviewPublishReceipt): Reply {
    const current = receiptOf(stored(scope));
    const receipt = current?.reviewPublishReceipt;
    if (!current || !receipt) return { error: 'Review receipt not found.', status: 404 };
    if (receipt.status === 'discarded' || receipt.status === 'redone' || receipt.attemptId !== attemptId) return { message: current };
    const changed = change(receipt);
    return { message: changed === receipt ? current : deps.persist(scope, {
      ...current, reviewPublishReceipt: changed, ...(changed.status === 'redone' ? { reviewPublishAdvanced: true as const } : {}),
    }) };
  }

  async function deliver(scope: Scope, receipt: Attempt, answer: string, expectedPreview?: QuestionPreview, authorize?: AuthorizeReview): Promise<Reply> {
    // Both stores redact secrets. If persistence changed the approved draft or answer, it cannot
    // be used for a publish or retry.
    const current = receiptOf(stored(scope));
    const preview = current?.ask?.preview;
    if (current?.askAnswer !== answer || (expectedPreview && (!preview || !exactDraft(expectedPreview, preview)))) {
      return update(scope, receipt.attemptId, () => ({
        ...receipt, status: 'failed', error: 'The approved draft could not be saved. Open the latest card.', retryable: false,
      }));
    }
    if (deps.publish && current && preview) {
      const publish = deps.publish;
      const approved: ApprovedReview = { receipt, answer, preview, ...(authorize?.queued ? { requireCurrentHead: true } : {}) };
      const receiptIdentity = JSON.stringify(reviewPublishReceiptSchema.parse(receipt));
      const askClosure = JSON.stringify(current.askClosed);
      const exactApproval = () => {
        const saved = receiptOf(stored(scope));
        const active = saved?.reviewPublishReceipt;
        return active?.status === 'posting' && JSON.stringify(reviewPublishReceiptSchema.parse(active)) === receiptIdentity
          && JSON.stringify(saved?.askClosed) === askClosure && saved?.askAnswer === answer && !!saved.ask?.preview && exactDraft(saved.ask.preview, preview);
      };
      const attempt = Promise.resolve().then(async () => {
        if (!exactApproval()) return { error: 'This review approval expired. Open the latest card.', retryable: false };
        const authorityFailure = receipt.publication === 'pr-comment' ? { failure: 'closed' as const, canPostComment: true as const }
          : { failure: 'refused' as const };
        if (!authorize) return { error: REVIEW_SESSION_UNAVAILABLE, retryable: true, ...authorityFailure };
        const refusal = await authorize(approved);
        if (refusal) return { error: refusal, retryable: true, ...authorityFailure };
        if (!exactApproval()) return { error: 'This review approval expired. Open the latest card.', retryable: false };
        return publish(scope, approved, exactApproval);
      })
        .then(async (outcome) => { await applyOutcome(scope, receipt, outcome); })
        .catch(async () => { await applyOutcome(scope, receipt, { error: UNCERTAIN, retryable: false }); })
        .finally(() => { posting.delete(receipt.attemptId); });
      posting.set(receipt.attemptId, attempt);
      return { message: current };
    }
    try {
      if (!deps.deliver) throw new Error('Review posting unavailable');
      const result = await deps.deliver(scope, receipt, answer, reviewResultInstruction(receipt.attemptId));
      if (result) {
        return update(scope, receipt.attemptId, () => ({ ...receipt, status: 'failed', error: result.refused.slice(0, 600), retryable: true }));
      }
      const current = stored(scope);
      if (current) return { message: current };
      return { error: 'Review receipt not found.', status: 404 };
    } catch {
      return update(scope, receipt.attemptId, () => ({ ...receipt, status: 'failed', error: UNCERTAIN, retryable: false }));
    }
  }

  function settleLinkedAsk(scope: Scope, receipt: SettledReview): Promise<Reply> {
    const { attemptId } = receipt;
    if (!attemptId) return Promise.resolve({ error: 'Review receipt not found.', status: 404 });
    const pending = settlements.get(attemptId);
    if (pending) return pending;
    const settlement = Promise.resolve().then(async () => {
      const current = receiptOf(stored(scope));
      const saved = current?.reviewPublishReceipt;
      if (!current || saved?.status !== receipt.status || saved.attemptId !== attemptId) {
        return current ? { message: current } : { error: 'Review receipt not found.', status: 404 as const };
      }
      const key = saved.taskQuestionKey;
      const task = key ? parseQuestionKey(key) : undefined;
      if (!key || saved.taskQuestionSettled || task?.kind !== 'task' || `${task.projectId}/${task.runId}` !== saved.report) {
        return { message: current };
      }
      const result = await deps.closeTask(key).catch(() => undefined);
      const latest = receiptOf(stored(scope));
      if (!latest) return { error: 'Review receipt not found.', status: 404 as const };
      const recorded = latest.reviewPublishReceipt;
      if (recorded.status !== saved.status || recorded.attemptId !== attemptId || recorded.taskQuestionKey !== key
        || !result?.ok || result.item.key !== key || !result.item.closed) return { message: latest };
      return { message: deps.persist(scope, { ...latest, reviewPublishReceipt: { ...recorded, taskQuestionSettled: true } }) };
    }).finally(() => settlements.delete(attemptId));
    settlements.set(attemptId, settlement);
    return settlement;
  }

  async function applyOutcome(scope: Scope, receipt: Attempt, outcome: ReviewPostingOutcome): Promise<Reply> {
    const result = update(scope, receipt.attemptId, (current) => {
      if (current.status === 'posted') {
        if (!('reviewUrl' in outcome) || outcome.reviewUrl !== current.reviewUrl) return current;
        const resolved = [...new Set([...(current.threads?.resolved ?? []), ...(outcome.threads?.resolved ?? [])])];
        const changed = {
          ...current,
          ...(outcome.submittedAt ? { submittedAt: outcome.submittedAt } : {}),
          ...(outcome.threads ? { threads: { resolved, unconfirmed: outcome.threads.unconfirmed.filter((id) => !resolved.includes(id)) } } : {}),
        };
        return JSON.stringify(changed) === JSON.stringify(current) ? current : changed;
      }
      return 'reviewUrl' in outcome
        ? { ...attemptBase(current), status: 'posted', reviewUrl: outcome.reviewUrl,
            ...(outcome.submittedAt ? { submittedAt: outcome.submittedAt } : {}),
            ...(outcome.threads ? { threads: outcome.threads } : {}) }
        : { ...attemptBase(current), ...outcome, status: 'failed', error: outcome.error.slice(0, 600) };
    });
    const saved = 'message' in result ? receiptOf(result.message)?.reviewPublishReceipt : undefined;
    return saved?.status === 'posted' && saved.attemptId === receipt.attemptId && saved.taskQuestionKey && !saved.taskQuestionSettled
      ? settleLinkedAsk(scope, saved) : result;
  }

  async function submit(scope: Scope, input: Extract<GoalReviewReceiptInput, { operation: 'submit' }>, authorize?: AuthorizeReview): Promise<Reply> {
    const { answer, taskQuestionKey, draftMessageId } = input;
    const goalMessage = scope.goalId ? deps.goalMessage({ ...scope, goalId: scope.goalId }) : undefined;
    const workspace = !goalMessage || (goalMessage.kind === 'assistant' && goalMessage.reviewPublishReceipt?.workspace === true);
    const source = goalMessage ?? deps.workspaceMessage(scope);
    if (!source || source.kind !== 'assistant' || !source.ask) return { error: 'Review question not found.', status: 404 };
    const choice = reviewPublishChoice(answer);
    if (!choice) return { error: REVIEW_CHAT_REQUIRED, status: 409 };
    // An older card a newer one replaced never posts its stale drafts; Discard still settles it.
    if (choice.action !== 'discard' && !input.replaceAttemptId && deps.chat && newerAskCardId(deps.chat(scope), source.id)) {
      return { error: REVIEW_CARD_REPLACED, status: 409 };
    }
    const decorated = await deps.decorate(scope.managerId, source);
    const ask = decorated.ask ?? source.ask;
    const linkedRefs = (ask.about ?? []).flatMap((ref) => 'task' in ref && ref.ask ? [{ task: ref.task, ask: ref.ask }] : []);
    if (new Set(linkedRefs.map(({ task, ask }) => JSON.stringify([task, ask]))).size > 1) {
      return { error: 'This card points to more than one review. Open the latest card.', status: 409 };
    }
    const linked = linkedRefs[0];
    const matchesLinked = (item: QuestionItem) => {
      const key = parseQuestionKey(item.key);
      return linked && key?.kind === 'task' && linked.task === `${key.projectId}/${key.runId}`
        && (linked.ask === item.cardId || linked.ask === key.requestId);
    };
    if (taskQuestionKey && (draftMessageId || parseQuestionKey(taskQuestionKey)?.kind !== 'task')) {
      return { error: 'This card points to an invalid review. Open the latest card.', status: 409 };
    }
    // A `[[task:…]]` chip is a reference: only `about` or the draft's report tie a card to a task's question.
    if (taskQuestionKey && !ask.preview?.report && !ask.about?.some((ref) => 'task' in ref)) {
      return { error: 'This card does not name its review task, so it cannot answer that task’s question. Open the review from its task.', status: 409 };
    }
    const candidates = taskQuestionKey || linked ?(await deps.taskQuestions(scope.managerId)).filter((item) =>
      !item.closed && taskRefMatches(ask, item) && (!taskQuestionKey || item.key === taskQuestionKey),
    ) : [];
    const linkedCandidates = linked ? (await Promise.all(candidates.map(async (item) =>
      (deps.confirmSuccessor ? await deps.confirmSuccessor(scope, linked.task, linked.ask, item.key, source.at) : matchesLinked(item))
        ? item : undefined,
    ))).filter((item) => item !== undefined) : candidates;
    const candidate = linkedCandidates.length === 1 ? linkedCandidates[0] : undefined;
    // Discard can settle the displayed card even when its implicit task link has gone stale.
    // An explicitly selected task draft still needs to match before we can close it.
    if (!candidate && (taskQuestionKey || (linked && choice.action !== 'discard'))) {
      return candidates.length && linked
        ? { error: 'This card points to a different review. Open the latest card.', status: 409 }
        : { error: TASK_STOPPED_ASKING, status: 409 };
    }
    const donorScope = draftMessageId ? { managerId: scope.managerId, messageId: draftMessageId } : undefined;
    const donor = donorScope && deps.workspaceMessage(donorScope);
    let borrowed: QuestionPreview | undefined;
    if (donorScope) {
      // Only a blind goal card can borrow an open workspace ask. Its task is already known
      // server-side. The client supplies a message reference and the bytes it saw as evidence.
      const draftTask = taskDraftReference(source.ask);
      if (!scope.goalId || !draftTask || input.replaceAttemptId || !donor || !openAsk(donor) || donor.streaming) {
        return { error: 'The workspace review draft is no longer available.', status: 409 };
      }
      borrowed = (await deps.decorate(scope.managerId, donor)).ask?.preview;
      const report = `${draftTask.projectId}/${draftTask.runId}`;
      if (borrowed?.report !== report) {
        return { error: 'The saved review draft changed. Open the latest card.', status: 409 };
      }
      if (linked && (!candidate?.preview || !exactDraft(candidate.preview, borrowed))) {
        return { error: 'The saved drafts differ. Open the latest review card.', status: 409 };
      }
    }
    // Every stored copy the card may have rendered, in the order a card without a rendered copy uses.
    const taskSource = candidate?.preview ? { from: 'task' as const, preview: candidate.preview } : undefined;
    const sources: DraftSource[] = borrowed ? [{ from: 'workspace', preview: borrowed }] : [
      ...(!input.replaceAttemptId && taskQuestionKey && taskSource ? [taskSource] : []),
      ...(ask.preview ? [{ from: 'card' as const, preview: ask.preview }] : []),
      ...(taskSource ? [taskSource] : []),
    ];
    const shown = deps.publish && choice.action !== 'discard' ? input.preview : undefined;
    if (deps.publish && choice.action !== 'discard' && !shown) return { error: REVIEW_DRAFTS_CHANGED, status: 409 };
    const picked = resolveShownDraft(sources, shown);
    if (!picked) {
      return { error: sources.some((source) => reviewDraftPreview(source.preview)) ? REVIEW_DRAFTS_CHANGED : REVIEW_DRAFTS_MISSING, status: 409 };
    }
    const preview = reviewDraftPreview(picked.preview);
    if (!preview) return { error: REVIEW_DRAFTS_MISSING, status: 409 };
    // hasReviewDraftBody is a type predicate that would otherwise drop report/prUrl/head.
    const review: QuestionPreview = preview;
    // A linked question may only receive the approved selection for the draft actually displayed.
    if (choice.action !== 'discard' && candidate?.preview && ask.preview) {
      const taskPr = reviewDraftPrKey(candidate.preview.prUrl);
      const cardPr = reviewDraftPrKey(ask.preview.prUrl);
      if (taskPr && cardPr && taskPr !== cardPr) {
        return { error: 'The task and card name different pull requests. Open the latest card.', status: 409 };
      }
      if (picked.from !== 'task' && (candidate.preview.body !== preview.body || JSON.stringify(candidate.preview.items) !== JSON.stringify(preview.items))) {
        return { error: REVIEW_DRAFTS_CHANGED, status: 409 };
      }
    }
    if (choice.action !== 'discard') {
      if (choice.selection.body === 'keep' && !hasReviewDraftBody(preview)) {
        return { error: 'The selected summary is missing from the saved draft.', status: 409 };
      }
      if (choice.action !== 'approve' && !choice.selection.kept.length && (choice.selection.body === 'skip' || !hasReviewDraftBody(preview))) {
        return { error: 'Select the review summary or at least one comment to submit this review.', status: 409 };
      }
      const ids = new Set(previewItemIds(preview));
      const kept = new Set(choice.selection.kept);
      if (kept.size !== choice.selection.kept.length || [...kept].some((id) => !ids.has(id))) {
        return { error: 'The selected comments no longer match the review drafts.', status: 409 };
      }
      const edits = parseReviewDraftEdits(answer);
      // Older approvals can include edits to skipped drafts. They must name an original item,
      // and the unchanged answer still limits posting to the explicitly kept subset.
      if (!edits || new Set(edits.map(({ id }) => id)).size !== edits.length || edits.some(({ id }) => !ids.has(id))) {
        return { error: 'The review contains invalid or conflicting edits. Open the latest card.', status: 409 };
      }
    }
    const threads = choice.action === 'discard' ? undefined : parseReviewThreadSelection(answer);
    if (threads === null) return { error: 'The selected threads changed. Open the latest review card.', status: 409 };
    const verifiedThreadTarget = threads ? await deps.validateThreadTarget?.(threads) : undefined;
    const latest = stored(scope);
    const existing = receiptOf(latest);
    const prior = existing?.reviewPublishReceipt;
    const editing = prior?.status === 'failed' && prior.retryable && prior.attemptId === input.replaceAttemptId ? prior : undefined;
    if (input.replaceAttemptId && !editing) return prior ? settledAttempt(prior) : QUESTION_CLOSED;
    if (existing && !editing) return existing.askAnswer === answer ? { message: existing } : settledAttempt(existing.reviewPublishReceipt);
    // A held relay may already have expired when its replacement task question was shown.
    const held = taskQuestionKey && latest?.kind === 'assistant'
      && (latest.askClosed?.reason === 'replaced' || latest.askClosed?.reason === 'expired');
    const recovered = source.askClosed !== undefined && decorated.askClosed === undefined && review.report !== undefined;
    if (!latest || latest.id !== source.id || latest.kind !== 'assistant' || (!openAsk(latest) && !held && !editing && !recovered)) return QUESTION_CLOSED;
    if (JSON.stringify(latest.ask) !== JSON.stringify(source.ask)) return QUESTION_CLOSED;
    if (recovered && JSON.stringify(latest) !== JSON.stringify(source)) return QUESTION_CLOSED;

<<<<<<< HEAD
    const subjects = (candidate?.questions ?? ask.questions).map((question) => question.question).join('\n');
    const savedUrls = [review.prUrl, candidate?.preview?.prUrl].filter((url): url is string => url !== undefined);
    const targets = (savedUrls.length ? savedUrls : parsePrUrls(subjects).map(({ url }) => url)).map(githubReviewPrRef);
    const pr = targets[0];
    const aboutPr = [...(candidate?.about ?? []), ...(ask.about ?? [])].find((ref) => 'pr' in ref);
    const mentioned = subjects.match(/\[\[pr:[^\]\s]+\/(\d+)\]\]|\bPR\s+#?(\d+)\b/i);
    const prNumber = pr?.number ?? aboutPr?.pr ?? (mentioned ? Number(mentioned[1] ?? mentioned[2]) : undefined);
=======
    // The target is the card's structured data; a `[[pr:…]]` in the question is only a reference.
    const target = resolveReviewCardTarget({
      aboutPrs: [...(candidate?.about ?? []), ...(ask.about ?? [])].flatMap((ref) => 'pr' in ref ? [ref.pr] : []),
      prUrls: [review.prUrl, candidate?.preview?.prUrl].filter((url): url is string => url !== undefined),
    });
    const pr = 'error' in target ? undefined : target.pr;
    const prNumber = 'error' in target ? undefined : target.number;
>>>>>>> 213d83e (fix(managers): resolve a review card's review and drafts from structured data (#3068))
    const saved = {
      ...latest,
      ...(workspace && scope.goalId && !goalMessage ? { seq: deps.nextSeq({ ...scope, goalId: scope.goalId }) } : {}),
      ask: { ...ask, preview },
      askAnswer: answer,
    };
    if (choice.action === 'discard') {
      if (workspace && !(await belongsToGoal(scope))) return { error: 'Review question not found in this goal.', status: 404 };
      if (JSON.stringify(stored(scope)) !== JSON.stringify(latest)) return QUESTION_CLOSED;
      const task = candidate?.source.kind === 'task' ? candidate.source : undefined;
      const receipt = {
        status: 'discarded' as const,
        ...(prNumber ? { prNumber } : {}),
        ...(pr ? { prUrl: pr.url } : {}),
        ...(workspace ? { workspace: true as const } : {}),
        ...(candidate && task ? {
          report: `${task.projectId}/${task.runId}`, taskQuestionKey: candidate.key, attemptId: randomUUID(),
        } : {}),
      };
      const message = deps.persist(scope, { ...saved, reviewPublishReceipt: receipt });
      if (workspace && !deps.publish) deps.closeWorkspace(scope);
      return receipt.taskQuestionKey ? settleLinkedAsk(scope, receipt) : { message };
    }

    const threadPr = threads ? githubReviewPrRef(threads.prUrl) : undefined;
    if (threads) {
      const report = review.report ?? candidate?.preview?.report;
      const links = [review.prUrl, candidate?.preview?.prUrl, pr?.url].filter((link) => link !== undefined);
      if (!threadPr || report !== threads.report || (prNumber !== undefined && prNumber !== threadPr.number)
        || links.some((link) => githubReviewPrRef(link)?.url.toLowerCase() !== threadPr.url.toLowerCase())
        || verifiedThreadTarget === false || (!links.length && verifiedThreadTarget !== true)) {
        return { error: 'The selected threads do not match the review’s pull request.', status: 409 };
      }
    }
    const declaredNumber = prNumber ?? threadPr?.number;
    if (targets.some((target) => !target || target.url.toLowerCase() !== pr?.url.toLowerCase())) {
      return { error: 'This review card names conflicting or invalid GitHub pull request links.', status: 409 };
    }
    const candidateRef = candidate?.source.kind === 'task' ? `${candidate.source.projectId}/${candidate.source.runId}` : undefined;
    // Like PR chips, a `[[task:…]]` in the question is a reference: only structured refs name the review.
    // The drafts' report may be a dispatched child of the card's task: one dispatch tree is one review.
    const structured = [
      review.report, candidateRef,
      ...(ask.about ?? []).flatMap((ref) => 'task' in ref ? [ref.task] : []),
    ].filter((ref): ref is string => ref !== undefined);
    const trees = new Set(await Promise.all(structured.map(async (ref) => (await deps.reviewTree?.(ref)) ?? ref)));
    if (trees.size > 1) {
      return { error: 'This card names more than one review. Open the latest card.', status: 409 };
    }
<<<<<<< HEAD
    const report = [...refs][0];
    const declaredPrs = [...(candidate?.about ?? []), ...(ask.about ?? [])].flatMap((ref) => 'pr' in ref ? [ref.pr] : []);
    const prMarkers = [...subjects.matchAll(/\[\[pr:([^/\]\s]+)\/(\d+)\]\]/g)];
    const projectId = report?.split('/')[0];
    if (declaredPrs.some((number) => number !== declaredNumber)
      || prMarkers.some(([, project, number]) => Number(number) !== declaredNumber || (projectId && project !== projectId))) {
      return { error: 'This card names more than one pull request.', status: 409 };
    }
    const proposedUrl = pr?.url ?? threadPr?.url;
    const hintedProjects = new Set(prMarkers.map(([, project]) => project!));
    if (hintedProjects.size > 1) return { error: 'This card names more than one project. Open the latest card.', status: 409 };
=======
    // The run that wrote the drafts holds the reviewed commit, so it is the one pinned.
    const report = structured[0];
    const proposedUrl = pr?.url ?? threadPr?.url;
    if (!report && declaredNumber === undefined && !proposedUrl) return NO_TARGET;
    // Only structured data picks the project: the task report, else locate matches the prUrl or searches all.
    const projectId = report?.split('/')[0];
>>>>>>> 213d83e (fix(managers): resolve a review card's review and drafts from structured data (#3068))
    // The task may provide evidence of the exact reviewed commit. When it no
    // longer exists, an independent saved draft can still pin its own commit.
    // A number in prose can check a recorded target but only a saved reference can select one.
    const number = pr?.number ?? aboutPr?.pr ?? (prMarkers.length ? declaredNumber : threadPr?.number);
    const hint = { number, url: proposedUrl, headSha: review.reviewHeadSha };
    const taskPin = report ? await deps.pin?.(scope, report, hint) : undefined;
    const fallback = !report || (taskPin && 'error' in taskPin && taskPin.missingTask && !taskQuestionKey && !linked && !threads && !authorize?.queued);
    const pinned = fallback && deps.locate
      ? await deps.locate(scope, hint, projectId ?? [...hintedProjects][0])
      : taskPin;
    if (deps.publish && !pinned && !report) return NO_TARGET;
    if (pinned && 'error' in pinned) return { error: pinned.error, status: 409 };
    if (pinned && review.reviewHeadSha && review.reviewHeadSha.toLowerCase() !== pinned.headSha.toLowerCase()) {
      return { error: REVIEW_HEAD_MOVED, status: 409 };
    }
    const boundPr = githubReviewPrRef(pinned?.prUrl);
    const receiptPr = boundPr?.number ?? declaredNumber;
    if (!receiptPr) return NO_TARGET;
    if ((declaredNumber !== undefined && declaredNumber !== receiptPr)
      || (proposedUrl && boundPr && boundPr.url.toLowerCase() !== githubReviewPrRef(proposedUrl)?.url.toLowerCase())) {
      return { error: 'The saved review and its task identify different pull requests.', status: 409 };
    }
    if (editing && pinned && (pinned.headSha.toLowerCase() !== editing.headSha?.toLowerCase()
      || reviewDraftPrKey(pinned.prUrl) !== reviewDraftPrKey(editing.prUrl) || (editing.projectId && pinned.projectId !== editing.projectId))) {
      return { error: 'The pull request or its commit changed since the previous posting attempt.', status: 409 };
    }
    if (workspace && !(await belongsToGoal(scope))) return { error: 'Review question not found in this goal.', status: 404 };
    if (JSON.stringify(stored(scope)) !== JSON.stringify(latest)) return QUESTION_CLOSED;
    if (donorScope && JSON.stringify(deps.workspaceMessage(donorScope)) !== JSON.stringify(donor)) {
      return { error: 'The workspace review draft changed. Open the latest card to approve it.', status: 409 };
    }
    const questionKey = editing?.taskQuestionKey ?? candidate?.key;
    const receipt = {
      status: 'posting' as const,
      action: choice.action,
      prNumber: receiptPr,
      ...(pinned ?? (proposedUrl ? { prUrl: proposedUrl } : {})),
      commentCount: choice.selection.kept.length,
      includesBody: choice.selection.body !== 'skip' && hasReviewDraftBody(preview),
      ...(report && !fallback ? { report } : {}),
      attemptId: randomUUID(),
      startedAt: new Date(now()).toISOString(),
      ...(questionKey ? { taskQuestionKey: questionKey } : {}),
      ...(workspace ? { workspace: true as const } : {}),
    };
    deps.persist(scope, { ...saved, reviewPublishReceipt: receipt });
    if (workspace && !deps.publish) deps.closeWorkspace(scope);
    return deliver(scope, receipt, answer, preview, authorize);
  }

  async function manage(scope: Scope, input: GoalReviewReceiptInput, authorize?: AuthorizeReview): Promise<Reply> {
    if (!(await belongsToGoal(scope))) return { error: 'Review question not found in this goal.', status: 404 };
    const existing = receiptOf(stored(scope));
    if (input.operation === 'submit') {
      if (existing?.reviewPublishReceipt.status === 'failed' && existing.reviewPublishReceipt.revising) return REVISING;
      if (existing && input.replaceAttemptId === undefined) {
        return existing.askAnswer === input.answer ? { message: existing } : settledAttempt(existing.reviewPublishReceipt);
      }
      return submit(scope, input, authorize);
    }
    if (!existing) return { error: 'Review receipt not found.', status: 404 };
    const receipt = existing.reviewPublishReceipt;
    if (input.operation === 'next') return { message: deps.persist(scope, { ...existing, reviewPublishAdvanced: true }) };
    if (receipt.attemptId !== input.attemptId) return { message: existing };
    if (input.operation === 'check') return refresh(scope, true);
    if (receipt.status !== 'failed' || !receipt.retryable || existing.askAnswer === undefined) return { message: existing };
    if (input.operation === 'redo') {
      if (receipt.revising) return { message: existing };
      const preview = existing.ask?.preview;
      if (!authorize || !deps.redo) return { error: 'Revising needs the cockpit that holds the review task. Open the card there.', status: 409 };
      if (!preview) return { error: 'This card lost its review drafts. Open the latest card.', status: 409 };
      const saved = JSON.stringify(existing);
      const exactApproval = () => JSON.stringify(receiptOf(stored(scope))) === saved;
      const refusal = await authorize({ receipt, answer: existing.askAnswer, preview });
      if (refusal) return { error: refusal, status: 409 };
      if (!exactApproval()) return QUESTION_CLOSED;
      const projectIds = [...new Set([receipt.projectId, ...reviseCandidates(existing).map((ref) => ref.split('/')[0]!)]
        .filter((id): id is string => !!id))];
      const result = await deps.redo(scope, receipt, exactApproval, {
        candidates: reviseCandidates(existing), preview, cardId: existing.ask?.id, projectIds,
      }).catch((error: unknown) => ({ error: `Revise failed: ${error instanceof Error ? error.message : String(error)}` }));
      const { revisionError: _previous, ...rest } = receipt;
      if ('error' in result) return update(scope, receipt.attemptId, () => ({ ...rest, revisionError: result.error.slice(0, 600) }));
      return update(scope, receipt.attemptId, () => ({ ...rest, revising: {
        task: result.task, since: new Date(now()).toISOString(), headSha: result.headSha, ...(result.started ? { started: true as const } : {}),
      } }));
    }
    if (receipt.revising) return REVISING;
    if (input.operation === 'post-comment') {
      if (!authorize || !deps.publish || receipt.failure !== 'closed' || !receipt.canPostComment || !existing.ask?.preview) {
        return { error: 'This selection cannot be posted as a comment. Open the pull request.', status: 409 };
      }
    } else if (deps.publish && (receipt.failure !== 'transient' || !existing.ask?.preview || !authorize)) {
      // Only a proved transient refusal can be retried after automatic backoff. Stored receipts
      // from older versions and uncertain writes cannot replay a selection.
      return { message: existing };
    }
    const posting = {
      ...attemptBase(receipt), status: 'posting' as const, attemptId: randomUUID(), startedAt: new Date(now()).toISOString(),
      ...(input.operation === 'post-comment' ? { publication: 'pr-comment' as const } : {}),
    };
    deps.persist(scope, { ...existing, reviewPublishReceipt: posting });
    return deliver(scope, posting, existing.askAnswer, existing.ask?.preview, authorize);
  }

  async function check(scope: Scope, explicitly: boolean): Promise<Reply> {
    const existing = receiptOf(stored(scope));
    if (!existing) return { error: 'Review receipt not found.', status: 404 };
    const receipt = existing.reviewPublishReceipt;
    if (receipt.status === 'redone') return { message: existing };
    if (receipt.status === 'discarded') {
      return receipt.attemptId && receipt.taskQuestionKey && !receipt.taskQuestionSettled
        ? settleLinkedAsk(scope, receipt) : { message: existing };
    }
    if (receipt.status === 'failed' && receipt.revising) return revision(scope, existing, receipt as Revising);
    if (receipt.status === 'failed' && receipt.retryable) return { message: existing };
    if (receipt.status === 'posted' && (!explicitly || (!receipt.threads?.unconfirmed.length && receipt.submittedAt))) {
      return receipt.taskQuestionKey && !receipt.taskQuestionSettled ? settleLinkedAsk(scope, receipt) : { message: existing };
    }

    if (receipt.status === 'posting' && posting.has(receipt.attemptId)) return { message: existing };
    if (deps.publish) {
      const outcome = await deps.reconcile?.(scope, receipt).catch(() => undefined);
      if (outcome) return applyOutcome(scope, receipt, outcome);
      if (receipt.status === 'posted') return receipt.taskQuestionKey && !receipt.taskQuestionSettled
        ? settleLinkedAsk(scope, receipt) : { message: existing };
      if (receipt.status === 'failed') return { message: existing };
      return now() - Date.parse(receipt.startedAt) < RESULT_LIMIT_MS ? { message: existing }
        : applyOutcome(scope, receipt, { error: UNCERTAIN, retryable: false });
    }
    const { text, error } = await deps.evidence?.(scope, receipt).catch(() => ({}) as Evidence) ?? {};
    const result = text?.match(new RegExp(`^CEZ:REVIEW-RESULT ${receipt.attemptId} (https://[^\\s]+)$`, 'm'))?.[1];
    if (result) {
      const verified = await deps.verify?.(receipt, result).catch(() => undefined);
      if (verified) {
        const { error: _error, retryable: _retryable, ...prior } = { error: undefined, retryable: undefined, ...receipt };
        return update(scope, receipt.attemptId, () => ({ ...prior, status: 'posted', reviewUrl: verified }));
      }
    }
    const failure = text?.match(new RegExp(`^CEZ:REVIEW-ERROR ${receipt.attemptId} (.+)$`, 'm'))?.[1]
      ?? error ?? (result || now() - Date.parse(receipt.startedAt) >= RESULT_LIMIT_MS ? UNCERTAIN : undefined);
    if (!failure || (receipt.status === 'failed' && receipt.error === failure.slice(0, 600))) return { message: existing };
    return update(scope, receipt.attemptId, () => ({ ...receipt, status: 'failed', error: failure.slice(0, 600), retryable: false }));
  }

  /** A landed revision replaces the card's drafts in place and reopens it; a failed one offers Revise again (item-c419f8). */
  async function revision(scope: Scope, existing: Assistant & { reviewPublishReceipt: ReviewPublishReceipt }, receipt: Revising): Promise<Reply> {
    const state = await deps.revision?.(scope, receipt)
      .catch((error: unknown) => ({ error: `The revision could not be read: ${error instanceof Error ? error.message : String(error)}` }));
    if (!state) return { message: existing };
    const current = receiptOf(stored(scope));
    if (!current || JSON.stringify(current.reviewPublishReceipt) !== JSON.stringify(receipt)) return current ? { message: current } : QUESTION_CLOSED;
    const { revising: _revising, ...rest } = receipt;
    if ('error' in state) return update(scope, receipt.attemptId, () => ({ ...rest, revisionError: state.error.slice(0, 600) }));
    if (!current.ask) return QUESTION_CLOSED;
    const { askAnswer: _answer, reviewPublishReceipt: _receipt, reviewPublishAdvanced: _advanced, askClosed: _closed, askStale: _stale, ...card } = current;
    const task = receipt.revising.task;
    const about = [...(current.ask.about ?? []).filter((ref) => !('task' in ref)), { task, ...(state.requestId ? { ask: state.requestId } : {}) }];
    const preview = { ...state.preview, report: task, reviewHeadSha: state.preview.reviewHeadSha ?? receipt.revising.headSha,
      ...(state.preview.prUrl ?? current.ask.preview?.prUrl ? { prUrl: state.preview.prUrl ?? current.ask.preview?.prUrl } : {}) };
    return { message: deps.persist(scope, { ...card, ask: { ...current.ask, about, preview } }) };
  }

  async function refresh(scope: Scope, explicitly = false): Promise<Reply> {
    if (!(await belongsToGoal(scope))) return { error: 'Review question not found in this goal.', status: 404 };
    const key = JSON.stringify([scope.managerId, scope.goalId, scope.messageId, explicitly]);
    const previous = checks.get(key);
    if (previous) return previous;
    const pending = active.get(scopeKey(scope));
    if (pending) {
      const current = receiptOf(stored(scope));
      return current ? Promise.resolve({ message: current }) : pending;
    }
    const checking = check(scope, explicitly).finally(() => checks.delete(key));
    checks.set(key, checking);
    return checking;
  }

  return {
    mutate(scope: Scope, input: GoalReviewReceiptInput, authorize?: AuthorizeReview): Promise<Reply> {
      if (input.operation === 'check') return manage(scope, input, authorize);
      const key = scopeKey(scope);
      const previous = active.get(key);
      // A repeated request can observe a reserved receipt, but only its first caller delivers it.
      if (previous) return previous.then(() => manage(scope, input, authorize));
      const delivery = manage(scope, input, authorize).finally(() => active.delete(key));
      active.set(key, delivery);
      return delivery;
    },
    refresh,
  };
}

/** Cards whose publish result a startup pass should read back: an unconfirmed write or an unsettled post (item-57061c). */
export function unconfirmedReviewReceiptIds(messages: readonly ManagerMessage[]): string[] {
  const latest = new Map<string, ReviewPublishReceipt>();
  for (const message of messages) {
    if (message.kind === 'assistant' && message.reviewPublishReceipt) latest.set(message.id, message.reviewPublishReceipt);
  }
  return [...latest].flatMap(([id, receipt]) =>
    receipt.status === 'posting' || (receipt.status === 'failed' && (!receipt.retryable || receipt.revising)) ? [id] : []);
}

function attemptBase(attempt: Exclude<Attempt, { status: 'posted' }>) {
  if (attempt.status === 'posting') return attempt;
  const { error: _error, retryable: _retryable, forgeReviewId: _review, forgeCommentId: _comment, failure: _failure,
    redoHeadSha: _head, canPostComment: _commentAllowed, staleComments: _stale, headMoved: _moved, staleUnsure: _unsure,
    revising: _revising, revisionError: _revisionError, ...base } = attempt;
  return base;
}
