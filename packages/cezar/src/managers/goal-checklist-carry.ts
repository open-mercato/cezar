import type { Goal, GoalTaskRef } from '@open-mercato/cezar-contract';

/** Cap on a task ref's `fromMessageIds` (contract `goalTaskRefSchema`). Here, not in goals-store, so the two modules import one way only. */
export const GOAL_TASK_FROM_MESSAGES_MAX = 20;

/**
 * The one-time checklist carry-over (spec 2026-12-17-goal-checklist-removal § Migration). Additive:
 * the old `checklist` stays on the goal, so a downgrade still shows it.
 */
export function carryOverChecklist(goal: Goal, at: string): { goal: Goal; notStarted: string[] } {
  const taskRefs: GoalTaskRef[] = [...goal.taskRefs];
  const notStarted: string[] = [];
  const indexOf = (projectId: string, runId: string) => taskRefs.findIndex((ref) => ref.projectId === projectId && ref.runId === runId);
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task) {
      if (!item.done) notStarted.push(item.title);
      continue;
    }
    // Only the goal's own tasks carry anything over. An item's task the goal never linked was a
    // dispatched child or another goal's task, hidden before the removal; linking it here put
    // empty rows in the branch list.
    const index = indexOf(item.task.projectId, item.task.runId);
    if (index < 0) continue;
    const ref = taskRefs[index]!;
    const fromMessageIds = item.fromMessageId && !ref.fromMessageIds?.includes(item.fromMessageId)
      ? [...(ref.fromMessageIds ?? []), item.fromMessageId].slice(-GOAL_TASK_FROM_MESSAGES_MAX) : ref.fromMessageIds;
    taskRefs[index] = {
      ...ref,
      ...(fromMessageIds ? { fromMessageIds } : {}),
      // A task's own Try it (set after the removal) wins over the item's.
      ...(!ref.tryIt && item.tryIt ? { tryIt: item.tryIt, ...(item.tryVerdict ? { tryVerdict: item.tryVerdict } : {}) } : {}),
    };
  }
  return { goal: { ...goal, taskRefs, checklistCarriedAt: at, checklistCarryRepairedAt: at }, notStarted };
}

/**
 * Undoes what the first carry-over added: a link per item task the goal did not hold, stamped
 * with the item's `addedAt`. An item without one is skipped: its fallback stamp, the goal's
 * `updatedAt`, is also the `linkedAt` of whatever the user linked last, a real branch.
 */
export function repairChecklistCarry(goal: Goal, at: string): Goal {
  const carried = new Set<string>();
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task || !item.addedAt) continue;
    carried.add(`${item.task.projectId}/${item.task.runId}@${item.addedAt}`);
  }
  const taskRefs = goal.taskRefs.filter((ref) => ref.job || !carried.has(`${ref.projectId}/${ref.runId}@${ref.linkedAt}`));
  return { ...goal, taskRefs, checklistCarryRepairedAt: at };
}
