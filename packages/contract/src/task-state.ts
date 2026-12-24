import { z } from 'zod';
import type { RunActivity, RunStatus } from './runs.ts';

/**
 * The one shared task status rule (manager workspace prototype, 2 Dec):
 *
 * Maps a cezar run to the 7 user-facing task states used by both server responses and the web app:
 * - `queued`: not started yet
 * - `in_progress`: agent working, monitoring CI/subtasks, restoring worktree, or auto-resuming
 * - `waiting_on_you`: needs user answer, review, merge, account sign-in or a worktree fix
 * - `done`: finished, nothing left for the user; also a run parked at a turn end whose report its
 *   manager took, off until the manager or the user reopens it ({@link isOffPark})
 * - `failed`: stopped on an error
 * - `cancelled`: stopped by the user or replaced by a newer run
 * - `closed_after_inactivity`: closed after inactivity; NOT a failure
 */
export const TASK_STATES = [
  'queued',
  'in_progress',
  'waiting_on_you',
  'done',
  'failed',
  'cancelled',
  'closed_after_inactivity',
] as const;

export const taskStateSchema = z.enum(TASK_STATES);
export type TaskState = z.infer<typeof taskStateSchema>;

export interface TaskStateMeta {
  label: string;
  description: string;
}

export const TASK_STATE_META: Record<TaskState, TaskStateMeta> = {
  queued: {
    label: 'Queued',
    description: 'Not started yet.',
  },
  in_progress: {
    label: 'In progress',
    description: 'An agent is working on it, or it waits on CI or another task.',
  },
  waiting_on_you: {
    label: 'Waiting on you',
    description: 'It needs your answer, review or merge.',
  },
  done: {
    label: 'Done',
    description: 'Finished; nothing is left for you.',
  },
  failed: {
    label: 'Failed',
    description: 'It stopped on an error. The task says why.',
  },
  cancelled: {
    label: 'Cancelled',
    description: 'Stopped by you, or replaced by a newer run.',
  },
  closed_after_inactivity: {
    label: 'Closed after inactivity',
    description: 'No activity for 7 days, so it was closed. Not a failure, and not final: write to it to reopen it.',
  },
};

/** What a closed-after-inactivity task invites (prototype `task-reopen`): a message reopens it. */
export const TASK_REOPEN_HINT = 'write to reopen it';

/** A wait reads as closed once it saw no activity for this long (prototype `idle-close`, decided 2 Dec).
 *  The session reap after `idleTimeoutMinutes` is housekeeping and changes nothing visible (spec 2026-11-04 § Revision). */
export const TASK_CLOSE_AFTER_DAYS = 7;
const CLOSE_AFTER_MS = TASK_CLOSE_AFTER_DAYS * 24 * 60 * 60_000;

/** When a wait last moved: the slim index's last activity, else when it parked, else the reap. */
const quietSince = (run: Pick<TaskStateInput, 'lastActivityAt' | 'waitingSince' | 'idleClosedAt'>): number =>
  Date.parse(run.lastActivityAt ?? run.waitingSince ?? run.idleClosedAt ?? '');

/** The idle period an inactivity close carries, as `15 min`, `3 hours` or `7 days`; undefined when
 *  the record cannot tell (a legacy close stamps no wait start). */
export function idleClosedPeriod(run: Pick<TaskStateInput, 'idleClosedAt' | 'waitingSince' | 'lastActivityAt'>): string | undefined {
  if (run.idleClosedAt === undefined) return undefined;
  const from = Date.parse(run.waitingSince ?? run.lastActivityAt ?? '');
  const ms = Date.parse(run.idleClosedAt) - from;
  if (!Number.isFinite(ms) || ms < 60_000) return undefined;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours === 1 ? '1 hour' : `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

/**
 * The words a task's state reads as wherever one task is shown. Closed after inactivity says how
 * long it idled when the run can tell, and that writing reopens it: quiet, never a failure.
 */
export function taskStateText(state: TaskState, run?: Pick<TaskStateInput, 'idleClosedAt' | 'waitingSince' | 'lastActivityAt'> & { status?: RunStatus } | null): string {
  if (state !== 'closed_after_inactivity') return TASK_STATE_META[state].label;
  // A wait closes only after the full quiet period; an older record says how long it idled.
  const period = run?.status === 'waiting' ? `${TASK_CLOSE_AFTER_DAYS} days` : run ? idleClosedPeriod(run) : undefined;
  return `${period ? `Closed after ${period}` : TASK_STATE_META.closed_after_inactivity.label} · ${TASK_REOPEN_HINT}`;
}

export interface TaskStateInput {
  status: RunStatus;
  activity?: RunActivity | undefined;
  idleClosedAt?: string | undefined;
  /** When the run parked; with `idleClosedAt` it measures the idle period. */
  waitingSince?: string | undefined;
  /** The slim index's last move, the idle period's fallback start. */
  lastActivityAt?: string | undefined;
  awaitingAnswerSince?: string | undefined;
  /** When the run last settled; the start of a review or done task's wait. */
  finishedAt?: string | undefined;
  /** The task's own pull request ended (`RunRecord.prEnded`). */
  prEnded?: { number: number; state: 'merged' | 'closed'; at: string } | undefined;
  autoResumeAt?: string | undefined;
  parked?: { kind?: string } | undefined;
  /** The park a manager took (`RunRecord.parkReportedAt`). */
  parkReportedAt?: string | undefined;
  worktreeLifecycle?: {
    phase?: string;
    operation?: string;
    needsAttention?: boolean;
  } | undefined;
}

export interface TaskStateOptions {
  /** True when an open question, review or merge proposal in the workspace names this task. */
  hasOpenQuestion?: boolean;
  /** The clock a wait's quiet period is measured against; defaults to now. */
  now?: number;
}

/**
 * The task's own pull request ended (merged or closed) after its current wait began: that wait is
 * stale, so the task is done and nothing asks the user. A queued, running or cancelled run keeps its
 * own state, and a wait that began after the end (a new question once the PR merged) still counts.
 */
export function supersedingPrEnd(
  run: Pick<TaskStateInput, 'status' | 'prEnded' | 'waitingSince' | 'awaitingAnswerSince' | 'finishedAt'>,
): { number: number; state: 'merged' | 'closed' } | undefined {
  const end = run.prEnded;
  if (!end || run.status === 'queued' || run.status === 'running' || run.status === 'cancelled') return undefined;
  if (waitBeganAfter(run, end.at)) return undefined;
  return { number: end.number, state: end.state };
}

/** The current wait began after `at` (a PR's end): it is the task's own, not one the end overtook. */
export function waitBeganAfter(run: Pick<TaskStateInput, 'waitingSince' | 'awaitingAnswerSince' | 'finishedAt'>, at: string): boolean {
  const since = Date.parse(run.waitingSince ?? run.awaitingAnswerSince ?? run.finishedAt ?? '');
  return Number.isFinite(since) && since > Date.parse(at);
}

/**
 * A run parked at the end of a turn whose report a manager took (`parkReportedAt`, stamped when the
 * follow-up turn is queued): it asks nothing of the user and is off until the manager (`task say`)
 * or the user (Continue) reopens it. A park no manager took — no manager, follow-ups off, the turn
 * budget spent — stays the user's. An account sign-in park and a worktree gate always need the user.
 */
export function isOffPark(run: Pick<TaskStateInput, 'status' | 'parked' | 'worktreeLifecycle' | 'parkReportedAt' | 'waitingSince'>): boolean {
  return run.status === 'waiting' && run.parked === undefined && run.worktreeLifecycle?.needsAttention !== true
    && run.parkReportedAt !== undefined && (run.waitingSince === undefined || run.parkReportedAt === run.waitingSince);
}

function isWorktreeRestoring(lifecycle: TaskStateInput['worktreeLifecycle']): boolean {
  if (!lifecycle) return false;
  return lifecycle.operation === 'restore' && lifecycle.phase === 'running';
}

/**
 * Single source of truth mapping a cezar run to its user-facing {@link TaskState}.
 *
 * Key invariants:
 * - Waiting on CI or a dispatched child (`running` with `activity: 'monitoring'`) is `in_progress`.
 * - A run parked on a usage limit with an appointment (`autoResumeAt`) is `in_progress`, not `failed`.
 * - Closed after inactivity (`idleClosedAt` on `waiting` quiet for {@link TASK_CLOSE_AFTER_DAYS} days, or
 *   legacy `failed`, without an open question or pending auth sign-in) is `closed_after_inactivity`, never `failed`.
 * - A turn-end park a manager took ({@link isOffPark}) is `done`, whatever it asked. Any other
 *   wait, an auth sign-in (`parked`) or a legacy closed question (`failed` + `awaitingAnswerSince`) is `waiting_on_you`.
 * - A worktree setup or cleanup that needs attention is `waiting_on_you` whatever the status, as the
 *   Classic lists show it (`deriveAttention`): a done task whose cleanup failed is not plain Done.
 * - The task's own PR merged or closed after its wait began ({@link supersedingPrEnd}) is `done`:
 *   a stale question or review on landed work asks nothing of the user.
 */
export function deriveTaskState(run: TaskStateInput, options?: TaskStateOptions): TaskState {
  const hasOpenQuestion = options?.hasOpenQuestion === true;
  if (run.worktreeLifecycle?.needsAttention === true) return 'waiting_on_you';
  if (supersedingPrEnd(run) && !isWorktreeRestoring(run.worktreeLifecycle)) return 'done';

  switch (run.status) {
    case 'queued':
      return 'queued';
    case 'cancelled':
      return 'cancelled';
    case 'running':
      return 'in_progress';
    case 'review':
      return 'waiting_on_you';
    case 'waiting': {
      if (isWorktreeRestoring(run.worktreeLifecycle)) return 'in_progress';
      if (run.parked !== undefined) return 'waiting_on_you';
      if (run.idleClosedAt !== undefined && run.awaitingAnswerSince === undefined && !hasOpenQuestion
        && (options?.now ?? Date.now()) - quietSince(run) >= CLOSE_AFTER_MS) {
        return 'closed_after_inactivity';
      }
      return isOffPark(run) ? 'done' : 'waiting_on_you';
    }
    case 'failed': {
      if (run.awaitingAnswerSince !== undefined) return 'waiting_on_you';
      if (run.autoResumeAt !== undefined) return 'in_progress';
      if (run.parked !== undefined) return 'waiting_on_you';
      if (run.idleClosedAt !== undefined) return 'closed_after_inactivity';
      return 'failed';
    }
    case 'done':
      return hasOpenQuestion ? 'waiting_on_you' : 'done';
  }
}
