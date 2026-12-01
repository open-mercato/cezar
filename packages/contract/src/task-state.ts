import { z } from 'zod';
import type { RunActivity, RunStatus } from './runs.ts';

/**
 * The one shared task status rule (manager workspace prototype, 2 Dec):
 *
 * Maps a cezar run to the 7 user-facing task states used by both server responses and the web app:
 * - `queued`: not started yet
 * - `in_progress`: agent working, monitoring CI/subtasks, restoring worktree, or auto-resuming
 * - `waiting_on_you`: needs user answer, review, merge, or account sign-in
 * - `done`: finished, nothing left for the user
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
    description: 'Closed after inactivity. Not a failure: reopen it to carry on.',
  },
};

export interface TaskStateInput {
  status: RunStatus;
  activity?: RunActivity | undefined;
  idleClosedAt?: string | undefined;
  awaitingAnswerSince?: string | undefined;
  autoResumeAt?: string | undefined;
  parked?: { kind?: string } | undefined;
  worktreeLifecycle?: {
    phase?: string;
    operation?: string;
    needsAttention?: boolean;
  } | undefined;
}

export interface TaskStateOptions {
  /** True when an open question, review or merge proposal in the workspace names this task. */
  hasOpenQuestion?: boolean;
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
 * - Closed after inactivity (`idleClosedAt` on `waiting` or legacy `failed`, without an open question
 *   or pending auth sign-in) is `closed_after_inactivity`, never `failed`.
 * - An unanswered question (`awaitingAnswerSince` or `options.hasOpenQuestion`) or auth sign-in
 *   (`parked`) surfaces as `waiting_on_you`.
 * - A worktree setup or cleanup that needs attention is `waiting_on_you` whatever the status, as the
 *   Classic lists show it (`deriveAttention`): a done task whose cleanup failed is not plain Done.
 */
export function deriveTaskState(run: TaskStateInput, options?: TaskStateOptions): TaskState {
  const hasOpenQuestion = options?.hasOpenQuestion === true;
  if (run.worktreeLifecycle?.needsAttention === true) return 'waiting_on_you';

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
      if (run.idleClosedAt !== undefined && run.awaitingAnswerSince === undefined && !hasOpenQuestion) {
        return 'closed_after_inactivity';
      }
      return 'waiting_on_you';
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
