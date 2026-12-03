import { randomUUID } from 'node:crypto';
import {
  parseQuestionKey,
  githubReviewPrRef,
  parseReviewThreadSelection,
  previewItemIds,
  reviewPublishChoice,
  type GoalReviewReceiptInput,
  type ManagerMessage,
  type QuestionItem,
  type ReviewPublishReceipt,
  type ReviewThreadSelection,
} from '@open-mercato/cezar-contract';
import { parsePrUrl } from '../workflows/pr-checkout.ts';
import { openAsk } from './questions.ts';

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>;
type Attempt = Exclude<ReviewPublishReceipt, { status: 'discarded' }>;
type Scope = { managerId: string; goalId: string; messageId: string };
type Refusal = { error: string; status: 404 | 409 };
type Reply = { message: ManagerMessage } | Refusal;
type Evidence = { text?: string; error?: string };

export interface ReviewPublishDeps {
  goalMessage(scope: Scope): ManagerMessage | undefined;
  workspaceMessage(scope: Scope): ManagerMessage | undefined;
  decorate(managerId: string, message: Assistant): Promise<Assistant>;
  taskQuestions(managerId: string): Promise<QuestionItem[]>;
  nextSeq(scope: Scope): number;
  persist(scope: Scope, message: Assistant): ManagerMessage;
  closeWorkspace(scope: Scope): void;
  closeTask(key: string): Promise<unknown>;
  deliver(scope: Scope, receipt: Attempt, answer: string, instructions: string): Promise<{ refused: string } | undefined>;
  evidence(scope: Scope, receipt: Attempt): Promise<Evidence>;
  verify(receipt: Attempt, url: string): Promise<string | undefined>;
  validateThreadTarget?(selection: ReviewThreadSelection): Promise<boolean>;
  now?: () => number;
}

const RESULT_LIMIT_MS = 15 * 60_000;
const UNCERTAIN = 'The posting result could not be confirmed. Check GitHub before posting again.';
const QUESTION_CLOSED = { error: 'The review question is already closed.', status: 409 } as const;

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
  if (ask.preview?.report === ref || ask.about?.some((about) => 'task' in about && about.task === ref)) return true;
  return ask.questions.some((question) => [question.question, question.header].some((text) => text.includes(`[[task:${ref}]]`)));
}

function receiptOf(message: ManagerMessage | undefined) {
  return message?.kind === 'assistant' && message.reviewPublishReceipt ? message as Assistant & { reviewPublishReceipt: ReviewPublishReceipt } : undefined;
}

export function createReviewPublishReceipts(deps: ReviewPublishDeps) {
  const now = deps.now ?? Date.now;
  const active = new Map<string, Promise<Reply>>();
  const checks = new Map<string, Promise<Reply>>();
  const scopeKey = ({ managerId, goalId, messageId }: Scope) => JSON.stringify([managerId, goalId, messageId]);

  function update(scope: Scope, attemptId: string, change: (receipt: Attempt) => ReviewPublishReceipt): Reply {
    const current = receiptOf(deps.goalMessage(scope));
    const receipt = current?.reviewPublishReceipt;
    if (!current || !receipt) return { error: 'Review receipt not found.', status: 404 };
    if (receipt.status === 'discarded' || receipt.status === 'posted' || receipt.attemptId !== attemptId) return { message: current };
    return { message: deps.persist(scope, { ...current, reviewPublishReceipt: change(receipt) }) };
  }

  async function deliver(scope: Scope, receipt: Attempt, answer: string): Promise<Reply> {
    // The goals store scrubs registered secrets. If that changed the approval, a retry would
    // otherwise submit an answer different from the one the user approved.
    if (receiptOf(deps.goalMessage(scope))?.askAnswer !== answer) {
      return update(scope, receipt.attemptId, () => ({
        ...receipt, status: 'failed', error: 'The exact approved answer could not be stored.', retryable: false,
      }));
    }
    try {
      const result = await deps.deliver(scope, receipt, answer, reviewResultInstruction(receipt.attemptId));
      if (result) {
        return update(scope, receipt.attemptId, () => ({ ...receipt, status: 'failed', error: result.refused.slice(0, 600), retryable: true }));
      }
      const current = deps.goalMessage(scope);
      if (current) return { message: current };
      return { error: 'Review receipt not found.', status: 404 };
    } catch {
      return update(scope, receipt.attemptId, () => ({ ...receipt, status: 'failed', error: UNCERTAIN, retryable: false }));
    }
  }

  async function submit(scope: Scope, input: Extract<GoalReviewReceiptInput, { operation: 'submit' }>): Promise<Reply> {
    const { answer, taskQuestionKey } = input;
    const goalMessage = deps.goalMessage(scope);
    const workspace = !goalMessage;
    const source = goalMessage ?? deps.workspaceMessage(scope);
    if (!source || source.kind !== 'assistant' || !source.ask) return { error: 'Review question not found.', status: 404 };
    const choice = reviewPublishChoice(answer);
    if (!choice) return { error: 'Use the review card’s post or discard controls.', status: 409 };
    const decorated = await deps.decorate(scope.managerId, source);
    const ask = decorated.ask ?? source.ask;
    const linked = ask.about?.find((ref) => 'task' in ref && ref.ask);
    const candidate = taskQuestionKey || linked ? (await deps.taskQuestions(scope.managerId)).find((item) => {
      if (item.closed || !taskRefMatches(ask, item)) return false;
      if (taskQuestionKey) return item.key === taskQuestionKey;
      const key = parseQuestionKey(item.key);
      return linked && 'task' in linked && key?.kind === 'task' && linked.task === `${key.projectId}/${key.runId}`
        && (linked.ask === item.cardId || linked.ask === key.requestId);
    }) : undefined;
    if ((taskQuestionKey || linked) && !candidate && choice.action !== 'discard') {
      return { error: 'The task’s review draft was replaced or closed.', status: 409 };
    }
    const preview = taskQuestionKey ? candidate?.preview : ask.preview ?? candidate?.preview;
    if (preview?.kind !== 'review') return { error: 'The review draft is no longer available.', status: 409 };
    // A linked question may only receive the approved selection for the draft actually displayed.
    if (choice.action !== 'discard' && !taskQuestionKey && candidate?.preview && ask.preview
      && (candidate.preview.body !== preview.body || JSON.stringify(candidate.preview.items) !== JSON.stringify(preview.items))) {
      return { error: 'The task’s review drafts changed. Open the latest card to approve them.', status: 409 };
    }
    const threads = choice.action === 'discard' ? undefined : parseReviewThreadSelection(answer);
    if (threads === null) return { error: 'The selected review thread IDs are invalid.', status: 409 };
    const verifiedThreadTarget = threads ? await deps.validateThreadTarget?.(threads) : undefined;
    const latestGoal = deps.goalMessage(scope);
    const existing = receiptOf(latestGoal);
    if (existing) return existing.askAnswer === answer ? { message: existing } : QUESTION_CLOSED;
    const latest = latestGoal ?? deps.workspaceMessage(scope);
    // A held relay may already have expired when its replacement task question was shown.
    const held = taskQuestionKey && latest?.kind === 'assistant'
      && (latest.askClosed?.reason === 'replaced' || latest.askClosed?.reason === 'expired');
    if (!latest || latest.id !== source.id || latest.kind !== 'assistant' || (!openAsk(latest) && !held)) return QUESTION_CLOSED;

    const subjects = (candidate?.questions ?? ask.questions).map((question) => question.question).join('\n');
    const pr = parsePrUrl(preview.prUrl ?? candidate?.preview?.prUrl ?? subjects);
    const aboutPr = [...(candidate?.about ?? []), ...(ask.about ?? [])].find((ref) => 'pr' in ref);
    const mentioned = subjects.match(/\[\[pr:[^\]\s]+\/(\d+)\]\]|\bPR\s+#?(\d+)\b/i);
    const prNumber = pr?.number ?? aboutPr?.pr ?? (mentioned ? Number(mentioned[1] ?? mentioned[2]) : undefined);
    const saved = { ...latest, ...(workspace ? { seq: deps.nextSeq(scope) } : {}), askAnswer: answer };
    if (choice.action === 'discard') {
      const message = deps.persist(scope, { ...saved, reviewPublishReceipt: { status: 'discarded', ...(prNumber ? { prNumber } : {}) } });
      if (workspace) deps.closeWorkspace(scope);
      if (candidate) await deps.closeTask(candidate.key).catch(() => undefined);
      return { message };
    }

    const ids = previewItemIds(preview);
    const kept = new Set(choice.selection.kept);
    if (kept.size !== choice.selection.kept.length || [...kept].some((id) => !ids.includes(id))) {
      return { error: 'The selected comments no longer match the review drafts.', status: 409 };
    }
    const threadPr = threads ? githubReviewPrRef(threads.prUrl) : undefined;
    if (threads) {
      const report = preview.report ?? candidate?.preview?.report;
      const links = [preview.prUrl, candidate?.preview?.prUrl, pr?.url].filter((link) => link !== undefined);
      if (!threadPr || report !== threads.report || (prNumber !== undefined && prNumber !== threadPr.number)
        || links.some((link) => githubReviewPrRef(link)?.url.toLowerCase() !== threadPr.url.toLowerCase())
        || verifiedThreadTarget === false || (!links.length && verifiedThreadTarget !== true)) {
        return { error: 'The selected threads do not match the review’s pull request.', status: 409 };
      }
    }
    const receiptPr = prNumber ?? threadPr?.number;
    if (!receiptPr) return { error: 'The review draft does not identify a pull request.', status: 409 };
    const receipt = {
      status: 'posting' as const,
      action: choice.action,
      prNumber: receiptPr,
      ...(pr ? { prUrl: pr.url } : threadPr ? { prUrl: threadPr.url } : {}),
      commentCount: kept.size,
      attemptId: randomUUID(),
      startedAt: new Date(now()).toISOString(),
      ...(candidate ? { taskQuestionKey: candidate.key } : {}),
      ...(workspace ? { workspace: true as const } : {}),
    };
    deps.persist(scope, { ...saved, reviewPublishReceipt: receipt });
    if (workspace) deps.closeWorkspace(scope);
    return deliver(scope, receipt, answer);
  }

  async function manage(scope: Scope, input: GoalReviewReceiptInput): Promise<Reply> {
    const existing = receiptOf(deps.goalMessage(scope));
    if (input.operation === 'submit') {
      if (existing) return existing.askAnswer === input.answer ? { message: existing } : QUESTION_CLOSED;
      return submit(scope, input);
    }
    if (!existing) return { error: 'Review receipt not found.', status: 404 };
    const receipt = existing.reviewPublishReceipt;
    if (receipt.status === 'discarded' || receipt.attemptId !== input.attemptId) return { message: existing };
    if (input.operation === 'check') return refresh(scope);
    if (receipt.status !== 'failed' || !receipt.retryable || existing.askAnswer === undefined) return { message: existing };
    const { error: _error, retryable: _retryable, ...prior } = receipt;
    const posting = { ...prior, status: 'posting' as const, attemptId: randomUUID(), startedAt: new Date(now()).toISOString() };
    deps.persist(scope, { ...existing, reviewPublishReceipt: posting });
    return deliver(scope, posting, existing.askAnswer);
  }

  async function check(scope: Scope): Promise<Reply> {
    const existing = receiptOf(deps.goalMessage(scope));
    if (!existing) return { error: 'Review receipt not found.', status: 404 };
    const receipt = existing.reviewPublishReceipt;
    if (receipt.status === 'discarded' || receipt.status === 'posted' || (receipt.status === 'failed' && receipt.retryable)) return { message: existing };

    const { text, error } = await deps.evidence(scope, receipt).catch(() => ({}) as Evidence);
    const result = text?.match(new RegExp(`^CEZ:REVIEW-RESULT ${receipt.attemptId} (https://[^\\s]+)$`, 'm'))?.[1];
    if (result) {
      const verified = await deps.verify(receipt, result).catch(() => undefined);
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

  function refresh(scope: Scope): Promise<Reply> {
    const key = scopeKey(scope);
    const previous = checks.get(key);
    if (previous) return previous;
    const pending = active.get(key);
    if (pending) {
      const current = receiptOf(deps.goalMessage(scope));
      return current ? Promise.resolve({ message: current }) : pending;
    }
    const checking = check(scope).finally(() => checks.delete(key));
    checks.set(key, checking);
    return checking;
  }

  return {
    mutate(scope: Scope, input: GoalReviewReceiptInput): Promise<Reply> {
      if (input.operation === 'check') return manage(scope, input);
      const key = scopeKey(scope);
      const previous = active.get(key);
      // A repeated request can observe a reserved receipt, but only its first caller delivers it.
      if (previous) return previous.then(() => manage(scope, input));
      const delivery = manage(scope, input).finally(() => active.delete(key));
      active.set(key, delivery);
      return delivery;
    },
    refresh,
  };
}
