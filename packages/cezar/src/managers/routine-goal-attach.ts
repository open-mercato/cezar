import { randomUUID } from 'node:crypto';
import type { Goal, Manager } from '@open-mercato/cezar-contract';
import { isQuickTasksGoal, routineIdOf } from '@open-mercato/cezar-contract';
import type { GoalsStore } from './goals-store.ts';
import type { ManagerStore } from './store.ts';

const ROUTINE_STOP = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'check', 'checks', 'do', 'does', 'each',
  'every', 'for', 'from', 'get', 'has', 'have', 'hour', 'hours', 'in', 'into', 'is', 'it', 'its',
  'keep', 'make', 'my', 'new', 'of', 'on', 'only', 'or', 'our', 'out', 'run', 'runs', 'should',
  'that', 'the', 'their', 'them', 'this', 'time', 'to', 'up', 'watch', 'what', 'when', 'with', 'your',
]);

function routineTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/)) {
    if (raw.length < 2 || /^\d+$/.test(raw) || ROUTINE_STOP.has(raw)) continue;
    const stemmed = raw.length > 4 && raw.endsWith('s') && !raw.endsWith('ss') ? raw.slice(0, -1) : raw;
    if (!ROUTINE_STOP.has(stemmed)) out.add(stemmed);
  }
  return out;
}

export interface AttachedRoutineEntry {
  jobId: string;
  routineName: string;
  goalId: string;
  goalTitle: string;
  createdGoal: boolean;
}

/**
 * Find the active goal that clearly fits a routine by name and prompt (prototype `goalForRoutine`,
 * commit db1751622): strong word overlap on title/purpose (≥ 2 shared topic words, or a direct
 * title containment). Returns undefined when no existing active goal clearly fits.
 */
export function findFittingGoalForRoutine(
  goals: readonly Goal[],
  routineName: string,
  routinePrompt: string,
): Goal | undefined {
  const active = goals.filter((goal) => goal.status !== 'done');
  if (active.length === 0) return undefined;
  const routineWords = routineTerms(`${routineName} ${routinePrompt}`);
  const normRoutine = `${routineName} ${routinePrompt}`.toLowerCase();
  let best: { goal: Goal; score: number } | undefined;

  for (const goal of active) {
    const titleWords = routineTerms(goal.title);
    const purposeWords = routineTerms(goal.purpose ?? '');
    let score = 0;
    for (const w of routineWords) {
      if (titleWords.has(w)) score += 3;
      else if (purposeWords.has(w)) score += 1;
    }
    const normTitle = goal.title.trim().toLowerCase();
    if (normTitle.length >= 4 && normRoutine.includes(normTitle)) score += 5;
    if (score >= 5 && (!best || score > best.score)) {
      best = { goal, score };
    }
  }
  return best?.goal;
}

function tidyRoutineGoalTitle(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Recurring routine';
  return trimmed.slice(0, 160);
}

/**
 * Attach every workspace-level routine (`manager.jobs` not yet linked to any goal) to the active
 * goal it clearly fits by name and prompt, or into a new recurring goal named after it. Posts one
 * quiet notice in each touched goal and one summary line in the workspace chat listing what moved.
 */
export function attachWorkspaceRoutinesToGoals(
  managerStore: Pick<ManagerStore, 'get' | 'messages' | 'nextSeq' | 'persistMessage'>,
  goalsStore: GoalsStore,
  managerId: string,
  at: string,
): AttachedRoutineEntry[] {
  const manager: Manager | undefined = managerStore.get(managerId);
  if (!manager || manager.jobs.length === 0) return [];

  const goals = goalsStore.list(managerId);
  const linked = new Set<string>();
  for (const goal of goals) {
    for (const ref of goal.routineRefs) {
      linked.add(routineIdOf(ref));
    }
  }

  const loose = manager.jobs.filter((job) => !linked.has(routineIdOf({ kind: 'manager-job', jobId: job.id })));
  if (loose.length === 0) return [];

  const moved: AttachedRoutineEntry[] = [];
  for (const job of loose) {
    const currentGoals = goalsStore.list(managerId);
    const fit = findFittingGoalForRoutine(currentGoals, job.name, job.prompt);
    let targetGoal: Goal;
    let createdGoal = false;
    if (fit) {
      targetGoal = fit;
    } else {
      const title = tidyRoutineGoalTitle(job.name);
      const projects = Array.isArray(manager.projects) && manager.projects.length > 0 ? manager.projects.slice(0, 1) : undefined;
      targetGoal = goalsStore.create(
        managerId,
        {
          title,
          kind: 'ongoing',
          purpose: `Runs “${job.name}” and keeps its results in one place.`,
          ...(projects ? { projects } : {}),
        },
        at,
      );
      createdGoal = true;
    }
    goalsStore.linkRoutine(managerId, targetGoal.id, { kind: 'manager-job', jobId: job.id }, at);
    goalsStore.appendQuietNote(
      managerId,
      targetGoal.id,
      `“${job.name}” belongs to this goal now. Routines always live inside a goal.`,
      at,
    );
    moved.push({
      jobId: job.id,
      routineName: job.name,
      goalId: targetGoal.id,
      goalTitle: targetGoal.title,
      createdGoal,
    });
  }

  if (moved.length > 0) {
    const summary = moved.map((entry) => `${entry.routineName} → ${entry.goalTitle}`).join('; ');
    managerStore.persistMessage(managerId, {
      id: randomUUID(),
      seq: managerStore.nextSeq(managerId),
      at,
      kind: 'notice',
      text: `Moved ${moved.length} workspace ${moved.length === 1 ? 'routine' : 'routines'} into goals: ${summary}.`,
    });
  }

  return moved;
}

/**
 * Repair for jobs approved without a goal (an `add-job` from the workspace chat before `--goal`): link each
 * loose job to the one active recurring goal with no routines yet that clearly fits it. Never creates a goal,
 * never moves a linked job, and links at most one job per goal. `onlyJobId` limits it to one new job.
 */
export function linkLooseJobsToRoutineGoals(
  managerStore: Pick<ManagerStore, 'get'>,
  goalsStore: GoalsStore,
  managerId: string,
  at: string,
  onlyJobId?: string,
): Array<{ jobId: string; goalId: string }> {
  const manager = managerStore.get(managerId);
  if (!manager || manager.jobs.length === 0) return [];
  const goals = goalsStore.list(managerId);
  const linked = new Set(goals.flatMap((goal) => goal.routineRefs.map((ref) => routineIdOf(ref))));
  let candidates = goals.filter((goal) =>
    goal.kind === 'ongoing' && goal.status === 'active' && goal.routineRefs.length === 0 && !isQuickTasksGoal(goal));
  const out: Array<{ jobId: string; goalId: string }> = [];
  for (const job of manager.jobs) {
    if (candidates.length === 0) break;
    if (onlyJobId && job.id !== onlyJobId) continue;
    if (linked.has(routineIdOf({ kind: 'manager-job', jobId: job.id }))) continue;
    const fit = findFittingGoalForRoutine(candidates, job.name, job.prompt);
    if (!fit) continue;
    const updated = goalsStore.linkRoutine(managerId, fit.id, { kind: 'manager-job', jobId: job.id }, at);
    if (!updated || 'error' in updated) continue;
    goalsStore.appendQuietNote(managerId, fit.id, `“${job.name}” runs for this goal.`, at);
    candidates = candidates.filter((goal) => goal.id !== fit.id);
    out.push({ jobId: job.id, goalId: fit.id });
  }
  return out;
}

/** Workspace UI state key: set once the boot repair below has run, so it never runs again (#2761). */
export const ROUTINE_JOB_REPAIR_KEY = 'routineJobRepairAt';

/**
 * The one-time boot repair for jobs approved without a goal before add-job carried one. Runs in the
 * new view only and records itself, so a routine the user later moved out of its goal stays moved.
 */
export async function repairLooseJobsOnce(deps: {
  readState: () => Promise<Record<string, unknown>>;
  markDone: (at: string) => Promise<unknown>;
  managerStore: Pick<ManagerStore, 'get' | 'list'>;
  goalsStore: GoalsStore;
  at: string;
}): Promise<Array<{ jobId: string; goalId: string }> | undefined> {
  const state = await deps.readState();
  if (state.view !== 'new' || state[ROUTINE_JOB_REPAIR_KEY]) return undefined;
  const linked = deps.managerStore.list().flatMap((manager) => linkLooseJobsToRoutineGoals(deps.managerStore, deps.goalsStore, manager.id, deps.at));
  await deps.markDone(deps.at);
  return linked;
}
