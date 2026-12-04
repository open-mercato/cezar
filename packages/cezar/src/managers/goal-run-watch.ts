import { deriveTaskState, reviewRunPrPin, type Goal } from '@open-mercato/cezar-contract';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { recordRoutineReviewResult } from './routine-review-result.ts';
import { taskWorkLandedAt } from './routines.ts';

const DEFAULT_DEBOUNCE_MS = 250;

export interface GoalRunWatchDeps {
  managerIds: (projectId: string) => readonly string[];
  goals: (managerId: string) => readonly Goal[];
  /** The existing `goal-change` emit, once per workspace per burst. */
  emit: (managerId: string) => void;
  debounceMs?: number;
}

/** What a goal reads from a run: its task state (counts, dots) and its landing (checklist auto-tick). */
function runGoalKey(run: RunRecord): string {
  return JSON.stringify([
    deriveTaskState(run), taskWorkLandedAt(run), run.prEnded, run.finishedAt,
    run.automation ?? run.automationTracker ?? run.automationTrigger,
    run.markerRefs, run.prNumber, reviewRunPrPin(run), run.titleSummary, run.title,
    run.referencedPullRequestUrl, run.pullRequestUrl, run.referencedIssueUrl,
    run.asks?.map((ask) => [ask.requestId, ask.preview?.kind, ask.closed]),
    run.routineResults, run.routineFollowUps, run.waitingSince, run.askParked,
  ]);
}

function linksRun(goal: Goal, projectId: string, runId: string): boolean {
  const same = (ref: { projectId: string; runId: string }) => ref.projectId === projectId && ref.runId === runId;
  return goal.taskRefs.some(same) || (goal.checklist?.mine?.some((item) => item.task !== undefined && same(item.task)) ?? false);
}

function linksAutomation(goal: Goal, projectId: string, automationId: string | undefined): boolean {
  return automationId !== undefined && (!goal.projects?.length || goal.projects.includes(projectId)) &&
    goal.routineRefs.some((ref) => ref.kind === 'automation' && ref.projectId === projectId && ref.automationId === automationId);
}

/**
 * A goal-linked run settled, landed or saw its PR end: checklist items tick at read time
 * (`withLandedChecklist`), so nothing wrote the goal. Re-announce it over `goal-change`, only when
 * what the goal reads changed, and once per workspace per burst.
 */
export function createGoalRunWatch(deps: GoalRunWatchDeps) {
  const seen = new Map<string, string>();
  const checked = new Map<string, string>();
  const due = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    const ids = [...due];
    due.clear();
    for (const id of ids) deps.emit(id);
  };
  return {
    onRun(projectId: string, run: RunRecord, store?: RunStore): void {
      const id = `${projectId}/${run.id}`;
      const key = runGoalKey(run);
      const before = seen.get(id);
      seen.set(id, key);
      const automationId = (run.automation ?? run.automationTracker ?? run.automationTrigger)?.automationId;
      // A linked routine can settle before its project store has announced any earlier run state.
      if (before === key || (before === undefined && !automationId && !run.finishedAt)) return;
      let routine = false;
      let requestedAt: string | undefined;
      for (const managerId of deps.managerIds(projectId)) {
        for (const goal of deps.goals(managerId)) {
          const automatic = linksAutomation(goal, projectId, automationId);
          if (!automatic && !linksRun(goal, projectId, run.id)) continue;
          due.add(managerId);
          const job = goal.taskRefs.find((ref) => ref.job && ref.projectId === projectId && ref.runId === run.id)?.job;
          if (job && (!requestedAt || Date.parse(job.requestedAt) > Date.parse(requestedAt))) requestedAt = job.requestedAt;
          routine ||= automatic || job !== undefined;
        }
      }
      if (routine && store && run.finishedAt && ['review', 'done'].includes(run.status)) {
        const attempt = `${run.finishedAt}/${requestedAt ?? ''}`;
        if (checked.get(id) !== attempt) {
          checked.set(id, attempt);
          queueMicrotask(() => { void recordRoutineReviewResult(store, run, requestedAt).catch(() => undefined); });
        }
      }
      if (due.size === 0 || timer !== undefined) return;
      timer = setTimeout(flush, deps.debounceMs ?? DEFAULT_DEBOUNCE_MS);
      timer.unref?.();
    },
    onDeleted(projectId: string, runId: string): void {
      seen.delete(`${projectId}/${runId}`);
      checked.delete(`${projectId}/${runId}`);
    },
    dispose(): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      due.clear();
      checked.clear();
    },
  };
}
