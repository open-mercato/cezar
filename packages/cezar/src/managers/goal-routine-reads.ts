import type { Goal, Manager, ManagerMessage } from '@open-mercato/cezar-contract';
import type { GoalsStore } from './goals-store.ts';
import { type GoalRunsByProject } from './goal-prs.ts';
import { goalRoutineInput, goalRoutineTasks } from './goal-routine-checklist.ts';
import { readProjectAutomationsFromDisk, type ProjectRoutineSource } from './routines.ts';

export type GoalRoutineMatch = { input: ReturnType<typeof goalRoutineInput>; matches: ReturnType<typeof goalRoutineTasks> };

/** Use only the requested goals' conversations and their linked projects' automation history. */
export function goalRoutineReads(
  manager: Manager,
  goals: readonly Goal[],
  store: GoalsStore,
  workspaceMessages: () => readonly ManagerMessage[],
) {
  const relevant = goals.filter((goal) => goal.routineRefs.length || goal.taskRefs.length);
  const workspace = relevant.length ? workspaceMessages() : [];
  const inputs = new Map(relevant.map((goal) => [
    goal.id, goalRoutineInput(manager, goal, store.allMessages(manager.id, goal.id), workspace),
  ]));
  const projectIds = new Set([...inputs.values()].flatMap((input) => [...input.projectIds]));
  return {
    projectIds,
    ready(goalId: string, runs: GoalRunsByProject): boolean {
      const input = inputs.get(goalId);
      return input !== undefined && [...input.projectIds].every((projectId) => runs.has(projectId));
    },
    match(sources: readonly ProjectRoutineSource[], runs: GoalRunsByProject): Map<string, GoalRoutineMatch> {
      const automationProjects = new Set([...inputs.values()].flatMap((input) => [...input.sources.keys()]));
      const logs = new Map(sources.filter((source) => automationProjects.has(source.projectId))
        .map((source) => [source.projectId, readProjectAutomationsFromDisk(source.dataDir).logs]));
      return new Map([...inputs].map(([id, input]) => [id, { input, matches: goalRoutineTasks(manager, input, runs, logs) }]));
    },
  };
}
