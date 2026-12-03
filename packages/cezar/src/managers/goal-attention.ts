import { supersededAskIds, type Goal, type GoalSummary, type ManagerMessage, type MergeProposalsMode } from '@open-mercato/cezar-contract';

import { goalRunTaskState, goalTaskPr, ownedGoalPrs, type GoalPrContext, type GoalRunsByProject } from './goal-prs.ts';
import type { GoalRoutineProjection } from './goal-routine-checklist.ts';
import { openAsk, type AskMessage } from './questions.ts';
import { withStackedAsksAll } from './stacked-asks.ts';

/** Goal-chat decisions. Workspace decisions and task questions come from the separate attention read. */
export function openGoalDecisions(messages: readonly ManagerMessage[], mergeStyle: MergeProposalsMode) {
  const cards = withStackedAsksAll(messages);
  const superseded = supersededAskIds(cards);
  return cards.flatMap<AskMessage | Extract<ManagerMessage, { kind: 'action' }>>((message) => {
    if (openAsk(message) && !superseded.has(message.id)) return [message];
    if (message.kind === 'action' && message.status === 'pending' && (message.action.type !== 'merge-pr' || mergeStyle !== 'off')) return [message];
    return [];
  });
}

/** Use only the scoped goal’s available runs and conversation. Forge readiness is verified separately. */
export function projectGoalAttention(
  goal: Goal,
  refs: readonly { projectId: string; runId: string }[],
  runsByProject: GoalRunsByProject,
  context: GoalPrContext | undefined,
  decisions: ReturnType<typeof openGoalDecisions>,
  routine?: GoalRoutineProjection,
): NonNullable<GoalSummary['attention']> {
  const attention: NonNullable<GoalSummary['attention']> = { unread: false, tasks: [], pullRequests: [], decisions: [] };
  const prs = new Set<string>();
  const projects = new Set(goal.projects);
  const routineQuestions = new Map<string, string | null>(
    routine?.tasks.map(({ projectId, runId }) => [`${projectId}/${runId}`, null]),
  );
  for (const item of routine?.items ?? []) {
    if (item.state === 'awaiting-you' && item.decision?.kind === 'task-question') {
      routineQuestions.set(`${item.task.projectId}/${item.task.runId}`, item.decision.requestId);
    }
  }
  for (const { projectId, runId } of refs) {
    if (projects.size > 0 && !projects.has(projectId)) continue;
    const runs = runsByProject.get(projectId);
    const run = runs?.get(runId);
    if (!run || run.archived) continue;
    const source = context?.get(projectId);
    const failed = run.status === 'failed' && goalRunTaskState(run, goalTaskPr(run, source)) === 'failed';
    const failure = run.worktreeLifecycle?.needsAttention ? 'worktree' : failed ? 'failed' : undefined;
    const routineQuestionId = routineQuestions.get(`${projectId}/${runId}`);
    attention.tasks.push({
      projectId, runId, ...(failure ? { failure } : {}),
      ...(routineQuestionId !== undefined ? { routineQuestionId } : {}),
    });
    if ((run.status === 'done' || failed) && run.finishedAt && (!run.seenAt || run.seenAt < run.finishedAt)) {
      attention.unread = true;
    }
    for (const pr of ownedGoalPrs(run, source, runs)) {
      if (!pr.url || pr.status === 'merged' || prs.has(pr.url)) continue;
      prs.add(pr.url);
      attention.pullRequests.push({ projectId, number: pr.number, url: pr.url });
    }
  }
  for (const message of decisions) {
    if (message.kind === 'action') attention.decisions.push({ messageId: message.id, kind: 'approval', title: 'Review approval' });
    else if (message.ask.questions[0]) attention.decisions.push({ messageId: message.id, kind: 'question', title: message.ask.questions[0].question });
  }
  return attention;
}
