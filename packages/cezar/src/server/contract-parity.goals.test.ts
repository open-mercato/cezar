import type { InferRequestType, InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type {
  completeGoalInputSchema,
  forYouChangeAnswerInputSchema,
  forYouHandBackInputSchema,
  forYouHistoryActionResponseSchema,
  forYouHistoryResponseSchema,
  goalPreviewRestartInputSchema,
  goalTryVerdictResponseSchema,
  forYouHandBackResponseSchema,
  forYouResponseSchema,
  goalPreviewRestartResponseSchema,
  setGoalTaskPreviewReadyInputSchema,
  createGoalInputSchema,
  decideGoalCompletionInputSchema,
  goalDetailResponseSchema,
  goalBranchSessionsResponseSchema,
  goalLifecycleResponseSchema,
  goalListResponseSchema,
  goalMessageResponseSchema,
  goalReviewReceiptInputSchema,
  goalReviewReceiptResponseSchema,
  goalTryVerdictInputSchema,
  goalResponseSchema,
  linkGoalRoutineInputSchema,
  linkGoalTaskInputSchema,
  managerMemoryResponseSchema,
  managerMessagesResponseSchema,
  managerOkResponseSchema,
  mergeGoalInputSchema,
  mergeGoalResponseSchema,
  moveGoalInputSchema,
  moveGoalResponseSchema,
  proposeGoalCompletionInputSchema,
  proposeGoalCompletionResponseSchema,
  putManagerMemoryInputSchema,
  resumeGoalInputSchema,
  routinesResponseSchema,
  sendGoalMessageInputSchema,
  setGoalTaskTryInputSchema,
  undoMoveGoalInputSchema,
  undoMoveGoalResponseSchema,
  updateGoalInputSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/** `packages/contract/src/goals.ts` and `routines.ts` must match the routes in both directions. */
describe('src/contract/goals.ts and routines.ts match the goals & routines routes exactly', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Assert<T extends true> = T;

  type OneManager = (typeof client.api.v1.workspace.managers)[':id'];
  type Goals = OneManager['goals'];
  type OneGoal = Goals[':goalId'];
  type Completions = OneGoal['completion-proposals'];
  type CompletionDecision = Completions[':actionId']['decision']['$post'];
  type Ok = z.infer<typeof managerOkResponseSchema>;
  type Body<R extends { json: unknown }> = R['json'];
  type OneTask = OneGoal['tasks'][':projectId'][':runId'];
  type ForYou = (typeof client.api.v1.workspace)['for-you'];

  type _Checks = [
    Assert<Mutual<z.infer<typeof goalListResponseSchema>, InferResponseType<Goals['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<Goals['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof goalDetailResponseSchema>, InferResponseType<OneGoal['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof goalBranchSessionsResponseSchema>, InferResponseType<OneGoal['branch-sessions']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneGoal['$patch'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<OneGoal['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof goalLifecycleResponseSchema>, InferResponseType<OneGoal['done']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof proposeGoalCompletionResponseSchema>, InferResponseType<Completions['$post'], 201>>>,
    Assert<Mutual<Ok, InferResponseType<CompletionDecision, 200>>>,
    Assert<Mutual<z.infer<typeof mergeGoalResponseSchema>, InferResponseType<OneGoal['merge']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof moveGoalResponseSchema>, InferResponseType<OneGoal['move']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof undoMoveGoalResponseSchema>, InferResponseType<Goals['undo-move']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalLifecycleResponseSchema>, InferResponseType<OneGoal['pause']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalLifecycleResponseSchema>, InferResponseType<OneGoal['resume']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneGoal['tasks']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneGoal['tasks'][':projectId'][':runId']['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneGoal['tasks'][':projectId'][':runId']['try']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalTryVerdictResponseSchema>, InferResponseType<OneGoal['tasks'][':projectId'][':runId']['try-verdict']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneGoal['routines']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneGoal['routines'][':routineId']['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<OneGoal['memory']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<OneGoal['memory'][':key']['$put'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<OneGoal['memory'][':key']['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMessagesResponseSchema>, InferResponseType<OneGoal['messages']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof goalMessageResponseSchema>, InferResponseType<OneGoal['messages']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof goalReviewReceiptResponseSchema>, InferResponseType<OneGoal['review-receipts'][':messageId']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof routinesResponseSchema>, InferResponseType<OneManager['routines']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof goalResponseSchema>, InferResponseType<OneTask['preview-ready']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof goalPreviewRestartResponseSchema>, InferResponseType<OneTask['preview-restart']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof forYouResponseSchema>, InferResponseType<ForYou['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof forYouHandBackResponseSchema>, InferResponseType<ForYou['hand-back']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof forYouHistoryResponseSchema>, InferResponseType<ForYou['history']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof forYouHistoryActionResponseSchema>, InferResponseType<ForYou['history'][':actionId']['reopen']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof forYouHistoryActionResponseSchema>, InferResponseType<ForYou['history'][':actionId']['keep']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof forYouHistoryActionResponseSchema>, InferResponseType<ForYou['history'][':actionId']['change']['$post'], 200>>>,
    Assert<Mutual<z.input<typeof forYouChangeAnswerInputSchema>, Body<InferRequestType<ForYou['history'][':actionId']['change']['$post']>>>>,
    Assert<Mutual<z.input<typeof goalPreviewRestartInputSchema>, Body<InferRequestType<OneTask['preview-restart']['$post']>>>>,
    Assert<Mutual<z.input<typeof setGoalTaskPreviewReadyInputSchema>, Body<InferRequestType<OneTask['preview-ready']['$post']>>>>,
    Assert<Mutual<z.input<typeof forYouHandBackInputSchema>, Body<InferRequestType<ForYou['hand-back']['$post']>>>>,

    Assert<Mutual<z.input<typeof createGoalInputSchema>, Body<InferRequestType<Goals['$post']>>>>,
    Assert<Mutual<z.input<typeof updateGoalInputSchema>, Body<InferRequestType<OneGoal['$patch']>>>>,
    Assert<Mutual<z.input<typeof proposeGoalCompletionInputSchema>, Body<InferRequestType<Completions['$post']>>>>,
    Assert<Mutual<z.input<typeof decideGoalCompletionInputSchema>, Body<InferRequestType<CompletionDecision>>>>,
    Assert<Mutual<z.input<typeof mergeGoalInputSchema>, Body<InferRequestType<OneGoal['merge']['$post']>>>>,
    Assert<Mutual<z.input<typeof moveGoalInputSchema>, Body<InferRequestType<OneGoal['move']['$post']>>>>,
    Assert<Mutual<z.input<typeof undoMoveGoalInputSchema>, Body<InferRequestType<Goals['undo-move']['$post']>>>>,
    Assert<Mutual<z.input<typeof resumeGoalInputSchema>, Body<InferRequestType<OneGoal['resume']['$post']>>>>,
    Assert<Mutual<z.input<typeof linkGoalTaskInputSchema>, Body<InferRequestType<OneGoal['tasks']['$post']>>>>,
    Assert<Mutual<z.input<typeof setGoalTaskTryInputSchema>, Body<InferRequestType<OneGoal['tasks'][':projectId'][':runId']['try']['$post']>>>>,
    Assert<Mutual<z.input<typeof goalTryVerdictInputSchema>, Body<InferRequestType<OneGoal['tasks'][':projectId'][':runId']['try-verdict']['$post']>>>>,
    Assert<Mutual<z.input<typeof completeGoalInputSchema>, Body<InferRequestType<OneGoal['done']['$post']>>>>,
    Assert<Mutual<z.input<typeof linkGoalRoutineInputSchema>, Body<InferRequestType<OneGoal['routines']['$post']>>>>,
    Assert<Mutual<z.input<typeof putManagerMemoryInputSchema>, Body<InferRequestType<OneGoal['memory'][':key']['$put']>>>>,
    Assert<Mutual<z.input<typeof sendGoalMessageInputSchema>, Body<InferRequestType<OneGoal['messages']['$post']>>>>,
    Assert<Mutual<z.input<typeof goalReviewReceiptInputSchema>, Body<InferRequestType<OneGoal['review-receipts'][':messageId']['$post']>>>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    type Wrong = Mutual<{ id: string }, { id: number }>;
    const wrong: Wrong = 'schema-is-wider';
    expect(wrong).toBe('schema-is-wider');
  });
});
