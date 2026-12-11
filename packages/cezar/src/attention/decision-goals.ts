import type { Goal, ManagerMessage, MergeProposalsMode, QuestionItem } from '@open-mercato/cezar-contract';
import { goalTaskPr, type GoalPrContext } from '../managers/goal-prs.ts';
import { effectiveMergeProposals, goalRunRefs } from '../managers/routines.ts';
import type { RunRecord } from '../runs/store.ts';

type Action = Extract<ManagerMessage, { kind: 'action' }>['action'];

/** Match the decisions shown by selectGoalDecisions in the goal reply box. */
export function attentionDecisionGoals(
  listGoals: ((managerId: string) => readonly Goal[]) | undefined,
  mergeMode: (managerId: string) => MergeProposalsMode | undefined,
  runs: ReadonlyMap<string, RunRecord>,
  prContext?: GoalPrContext,
) {
  const cached = new Map<string, readonly Goal[]>();
  const goalsOf = (managerId: string): readonly Goal[] => {
    const goals = cached.get(managerId) ?? listGoals?.(managerId) ?? [];
    cached.set(managerId, goals);
    return goals;
  };
  const matchingGoal = (
    managerId: string,
    matches: (key: string, projectId: string, prNumber: () => number | undefined) => boolean,
    visible: (goal: Goal) => boolean = () => true,
  ): string | undefined => {
    const goals = goalsOf(managerId).filter((goal) => visible(goal) && goalRunRefs(goal).some(({ projectId, runId }) => {
      const key = `${projectId}/${runId}`;
      const run = runs.get(key);
      return run && matches(key, projectId, () => goalTaskPr(run, prContext?.get(projectId))?.number);
    }));
    return goals.length === 1 ? goals[0]?.id : undefined;
  };
  return {
    question(item: QuestionItem): string | undefined {
      if (item.source.kind !== 'manager' || !item.about?.length) return undefined;
      const about = item.about;
      return matchingGoal(item.source.managerId, (key, _projectId, prNumber) =>
        about.some((ref) => 'task' in ref ? ref.task === key : 'pr' in ref && ref.pr === prNumber()),
      );
    },
    approval(managerId: string, action: Action): string | undefined {
      if (action.type === 'split' || action.type === 'handoff') {
        return goalsOf(managerId).find((goal) => goal.id === action.goalId)?.id;
      }
      if (action.type !== 'merge-pr') return undefined;
      const enabled = (goal: Goal) => effectiveMergeProposals({ mergeProposals: mergeMode(managerId) }, goal) !== 'off';
      if (action.goalId) {
        const direct = goalsOf(managerId).find((goal) => goal.id === action.goalId && enabled(goal));
        return direct?.id;
      }
      const matched = goalsOf(managerId).filter((goal) => {
        if (!enabled(goal)) return false;
        if (goal.checklist?.mine?.some((item) =>
          item.fixedIn?.goalPr?.projectId === action.projectId && item.fixedIn.goalPr.number === action.number)) {
          return true;
        }
        return goalRunRefs(goal).some(({ projectId, runId }) => {
          const run = runs.get(`${projectId}/${runId}`);
          return run && action.projectId === projectId && action.number === goalTaskPr(run, prContext?.get(projectId))?.number;
        });
      });
      return matched.length === 1 ? matched[0]?.id : undefined;
    },
  };
}
