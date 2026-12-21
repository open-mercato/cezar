import {
  previewWithTaskReport, questionKey,
  type GoalReviewReceiptInput, type ManagerMessage, type QuestionItem, type TaskReviewPublication,
} from '@open-mercato/cezar-contract';
import { createReviewPublishReceipts, type AuthorizeReview, type ReviewPublishDeps } from '../../managers/review-publish-receipts.ts';
import { relayApprovalCurrent } from '../../relay/scope.ts';
import { readRunIndexFromDisk } from '../../runs/run-index.ts';
import { redactPreview } from '../../runs/task-asks.ts';
<<<<<<< HEAD
import { bindReviewDraftHead, readTaskDrafts } from '../../runs/task-drafts.ts';
=======
import { bindReviewDraftHead, draftsReportFrom, draftsTreeRoot, readTaskDrafts, borrowsRootPin } from '../../runs/task-drafts.ts';
>>>>>>> a1a5974 (fix(managers): pin child-run review drafts through their tree root and pick the newest drafts (#3070))
import type { ProjectContext } from '../project-context.ts';
import { matchesReviewPublishState, resolveReviewPublishTarget, type createReviewPublishTask } from './review-publish-task.ts';

/** Use the same selection, receipt and reconciliation rules for a question opened in its task. */
export function createTaskReviewReceipts(
  project: Pick<ProjectContext, 'root' | 'dataDir' | 'store'>,
  projectId: string,
  forge: ReturnType<typeof createReviewPublishTask>,
  projectApproval: () => () => boolean,
  closeTask: ReviewPublishDeps['closeTask'],
) {
  const { store, dataDir, root } = project;
  const find = (runId: string, requestId: string) => {
    const run = store.getRun(runId);
    const ask = run?.asks?.find((row) => row.requestId === requestId);
    return run && ask ? { run, ask } : undefined;
  };
  const keyOf = (runId: string, requestId: string) => questionKey({ kind: 'task', projectId, runId, requestId });
  const taskPreview = async ({ run, ask }: NonNullable<ReturnType<typeof find>>) => {
    const preview = ask.preview ?? await readTaskDrafts(projectId, dataDir, run, ask);
<<<<<<< HEAD
    return preview && previewWithTaskReport(bindReviewDraftHead(preview, run), projectId, run);
=======
    if (!preview) return undefined;
    const own = isReviewPreview(preview) ? draftsReportFrom(preview, projectId, run, (id) => store.getRun(id)) : preview;
    return previewWithTaskReport(bindReviewDraftHead(own, run, draftsTreeRoot(run, (id) => store.getRun(id))), projectId, run);
>>>>>>> a1a5974 (fix(managers): pin child-run review drafts through their tree root and pick the newest drafts (#3070))
  };
  const publicationOf = (message: Extract<ManagerMessage, { kind: 'assistant' }>): TaskReviewPublication | undefined => {
    const receipt = message.reviewPublishReceipt;
    if (!receipt || message.askAnswer === undefined) return undefined;
    const preview = message.ask?.preview;
    return { answer: message.askAnswer, receipt, ...(preview ? { preview } : {}) };
  };
  const service = createReviewPublishReceipts({
    goalMessage: () => undefined,
    workspaceMessage: ({ managerId: runId, messageId: requestId }) => {
      const current = find(runId, requestId);
      if (!current) return undefined;
      const { ask } = current;
      const saved = ask.reviewPublication;
      const preview = saved?.preview ?? ask.preview;
      return {
        kind: 'assistant', id: requestId, seq: 1, at: ask.askedAt, turn: 'chat', commands: [], text: '', streaming: false,
        ask: { questions: ask.questions, ...(ask.about ? { about: ask.about } : {}), ...(preview ? { preview } : {}) },
        ...(ask.closed ? { askClosed: ask.closed } : {}),
        ...(saved ? { askAnswer: saved.answer, reviewPublishReceipt: saved.receipt } : {}),
      };
    },
    decorate: async (runId, message) => {
      if (message.reviewPublishReceipt) return message;
      const current = find(runId, message.id);
      const preview = current && await taskPreview(current);
      return preview && message.ask ? { ...message, ask: { ...message.ask, preview } } : message;
    },
    taskQuestions: async (runId) => {
      const run = store.getRun(runId);
      if (!run) return [];
      return Promise.all((run.asks ?? []).filter((ask) => !ask.closed).map(async (ask): Promise<QuestionItem> => {
        const preview = await taskPreview({ run, ask });
        return {
          key: keyOf(runId, ask.requestId), source: { kind: 'task', projectId, runId, title: run.title, status: run.status },
          askedAt: ask.askedAt, questions: ask.questions, older: false,
          ...(ask.about ? { about: ask.about } : {}), ...(preview ? { preview } : {}),
        };
      }));
    },
    nextSeq: () => 1,
    persist: ({ managerId: runId, messageId: requestId }, message) => {
      const saved = publicationOf(message);
      const current = find(runId, requestId);
      if (!saved || !current) throw new Error('The task’s review question is unavailable.');
      const redact = (text: string) => store.redactRunText(runId, text);
      const preview = saved.preview && redactPreview(saved.preview, redact);
      const receipt = saved.receipt.status === 'failed' ? { ...saved.receipt, error: redact(saved.receipt.error) } : saved.receipt;
      const answer = redact(saved.answer);
      const publication = { answer, receipt, ...(preview ? { preview } : {}) };
      store.updateRun(runId, { asks: (current.run.asks ?? []).map((ask) => ask.requestId === requestId
        ? { ...ask, reviewPublication: publication } : ask) });
      store.flush({ throwOnError: true });
      return { ...message, askAnswer: answer, reviewPublishReceipt: receipt,
        ...(message.ask && preview ? { ask: { ...message.ask, preview } } : {}) };
    },
    closeWorkspace: () => undefined,
    closeTask,
    pin: async ({ managerId: runId }, report, hint) => {
      const run = store.getRun(runId);
      if (!run || report !== `${projectId}/${runId}`) return { error: 'The card does not identify this review task.' };
      // The run's own PR wins; a dispatched child that records none reviewed its tree root's.
      const tree = run.dispatch?.rootRunId && run.dispatch.rootRunId !== runId ? store.getRun(run.dispatch.rootRunId) : undefined;
      const root = borrowsRootPin(run, tree) ? tree : undefined;
      return forge.bindTask({ ...project, projectId, run: root ?? run }, hint);
    },
    publish: async ({ managerId: runId, messageId: requestId }, approval, exactApproval) => {
      const current = find(runId, requestId);
      const { receipt } = approval;
      if (!current || current.ask.closed || !receipt.headSha) return { error: 'The task’s review question is closed.', retryable: false };
      const run = structuredClone(current.run);
      const { headSha } = receipt;
      const task = { root, dataDir, projectId, run };
      return forge.run(task, approval, async () => {
        const projectStillMatches = projectApproval();
        const resolved = await resolveReviewPublishTarget(task, receipt.prNumber, receipt.prUrl);
        if ('error' in resolved) return undefined;
        return () => exactApproval() && relayApprovalCurrent() && projectStillMatches()
          && matchesReviewPublishState([store.getRun(runId), readRunIndexFromDisk(dataDir).find((row) => row.id === runId)],
            run, resolved.target, headSha, requestId, !resolved.headSha);
      });
    },
    reconcile: (_scope, receipt) => forge.reconcile({ root, dataDir, projectId }, receipt),
  });
  return async (runId: string, requestId: string, input: GoalReviewReceiptInput, authorize: AuthorizeReview) => {
    if (!find(runId, requestId)) return { error: 'The task’s review question is unavailable.', status: 404 as const };
    const scope = { managerId: runId, messageId: requestId };
    if (input.operation === 'submit') {
      if (input.draftMessageId || (input.taskQuestionKey && input.taskQuestionKey !== keyOf(runId, requestId))) {
        return { error: 'The selection belongs to a different review card.', status: 409 as const };
      }
      input = { ...input, taskQuestionKey: keyOf(runId, requestId) };
    }
    const reply = await service.mutate(scope, input, authorize);
    if ('error' in reply) return reply;
    const publication = reply.message.kind === 'assistant' && publicationOf(reply.message);
    return publication ? { publication } : { error: 'The task’s review receipt is unavailable.', status: 409 as const };
  };
}
