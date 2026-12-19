import type { GoalTaskEntry } from '@open-mercato/cezar-contract';

const needsYou = (task: GoalTaskEntry) => task.taskState === 'waiting_on_you' || task.taskState === 'failed';

/** A goal's branches as the prompt lists them: dispatched children fold under their lead, needs-you first. */
export function goalBranches(tasks: readonly GoalTaskEntry[]): GoalTaskEntry[] {
  return tasks.filter((task) => !task.leadRunId && !task.archived && !task.viaRoutine)
    .sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)) || b.lastActivityAt.localeCompare(a.lastActivityAt));
}

/** What a branch needs from the user, or undefined. */
export function branchNeeds(task: GoalTaskEntry): string | undefined {
  if (task.taskState === 'waiting_on_you') return 'needs you';
  if (task.taskState === 'failed') return 'failed';
  if (task.prNumber === undefined && task.hasBranchChanges && task.taskState === 'done' && !task.landed) return 'no PR yet';
  return undefined;
}

export function describeBranch(task: GoalTaskEntry): string {
  const pr = (task.prNumber !== undefined ? `PR #${task.prNumber} ${task.prStatus ?? 'open'}` : task.landed ? 'landed' : 'no PR')
    + (task.earlierPrs?.length ? ` (earlier ${task.earlierPrs.map((p) => `PR #${p.number}${p.status ? ` ${p.status}` : ''}`).join(', ')})` : '');
  const needs = branchNeeds(task);
  return `${task.title}  [[task:${task.projectId}/${task.runId}]]  ${task.branch ? `branch ${task.branch}, ` : ''}${pr}, ${task.taskState.replace(/_/g, ' ')}`
    + (needs ? `  needs: ${needs}` : '')
    + (task.tryIt ? `  ready to try: ${task.tryIt.target}` : '')
    + (task.tryVerdict ? `  (user: ${task.tryVerdict.verdict === 'good' ? 'looks good' : `not yet${task.tryVerdict.note ? ` — ${task.tryVerdict.note}` : ''}`})` : '');
}
