import type { TaskFinish } from '@open-mercato/cezar-api-client'

/** "When a task finishes" (spec 2026-12-11-chat-first-task-view §3): the labels both settings pages use. */
export const TASK_FINISH_OPTIONS: ReadonlyArray<{ value: TaskFinish; label: string }> = [
  { value: 'stop', label: 'Stop and ask' },
  { value: 'draft-pr', label: 'Open a draft PR' },
  { value: 'pr', label: 'Open a PR' },
]

export const taskFinishLabel = (value: TaskFinish): string =>
  TASK_FINISH_OPTIONS.find((option) => option.value === value)?.label ?? value

export const TASK_FINISH_DESCRIPTION =
  'What a workflow does when it reaches its "Open a PR?" question. Stop and ask keeps the question and pushes nothing. Open a draft PR or Open a PR skips it and opens the pull request. Workflows without a PR step are not affected.'
