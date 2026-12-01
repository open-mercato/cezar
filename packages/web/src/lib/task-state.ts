import {
  TASK_STATES,
  TASK_STATE_META,
  deriveTaskState,
  type TaskState,
  type TaskStateInput,
  type TaskStateMeta,
  type TaskStateOptions,
} from '@open-mercato/cezar-api-client'

export {
  TASK_STATES,
  TASK_STATE_META,
  deriveTaskState,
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
