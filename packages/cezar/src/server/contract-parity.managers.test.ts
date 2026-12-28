import type { InferRequestType, InferResponseType } from 'hono/client';
import { hc } from 'hono/client';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type {
  createManagerInputSchema,
  managerActionDecisionInputSchema,
  managerActionDecisionResponseSchema,
  managerResolveConflictsInputSchema,
  managerConnectorRetryInputSchema,
  managerResolveConflictsResponseSchema,
  managerActivityInputSchema,
  managerActivityResponseSchema,
  managerCancelTaskInputSchema,
  managerCancelTaskResponseSchema,
  managerFailureCallInputSchema,
  managerFailureCallResponseSchema,
  managerRetryTaskInputSchema,
  managerSwitchTaskInputSchema,
  managerCreateTaskInputSchema,
  managerFollowTaskInputSchema,
  managerGoalTaskInputSchema,
  managerGoalTaskResponseSchema,
  managerFollowTaskResponseSchema,
  managerPrWatchInputSchema,
  managerPrWatchListResponseSchema,
  managerPrWatchRemoveResponseSchema,
  managerPrWatchResponseSchema,
  managerConnectorsResponseSchema,
  managerMemoryCompactionSchema,
  managerMemoryResponseSchema,
  managerCreateTaskResponseSchema,
  managerListResponseSchema,
  managerMessagesResponseSchema,
  managerOkResponseSchema,
  managerJobRunResponseSchema,
  managerSendResponseSchema,
  managerProposeActionInputSchema,
  managerProposeActionResponseSchema,
  managerSnapshotSchema,
  managerSummarySchema,
  managerTaskDetailSchema,
  managerTaskFilesSchema,
  managerTaskLogSchema,
  managerTaskMessageInputSchema,
  managerTaskMessageResponseSchema,
  mergeWorkspaceInputSchema,
  mergeWorkspaceResponseSchema,
  putManagerMemoryInputSchema,
  sayRouteInputSchema,
  sayRouteResponseSchema,
  sendManagerMessageInputSchema,
  undoMergeWorkspaceInputSchema,
  undoMergeWorkspaceResponseSchema,
  updateManagerInputSchema,
} from '@open-mercato/cezar-contract';
import type { AppType } from './app-type.ts';

/** `packages/contract/src/managers.ts` must describe EXACTLY what the routes send and accept, both
 *  directions (same guard as `contract-parity.dispatch.test.ts`). Enforced by `npm run typecheck`. */
describe('src/contract/managers.ts matches the managers routes exactly', () => {
  const client = hc<AppType>('http://127.0.0.1');

  type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : 'route-is-wider') : 'schema-is-wider';
  type Assert<T extends true> = T;

  type Managers = typeof client.api.v1.workspace.managers;
  type One = Managers[':id'];
  type Say = typeof client.api.v1.workspace.say;
  type Ok = z.infer<typeof managerOkResponseSchema>;
  type Body<R extends { json: unknown }> = R['json'];

  type _Checks = [
    Assert<Mutual<z.infer<typeof managerListResponseSchema>, InferResponseType<Managers['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSummarySchema>, InferResponseType<Managers['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerSummarySchema>, InferResponseType<One['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSummarySchema>, InferResponseType<One['$patch'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMessagesResponseSchema>, InferResponseType<One['messages']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSendResponseSchema>, InferResponseType<One['messages']['$post'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['stop']['$post'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['check']['$post'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['read']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerConnectorsResponseSchema>, InferResponseType<One['connectors']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerConnectorsResponseSchema>, InferResponseType<One['connectors']['refresh']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<One['memory']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryCompactionSchema>, InferResponseType<One['memory']['compact']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<One['memory'][':key']['$put'], 200>>>,
    Assert<Mutual<z.input<typeof putManagerMemoryInputSchema>, Body<InferRequestType<One['memory'][':key']['$put']>>>>,
    Assert<Mutual<z.infer<typeof managerMemoryResponseSchema>, InferResponseType<One['memory'][':key']['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerActionDecisionResponseSchema>, InferResponseType<One['actions'][':actionId']['decision']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerResolveConflictsResponseSchema>, InferResponseType<One['actions'][':actionId']['resolve-conflicts']['$post'], 200>>>,
    Assert<Mutual<Ok, InferResponseType<One['connector-retry']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerSnapshotSchema>, InferResponseType<One['snapshot']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerTaskDetailSchema>, InferResponseType<One['task']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerTaskFilesSchema>, InferResponseType<One['task-files']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerTaskLogSchema>, InferResponseType<One['task-log']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCreateTaskResponseSchema>, InferResponseType<One['tasks']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerTaskMessageResponseSchema>, InferResponseType<One['task-message']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerFollowTaskResponseSchema>, InferResponseType<One['follows']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerPrWatchResponseSchema>, InferResponseType<One['pr-watches']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerPrWatchListResponseSchema>, InferResponseType<One['pr-watches']['$get'], 200>>>,
    Assert<Mutual<z.infer<typeof managerPrWatchRemoveResponseSchema>, InferResponseType<One['pr-watches'][':watchId']['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerGoalTaskResponseSchema>, InferResponseType<One['goal-task']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCancelTaskResponseSchema>, InferResponseType<One['task-cancel']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerFailureCallResponseSchema>, InferResponseType<One['failure-call']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCreateTaskResponseSchema>, InferResponseType<One['task-switch']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerCreateTaskResponseSchema>, InferResponseType<One['task-retry']['$post'], 201>>>,
    Assert<Mutual<z.infer<typeof managerProposeActionResponseSchema>, InferResponseType<One['actions']['$post'], 201>>>,
    Assert<Mutual<Ok, InferResponseType<One['jobs'][':jobId']['$delete'], 200>>>,
    Assert<Mutual<z.infer<typeof managerJobRunResponseSchema>, InferResponseType<One['jobs'][':jobId']['run']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof managerActivityResponseSchema>, InferResponseType<Managers['activity']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof mergeWorkspaceResponseSchema>, InferResponseType<One['merge']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof undoMergeWorkspaceResponseSchema>, InferResponseType<Managers['undo-merge']['$post'], 200>>>,
    Assert<Mutual<z.infer<typeof sayRouteResponseSchema>, InferResponseType<Say['route']['$post'], 200>>>,

    Assert<Mutual<z.input<typeof createManagerInputSchema>, Body<InferRequestType<Managers['$post']>>>>,
    Assert<Mutual<z.input<typeof updateManagerInputSchema>, Body<InferRequestType<One['$patch']>>>>,
    Assert<Mutual<z.input<typeof sendManagerMessageInputSchema>, Body<InferRequestType<One['messages']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerActionDecisionInputSchema>, Body<InferRequestType<One['actions'][':actionId']['decision']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerResolveConflictsInputSchema>, Body<InferRequestType<One['actions'][':actionId']['resolve-conflicts']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerConnectorRetryInputSchema>, Body<InferRequestType<One['connector-retry']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerCreateTaskInputSchema>, Body<InferRequestType<One['tasks']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerTaskMessageInputSchema>, Body<InferRequestType<One['task-message']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerFollowTaskInputSchema>, Body<InferRequestType<One['follows']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerPrWatchInputSchema>, Body<InferRequestType<One['pr-watches']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerGoalTaskInputSchema>, Body<InferRequestType<One['goal-task']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerCancelTaskInputSchema>, Body<InferRequestType<One['task-cancel']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerFailureCallInputSchema>, Body<InferRequestType<One['failure-call']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerSwitchTaskInputSchema>, Body<InferRequestType<One['task-switch']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerRetryTaskInputSchema>, Body<InferRequestType<One['task-retry']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerProposeActionInputSchema>, Body<InferRequestType<One['actions']['$post']>>>>,
    Assert<Mutual<z.input<typeof managerActivityInputSchema>, Body<InferRequestType<Managers['activity']['$post']>>>>,
    Assert<Mutual<z.input<typeof mergeWorkspaceInputSchema>, Body<InferRequestType<One['merge']['$post']>>>>,
    Assert<Mutual<z.input<typeof undoMergeWorkspaceInputSchema>, Body<InferRequestType<Managers['undo-merge']['$post']>>>>,
    Assert<Mutual<z.input<typeof sayRouteInputSchema>, Body<InferRequestType<Say['route']['$post']>>>>,
  ];

  it('is enforced by tsc, not at runtime', () => {
    type Wrong = Mutual<{ id: string }, { id: number }>;
    const wrong: Wrong = 'schema-is-wider';
    expect(wrong).toBe('schema-is-wider');
  });
});
