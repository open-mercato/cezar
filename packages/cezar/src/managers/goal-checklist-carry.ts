import type { Goal, GoalTaskRef } from '@open-mercato/cezar-contract';

/**
 * The one-time checklist carry-over (spec 2026-12-17-goal-checklist-removal § Migration). Additive:
 * the old `checklist` stays on the goal, so a downgrade still shows it.
 */
export function carryOverChecklist(goal: Goal, at: string, maxTaskRefs = 2000): { goal: Goal; notStarted: string[] } {
  const taskRefs: GoalTaskRef[] = [...goal.taskRefs];
  const notStarted: string[] = [];
  const indexOf = (projectId: string, runId: string) => taskRefs.findIndex((ref) => ref.projectId === projectId && ref.runId === runId);
  for (const item of goal.checklist?.mine ?? []) {
    if (!item.task) {
      if (!item.done) notStarted.push(item.title);
      continue;
    }
    let index = indexOf(item.task.projectId, item.task.runId);
    if (index < 0) {
      if (taskRefs.length >= maxTaskRefs) continue;
      taskRefs.push({ projectId: item.task.projectId, runId: item.task.runId, linkedAt: item.addedAt ?? goal.updatedAt });
      index = taskRefs.length - 1;
    }
    const ref = taskRefs[index]!;
    const fromMessageIds = item.fromMessageId && !ref.fromMessageIds?.includes(item.fromMessageId)
      ? [...(ref.fromMessageIds ?? []), item.fromMessageId].slice(-20) : ref.fromMessageIds;
    taskRefs[index] = {
      ...ref,
      ...(fromMessageIds ? { fromMessageIds } : {}),
      // A task's own Try it (set after the removal) wins over the item's.
      ...(!ref.tryIt && item.tryIt ? { tryIt: item.tryIt, ...(item.tryVerdict ? { tryVerdict: item.tryVerdict } : {}) } : {}),
    };
  }
  return { goal: { ...goal, taskRefs, checklistCarriedAt: at }, notStarted };
}
