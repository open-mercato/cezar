import { isAwaitingAnswer, isIdleClosed, type AttentionInput } from '@/lib/attention'

/**
 * The seven canonical task states (prototype `#uc=task-states`, 2 Dec).
 *
 * One rule everywhere a task shows, across both the new view and Classic:
 *  - `queued`: Not started yet.
 *  - `running`: An agent is working on it, or it waits on CI or another task.
 *  - `you`: Waiting on you — an open question, review, sign-in, budget stop, or draft names it.
 *  - `done`: Finished; nothing is left for you.
 *  - `failed`: Stopped on an error.
 *  - `cancelled`: Stopped by you, or replaced by a newer run.
 *  - `closed`: Closed after inactivity — not a failure; reopen it to carry on.
 *
 * Seam: when the data-layer branch (`cez/9cf88e49`) lands its server/shared status helper,
 * `taskState` is the single place to switch over to it.
 */
export const TASK_STATES = [
  'queued',
  'running',
  'you',
  'done',
  'failed',
  'cancelled',
  'closed',
] as const

export type TaskState = (typeof TASK_STATES)[number]

export interface TaskStateMeta {
  readonly state: TaskState
  readonly label: string
  readonly description: string
}

export const TASK_STATE_META: Record<TaskState, TaskStateMeta> = {
  queued: {
    state: 'queued',
    label: 'Queued',
    description: 'Not started yet.',
  },
  running: {
    state: 'running',
    label: 'In progress',
    description: 'An agent is working on it, or it waits on CI or another task.',
  },
  you: {
    state: 'you',
    label: 'Waiting on you',
    description: 'It needs your answer, review or merge.',
  },
  done: {
    state: 'done',
    label: 'Done',
    description: 'Finished; nothing is left for you.',
  },
  failed: {
    state: 'failed',
    label: 'Failed',
    description: 'It stopped on an error. The task says why.',
  },
  cancelled: {
    state: 'cancelled',
    label: 'Cancelled',
    description: 'Stopped by you, or replaced by a newer run.',
  },
  closed: {
    state: 'closed',
    label: 'Closed after inactivity',
    description: 'Nothing happened for 7 days, so it was closed. Not a failure: reopen it to carry on.',
  },
}

/**
 * What `taskState()` reads from a run record (or index row).
 *
 * `closedReason` is forward-compatible with the data layer (`cez/9cf88e49`, `OPEN-QUESTIONS.md`
 * `[idle-close]`): until every server record emits it, `idleClosedAt` on `RunRecord` carries the
 * same signal.
 */
export type TaskStateInput = AttentionInput & {
  closedReason?: 'idle' | string
}

export interface TaskStateOptions {
  /**
   * True when an open manager decision (question, review, merge or draft) names this task.
   * Provided once the goal/decision layer (`cez/9cf88e49`) wires open decisions to tasks.
   */
  hasOpenDecision?: boolean
}

/**
 * Maps a cezar run to its single canonical `TaskState`.
 *
 * Key rules from `#uc=task-states`:
 *  - Waiting on CI or another task (`status === 'running'`, including `activity === 'monitoring'`)
 *    stays `running` ("In progress").
 *  - `review`, `waiting`, an unanswered `CEZ:ASK` (`awaitingAnswerSince`), or a worktree
 *    setup/cleanup needing attention map to `you` ("Waiting on you").
 *  - A run closed by the inactivity timer (`closedReason === 'idle'` or `isIdleClosed(run)`) maps
 *    to `closed` ("Closed after inactivity"), never `failed`.
 *  - A run paused on a provider usage limit with `autoResumeAt` is parked like `queued`, not
 *    `failed`.
 */
export function taskState(run: TaskStateInput | null | undefined, options?: TaskStateOptions): TaskState {
  if (!run) return 'queued'

  const lifecycle = run.worktreeLifecycle
  if (lifecycle?.needsAttention) return 'you'
  if (lifecycle?.activeOperationId) return 'running'

  if (run.closedReason === 'idle' || isIdleClosed(run)) return 'closed'
  if (isAwaitingAnswer(run)) return 'you'
  if (run.status === 'failed' && run.autoResumeAt) return 'queued'
  if (run.status === 'failed') return 'failed'

  if (run.status === 'waiting' || run.status === 'review') return 'you'
  if (run.status === 'running') return 'running'
  if (run.status === 'queued') return run.fallbackEpisode?.pending ? 'running' : 'queued'
  if (run.status === 'done') return options?.hasOpenDecision ? 'you' : 'done'
  if (run.status === 'cancelled') return 'cancelled'

  return 'queued'
}

export function taskStateMeta(state: TaskState): TaskStateMeta {
  return TASK_STATE_META[state]
}
