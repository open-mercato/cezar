import { delimiter } from 'node:path';
import type { AutomationDefinition } from '@open-mercato/cezar-contract';

/**
 * A routine's agent runs as a project task, not a manager turn, yet its prompt is written for the
 * manager it serves (a converted job calls `cez-manager`). This names that manager so the task's
 * agent gets the same address a job turn gets.
 */
export interface RoutineManager {
  managerId: string;
  goalId?: string;
  /** Where `cez-manager` lives (`ensureManagerShim`), when it could be written. */
  shimDir?: string;
  /** Sent as the turn token, so the server knows a routine's task from the user (`ManagerEngine.routineToken`). */
  token?: string;
}

export interface RoutineManagerLookup {
  automationId: string | undefined;
  automation: (id: string) => Pick<AutomationDefinition, 'report'> | undefined;
  goalServing: (automationId: string) => { managerId: string; goalId: string } | undefined;
  managerExists: (managerId: string) => boolean;
}

/** The goal that links the routine first, then the manager it reports to; nothing for a stray task. */
export function routineManagerOf(lookup: RoutineManagerLookup): Omit<RoutineManager, 'shimDir' | 'token'> | undefined {
  const { automationId } = lookup;
  if (!automationId) return undefined;
  const goal = lookup.goalServing(automationId);
  if (goal) return { managerId: goal.managerId, goalId: goal.goalId };
  const reportTo = lookup.automation(automationId)?.report?.managerId;
  return reportTo && lookup.managerExists(reportTo) ? { managerId: reportTo } : undefined;
}

/** The turn kind a routine's task names: the CLI refuses it a job run, and `--file` reads its own files. */
export const ROUTINE_TURN = 'routine';

/**
 * THE test for a routine's task, wherever an env is read (instructions, `cez-manager`, the dry-run mock
 * keeps a copy): a task id plus the routine turn kind. A manager turn sets its own kind and cannot rewrite
 * it, since its shell refuses any command not led by `cez-manager` (bash-policy.ts).
 */
export function isRoutineTaskEnv(env: Readonly<Record<string, string | undefined>> | undefined): boolean {
  return Boolean(env?.CEZ_TASK_ID) && env?.CEZ_MANAGER_TURN === ROUTINE_TURN;
}

/** What a job turn's env says about its manager (`engine.ts` turn env), with the routine's own token. */
export function routineManagerEnv(owner: RoutineManager, path: string | undefined): Record<string, string> {
  return {
    CEZ_MANAGER_ID: owner.managerId,
    CEZ_MANAGER_TURN: ROUTINE_TURN,
    CEZ_TURN_TRIGGER: ROUTINE_TURN,
    ...(owner.token ? { CEZ_MANAGER_TURN_TOKEN: owner.token } : {}),
    ...(owner.goalId ? { CEZ_GOAL_ID: owner.goalId } : {}),
    ...(owner.shimDir ? { PATH: path ? `${owner.shimDir}${delimiter}${path}` : owner.shimDir } : {}),
  };
}
