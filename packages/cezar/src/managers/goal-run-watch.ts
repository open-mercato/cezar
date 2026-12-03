import { deriveTaskState, type Goal } from '@open-mercato/cezar-contract';
import type { RunRecord } from '../runs/store.ts';
import { taskWorkLandedAt } from './routines.ts';

const DEFAULT_DEBOUNCE_MS = 250;

export interface GoalRunWatchDeps {
  managerIds: () => readonly string[];
  goals: (managerId: string) => readonly Goal[];
  /** The existing `goal-change` emit, once per workspace per burst. */
  emit: (managerId: string) => void;
  debounceMs?: number;
}

/** What a goal reads from a run: its task state (counts, dots) and its landing (checklist auto-tick). */
function runGoalKey(run: RunRecord): string {
  return `${deriveTaskState(run)}|${taskWorkLandedAt(run) ?? ''}|${run.prEnded?.state ?? ''}`;
}

function linksRun(goal: Goal, projectId: string, runId: string): boolean {
  const same = (ref: { projectId: string; runId: string }) => ref.projectId === projectId && ref.runId === runId;
  return goal.taskRefs.some(same) || (goal.checklist?.mine?.some((item) => item.task !== undefined && same(item.task)) ?? false);
}

/**
 * A goal-linked run settled, landed or saw its PR end: checklist items tick at read time
 * (`withLandedChecklist`), so nothing wrote the goal. Re-announce it over `goal-change`, only when
 * what the goal reads changed, and once per workspace per burst.
 */
export function createGoalRunWatch(deps: GoalRunWatchDeps) {
  const seen = new Map<string, string>();
  const due = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    const ids = [...due];
    due.clear();
    for (const id of ids) deps.emit(id);
  };
  return {
    onRun(projectId: string, run: RunRecord): void {
      const id = `${projectId}/${run.id}`;
      const key = runGoalKey(run);
      const before = seen.get(id);
      seen.set(id, key);
      // First sighting is the baseline: a link announces itself when it is written.
      if (before === undefined || before === key) return;
      for (const managerId of deps.managerIds()) {
        if (!deps.goals(managerId).some((goal) => linksRun(goal, projectId, run.id))) continue;
        due.add(managerId);
      }
      if (due.size === 0 || timer !== undefined) return;
      timer = setTimeout(flush, deps.debounceMs ?? DEFAULT_DEBOUNCE_MS);
      timer.unref?.();
    },
    onDeleted(projectId: string, runId: string): void {
      seen.delete(`${projectId}/${runId}`);
    },
    dispose(): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      due.clear();
    },
  };
}
