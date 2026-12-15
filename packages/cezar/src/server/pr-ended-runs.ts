import { resolve } from 'node:path';

import { currentTaskPr } from '../attention/list.ts';
import type { RunRecord, RunStore } from '../runs/store.ts';
import { isOpenAsk } from '../runs/task-asks.ts';
import { isReviewQuestion } from '../runs/task-drafts.ts';
import type { ClosedPrState } from './forge/pr-closed.ts';

/** Runs that are still working keep their asks: only a settled wait goes stale when its PR ends. */
const WORKING = new Set(['queued', 'running']);

/**
 * A GitHub read saw a task's OWN pull request merged or closed (`reportPrClosed`): stamp
 * `RunRecord.prEnded`, which `deriveTaskState` reads to settle the older wait, and expire the run's
 * open questions asked before it, as an ended task's asks are (`expireAsksForPr`, `endTaskAsks`).
 * Stamped once per PR end, so a question the task asks after the merge is never expired by a later read.
 */
export function stampEndedPr(
  projects: ReadonlyArray<{ id: string; root: string; store: RunStore }>,
  root: string,
  number: number,
  state: ClosedPrState,
  now: () => number = Date.now,
): Array<{ projectId: string; run: RunRecord }> {
  const target = resolve(root);
  const stamped: Array<{ projectId: string; run: RunRecord }> = [];
  for (const project of projects) {
    if (resolve(project.root) !== target) continue;
    for (const run of project.store.listRuns()) {
      if (currentTaskPr(run) !== number) continue;
      if (run.prEnded?.number === number && (run.prEnded.state === state || run.prEnded.state === 'merged')) continue;
      const at = new Date(now()).toISOString();
      const updated = project.store.updateRun(run.id, { prEnded: { number, state, at } });
      if (updated) stamped.push({ projectId: project.id, run: updated });
      if (WORKING.has(run.status)) continue;
      project.store.closeTaskAsks(run.id, (ask) => isOpenAsk(ask) && !isReviewQuestion(ask) && Date.parse(ask.askedAt) <= Date.parse(at), {
        reason: 'expired',
        at,
        detail: `PR #${number} ${state}`,
      });
    }
  }
  return stamped;
}
