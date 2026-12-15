import {
  TASK_STATES,
  TASK_STATE_META,
  TASK_REOPEN_HINT,
  deriveTaskState,
  idleClosedPeriod,
  taskStateText,
  type TaskState,
  type TaskStateInput,
  type TaskStateMeta,
  type TaskStateOptions,
} from '@open-mercato/cezar-api-client'

export {
  TASK_STATES,
  TASK_STATE_META,
  TASK_REOPEN_HINT,
  deriveTaskState,
  idleClosedPeriod,
  taskStateText,
  type TaskState,
  type TaskStateInput,
  type TaskStateMeta,
  type TaskStateOptions,
}

/**
 * Maps a cezar run (or null/undefined while loading) to its single canonical {@link TaskState},
 * delegating to the contract's `deriveTaskState`.
 */
export function taskState(run: TaskStateInput | null | undefined, options?: TaskStateOptions): TaskState {
  if (!run) return 'queued'
  return deriveTaskState(run, options)
}

export function taskStateMeta(state: TaskState): TaskStateMeta {
  return TASK_STATE_META[state]
}

/** Closed after inactivity under the one rule: quiet, never a failure, and a message reopens it. */
export function isClosedAfterInactivity(run: TaskStateInput | null | undefined, options?: TaskStateOptions): boolean {
  return taskState(run, options) === 'closed_after_inactivity'
}
