import { isReviewPreview, MERGE_PROPOSALS_OFF_RESULT, reviewAskIsSuccessor, reviewCardMatchesGoal, supersededAskIds, type Goal, type GoalSummary, type GoalTaskEntry, type ManagerMessage, type MergeProposalsMode } from '@open-mercato/cezar-contract';

import { openTaskAsks } from '../runs/task-asks.ts';
import { isReviewQuestion } from '../runs/task-drafts.ts';
import type { RunRecord } from '../runs/store.ts';
import { goalRunTaskState, goalTaskPr, ownedGoalPrs, type GoalPrContext, type GoalRunsByProject } from './goal-prs.ts';
import type { GoalRoutineProjection } from './goal-routine-checklist.ts';
import { aboutPrProjects, openAsk, type AskMessage } from './questions.ts';
import { withStackedAsksAll } from './stacked-asks.ts';

type GoalDecision = AskMessage | Extract<ManagerMessage, { kind: 'action' }>;

/** The open or pending cards from one chat, with superseded and skipped (item-cfec0d) cards removed. */
export function openGoalDecisions(messages: readonly ManagerMessage[], mergeStyle: MergeProposalsMode, skipped?: (message: ManagerMessage) => boolean): GoalDecision[] {
  const cards = withStackedAsksAll(messages);
  const superseded = supersededAskIds(cards);
  return cards.flatMap<GoalDecision>((message) => {
    if (skipped?.(message)) return [];
    if (openAsk(message) && !superseded.has(message.id)) return [message];
    if (message.kind === 'action' && message.status === 'pending' && (message.action.type !== 'merge-pr' || mergeStyle !== 'off')) return [message];
    return [];
  });
}

function relaysOpenTaskAsk(run: RunRecord | undefined, id: string, reviewAskedAt?: string): boolean {
  if (!run) return false;
  const asks = run.asks ?? [];
  if (openTaskAsks(asks).some((ask) => ask.requestId === id || ask.cardId === id
    || (reviewAskedAt !== undefined && reviewAskIsSuccessor(asks, id, ask.requestId, reviewAskedAt)))) return true;
  // Older dispatch Guard cards may only have a pending ask. A closed record takes precedence.
  const pending = run.dispatch?.pendingAsk;
  return pending?.requestId === id && pending.questions.length > 0 && !asks.some((ask) => ask.requestId === id || ask.cardId === id);
}

interface WorkspaceDecisions {
  decisions: readonly GoalDecision[];
  mergeStyle: MergeProposalsMode;
  projects: readonly string[];
}

/** Use only the scoped goal’s available runs and conversation. Forge readiness is verified separately. */
export function projectGoalAttention(
  goal: Goal,
  refs: readonly { projectId: string; runId: string }[],
  runsByProject: GoalRunsByProject,
  context: GoalPrContext | undefined,
  decisions: readonly GoalDecision[],
  routine?: GoalRoutineProjection,
  workspace?: WorkspaceDecisions,
): NonNullable<GoalSummary['attention']> {
  const openCards = { questions: 0, approvals: 0 };
  const attention: NonNullable<GoalSummary['attention']> = { unread: false, tasks: [], pullRequests: [], decisions: [] };
  const prs = new Set<string>();
  const projects = new Set(goal.projects);
  const goalRuns = new Map<string, RunRecord>();
  const goalTasks: Pick<GoalTaskEntry, 'projectId' | 'runId' | 'prNumber' | 'prUrl'>[] = [];
  const prProjects = new Map<number, Set<string>>();
  const routineQuestions = new Map<string, string | null>(
    routine?.tasks.map(({ projectId, runId }) => [`${projectId}/${runId}`, null]),
  );
  for (const item of routine?.items ?? []) {
    if (item.task && item.state === 'awaiting-you' && item.decision?.kind === 'task-question') {
      routineQuestions.set(`${item.task.projectId}/${item.task.runId}`, item.decision.requestId);
    }
  }
  for (const { projectId, runId } of refs) {
    if (projects.size > 0 && !projects.has(projectId)) continue;
    const runs = runsByProject.get(projectId);
    const run = runs?.get(runId);
    if (!run || run.archived) continue;
    goalRuns.set(`${projectId}/${runId}`, run);
    const source = context?.get(projectId);
    const taskPr = run.status === 'failed' || workspace?.decisions.length ? goalTaskPr(run, source) : undefined;
    if (workspace?.decisions.length) {
      goalTasks.push({ projectId, runId, ...(taskPr ? { prNumber: taskPr.number, prUrl: taskPr.url } : {}) });
    }
    if (taskPr) {
      const owners = prProjects.get(taskPr.number) ?? new Set<string>();
      owners.add(projectId);
      prProjects.set(taskPr.number, owners);
    }
    const failed = run.status === 'failed' && goalRunTaskState(run, taskPr) === 'failed';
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
<<<<<<< HEAD
  for (const item of goal.checklist?.mine ?? []) {
    const goalPr = item.fixedIn?.goalPr;
    if (!goalPr || (projects.size > 0 && !projects.has(goalPr.projectId))) continue;
    const owners = prProjects.get(goalPr.number) ?? new Set<string>();
    owners.add(goalPr.projectId);
    prProjects.set(goalPr.number, owners);
  }
  for (const message of decisions) {
    if (message.kind === 'action') attention.decisions.push({ messageId: message.id, kind: 'approval', title: 'Review approval' });
    else if (message.ask.questions[0]) attention.decisions.push({ messageId: message.id, kind: 'question', title: message.ask.questions[0].question });
  }
=======
>>>>>>> 2a35eec (fix(questions): dismiss pinned questions and close stale goal cards (#3106))
  // Linked task questions remain navigation targets. Only their live relay in chat counts here.
  const counted = new Set<string>();
  const count = (message: GoalDecision, inGoalChat: boolean) => {
    if (counted.has(message.id)) return;
    if (message.kind === 'action') {
      const { action } = message;
      if (message.result === MERGE_PROPOSALS_OFF_RESULT) return;
      const scoped = action.type === 'split' || action.type === 'handoff'
        ? action.goalId === goal.id
        : action.type === 'merge-pr' && workspace?.mergeStyle !== 'off' && (action.goalId
          ? action.goalId === goal.id
          : prProjects.get(action.number)?.has(action.projectId));
      if (!inGoalChat && !scoped) return;
      openCards.approvals += 1;
    } else {
      if (!message.ask.questions.length) return;
      const about = message.ask.about ?? [];
      const relays = about.flatMap((ref) => 'task' in ref && ref.ask ? [{ task: ref.task, ask: ref.ask }] : []);
      const workspaceReview = !inGoalChat && isReviewPreview(message.ask.preview);
      if (workspaceReview && !reviewCardMatchesGoal(message, goalTasks)) return;
      if (relays.length > 0) {
        const reviewAskedAt = isReviewQuestion(message.ask) ? message.at : undefined;
        if (!relays.some(({ task, ask }) => relaysOpenTaskAsk(goalRuns.get(task), ask, reviewAskedAt))) return;
      } else if (!inGoalChat && !workspaceReview && !about.some((ref) => {
        if ('task' in ref) return goalRuns.has(ref.task);
        if (!('pr' in ref)) return false;
        const named = aboutPrProjects(message, ref.pr);
        const scopedProjects = named.size > 0 ? named : workspace?.projects.length === 1 ? workspace.projects : [];
        return [...scopedProjects].some((projectId) => prProjects.get(ref.pr)?.has(projectId));
      })) return;
      openCards.questions += 1;
    }
    counted.add(message.id);
    if (inGoalChat) {
      attention.decisions.push(message.kind === 'action'
        ? { messageId: message.id, kind: 'approval', title: 'Review approval' }
        : { messageId: message.id, kind: 'question', title: message.ask.questions[0]!.question });
    }
  };
  for (const message of decisions) count(message, true);
  for (const message of workspace?.decisions ?? []) count(message, false);
  return { ...attention, openCards: { ...openCards, messageIds: [...counted] } };
}
