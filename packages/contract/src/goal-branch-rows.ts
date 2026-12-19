/**
 * A goal's branch rows and what each needs from the user (item-879fef), shared by the goal panel and
 * the server's For you list (spec 2026-12-18-for-you-next-up) so both read one rule. Pure: no I/O.
 */
import type { GoalTaskEntry } from './goals.ts';
import { waitBeganAfter } from './task-state.ts';

type Task = GoalTaskEntry;

/** What a settled branch needs next (item-5a5a86); a working task needs nothing. */
export type BranchNeed = 'resolve-conflicts' | 'fix-checks' | 'create-pr';

export interface GoalBranchRow<T extends Task = Task> {
  /** Stable key: `${projectId}#${prNumber}` for PR-backed branches, else `${projectId}:${branch}`. */
  key: string;
  /** Representative implementing task for this branch/PR. */
  task: T;
  /** Folded review tasks on the same PR, newest first. */
  reviews: T[];
  /** Every non-archived task folded into this row, newest first. */
  allTasks: T[];
  /** Newest activity across folded tasks, used to sort rows newest first. */
  lastActivityAt: string;
}

const REVIEW_WORKFLOW_RE = /review/i;
const FIX_REVIEW_TITLE_RE = /^fix review\b/i;

export function isReviewTask(task: Pick<Task, 'workflow' | 'title'>): boolean {
  return REVIEW_WORKFLOW_RE.test(task.workflow) || /^(re-?)?review\b/i.test(task.title.trim());
}

export const goalPrKey = (task: Pick<Task, 'projectId' | 'prNumber'>) => `${task.projectId}#${task.prNumber}`;

const isLiveStatus = (status: Task['status']) => status === 'running' || status === 'queued' || status === 'waiting';

/** The one thing a settled branch needs next, if any. `pr` overrides the task's cached PR read. */
export function branchNeed(task: Task, pr: { status?: Task['prStatus'] | undefined; conflicting?: boolean | undefined } = {}): BranchNeed | undefined {
  if (isLiveStatus(task.status) || task.landed || !task.branch) return undefined;
  if (task.prNumber !== undefined) {
    const status = pr.status ?? task.prStatus;
    if (status === 'merged' || status === 'closed') return undefined;
    if (pr.conflicting === true) return 'resolve-conflicts';
    if (status === 'checks-failing') return 'fix-checks';
    return undefined;
  }
  return task.hasBranchChanges === true && (task.status === 'review' || task.status === 'done') ? 'create-pr' : undefined;
}

/**
 * The task works again after its own PR ended: queued or running, or a wait that began after the
 * PR's end (a continuation asking something). A wait from before the end is stale, or the end is
 * not recorded yet: the PR speaks. Shared by the goal panel and the chat chips.
 */
export function liveAfterPrEnd(task: Pick<Task, 'taskState' | 'archived' | 'prEndedAt' | 'waitingSince' | 'awaitingAnswerSince' | 'finishedAt'>): boolean {
  if (task.archived) return false;
  if (task.taskState === 'queued' || task.taskState === 'in_progress') return true;
  // The server's own rule (`supersedingPrEnd`), so the two cannot drift.
  return task.taskState === 'waiting_on_you' && task.prEndedAt !== undefined && waitBeganAfter(task, task.prEndedAt);
}

const byNewest = (a: Task, b: Task) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);

function pickBranchMain<T extends Task>(candidates: readonly T[]): T | undefined {
  return (
    candidates.find((t) => t.hasBranchChanges === true && !FIX_REVIEW_TITLE_RE.test(t.title.trim()))
    ?? candidates.find((t) => t.hasBranchChanges === true)
    ?? candidates.find((t) => t.hasBranchChanges !== false && !FIX_REVIEW_TITLE_RE.test(t.title.trim()))
    ?? candidates.find((t) => t.hasBranchChanges !== false)
    ?? candidates.find((t) => !FIX_REVIEW_TITLE_RE.test(t.title.trim()))
    ?? candidates[0]
  );
}

const hasLiveWorktree = (task: Task) =>
  task.hasWorktree === true
  && !isReviewTask(task)
  && !task.landed
  && task.status !== 'failed'
  && task.status !== 'cancelled'
  && task.taskState !== 'failed'
  && task.taskState !== 'cancelled';

/**
 * Collapses goal tasks into one row per real branch/PR:
 * - Tasks sharing a PR fold into one row led by the implementing task; review tasks fold under it.
 * - Review-only PRs (no implementing branch with changes) are omitted.
 * - Tasks without a PR appear when their branch has changes (commits ahead of its base or
 *   uncommitted work) or still has a live non-review worktree on disk (e.g. a long-lived local
 *   worktree sitting on its base branch with no diff).
 * - A dispatched child (`leadRunId`) never makes a row: it folds into its lead's row.
 */
export function groupGoalBranches<T extends Task>(tasks: readonly T[]): GoalBranchRow<T>[] {
  const byPr = new Map<string, T[]>();
  const byBranch = new Map<string, T[]>();
  const children: T[] = [];
  for (const task of tasks) {
    if (task.archived) continue;
    if (task.leadRunId) {
      children.push(task);
      continue;
    }
    if (task.prNumber !== undefined) {
      const prKey = goalPrKey(task);
      const bucket = byPr.get(prKey);
      if (bucket) bucket.push(task);
      else byPr.set(prKey, [task]);
    } else if (task.branch) {
      const branchKey = `${task.projectId}:${task.branch}`;
      const bucket = byBranch.get(branchKey);
      if (bucket) bucket.push(task);
      else byBranch.set(branchKey, [task]);
    }
  }

  const rows: GoalBranchRow<T>[] = [];
  for (const [prKey, bucket] of byPr) {
    const sorted = [...bucket].sort(byNewest);
    const nonReviewWithBranch = sorted.filter((t) => Boolean(t.branch) && !isReviewTask(t));
    const reviews = sorted.filter((t) => isReviewTask(t));
    const main = pickBranchMain(nonReviewWithBranch) ?? reviews.find((t) => Boolean(t.branch) && t.hasBranchChanges === true);
    if (!main) continue;
    rows.push({
      key: prKey,
      task: main,
      reviews: reviews.filter((t) => t.runId !== main.runId || t.projectId !== main.projectId),
      allTasks: sorted,
      lastActivityAt: sorted[0]!.lastActivityAt,
    });
  }

  for (const [branchKey, bucket] of byBranch) {
    const sorted = [...bucket].sort(byNewest);
    const main = pickBranchMain(sorted.filter((t) => t.hasBranchChanges === true || hasLiveWorktree(t)));
    if (!main) continue;
    rows.push({ key: branchKey, task: main, reviews: [], allTasks: sorted, lastActivityAt: sorted[0]!.lastActivityAt });
  }

  for (const child of children) {
    const lead = rows.find((row) => row.allTasks.some((t) => t.projectId === child.projectId && t.runId === child.leadRunId));
    if (lead) lead.allTasks = [...lead.allTasks, child];
  }
  return rows.sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt));
}

export interface BranchNeedingYou<T extends Task = Task> {
  row: GoalBranchRow<T>;
  /** The task the row opens: a review waiting on the user, else the branch's own task. */
  task: T;
  need: BranchNeed | 'waiting';
}

/** The goal's branches whose next step is the user's, newest activity first. */
export function branchesNeedingYou<T extends Task>(tasks: readonly T[]): BranchNeedingYou<T>[] {
  return groupGoalBranches(tasks).flatMap((row): BranchNeedingYou<T>[] => {
    if (row.task.taskState === 'waiting_on_you') return [{ row, task: row.task, need: 'waiting' }];
    const review = row.reviews.find((task) => task.taskState === 'waiting_on_you');
    if (review) return [{ row, task: review, need: 'waiting' }];
    const need = branchNeed(row.task);
    return need ? [{ row, task: row.task, need }] : [];
  });
}
