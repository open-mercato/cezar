import { supersedingPrEnd, TASK_CLOSE_AFTER_DAYS } from '@open-mercato/cezar-contract';

import { isReadOnlyWorkflow } from '../workflows/capabilities.ts';
import { isIdleParked, type RunRecord } from './store.ts';
import { answeredPark, openTaskAsks } from './task-asks.ts';

/** How long an idle park may rest before it settles: the cockpit's "Closed after 7 days" (spec 2026-11-04 § Revision). */
export const QUIET_WAIT_SETTLE_MS = TASK_CLOSE_AFTER_DAYS * 24 * 60 * 60_000;

/** Why a quiet wait settled `done`; the lifecycle line names it. */
export type QuietWaitReason = 'read-only' | 'pr-ended' | 'quiet';

export const QUIET_WAIT_NOTES: Record<QuietWaitReason, string> = {
  'read-only': 'settled — the read-only task finished its turn and asked nothing; write to it to reopen it',
  'pr-ended': 'settled — its pull request ended while it waited; write to it to reopen it',
  quiet: `settled — no activity for ${TASK_CLOSE_AFTER_DAYS} days and no open question; write to it to reopen it`,
};

/** Whether the run still waits on the user for something: a question, a sign-in, a stall or a worktree fix. */
export function holdsUser(run: RunRecord): boolean {
  if (run.parked !== undefined || run.stalledAt !== undefined || run.worktreeLifecycle?.needsAttention) return true;
  if (run.dispatch?.pendingAsk || openTaskAsks(run.asks).length > 0) return true;
  return (run.askParked === true || run.attentionRequest !== undefined || run.awaitingAnswerSince !== undefined) && !answeredPark(run);
}

/** A run that may not write: it has nothing to land and nothing a manager needs to decide. */
export const readOnlyRun = (run: RunRecord): boolean =>
  run.readOnly === true || run.enforceReadOnly === true || (!!run.workflowDef && isReadOnlyWorkflow(run.workflowDef));

/**
 * Whether an idle park (a `waiting` run with no process) settles `done` now, and why. Never a run
 * that still waits on the user, nor a dispatched child (its idle close already settles it).
 * A read-only run has nothing to land, so it settles at its idle close; any other one when its own
 * PR ended after the wait began, or after {@link QUIET_WAIT_SETTLE_MS} without activity.
 */
export function quietWaitSettle(run: RunRecord, now: number): QuietWaitReason | undefined {
  if (!isIdleParked(run) || run.dispatch?.parentRunId !== undefined || holdsUser(run)) return undefined;
  if (readOnlyRun(run)) return 'read-only';
  if (supersedingPrEnd(run)) return 'pr-ended';
  const since = Date.parse(run.waitingSince ?? run.idleClosedAt ?? '');
  return Number.isFinite(since) && now - since >= QUIET_WAIT_SETTLE_MS ? 'quiet' : undefined;
}
