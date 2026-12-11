import { Link } from 'react-router'
import type { GoalChecklist, ManagerMessage, ManagerTaskReportState, TaskState } from '@open-mercato/cezar-api-client'

import { TaskStateDot } from '@/components/task-state-dot'
import { TASK_STATE_META } from '@/lib/task-state'
import { goalTaskPath } from '@/routes/new-view/paths'

import { CHAT_CHIP_CLASS, ChatChipRow } from './chat-todo-backlinks'

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>
export type TaskReportMessage = Assistant & { taskReport: NonNullable<Assistant['taskReport']> }

/** One goal task's latest update, drawn as the TODO backlink's quiet chip (item-f3b833). */
export interface TaskUpdateChip {
  messageId: string
  projectId: string
  runId: string
  title: string
  state: TaskState
  /** The card's status sentence: the chip's hover; the task page has the rest. */
  status: string
  href: string
  item?: string | undefined
}

export const isTaskReport = (message: ManagerMessage): message is TaskReportMessage =>
  message.kind === 'assistant' && message.taskReport !== undefined && message.taskReport.goal === undefined

const REPORT_STATE: Record<ManagerTaskReportState, TaskState> = {
  done: 'done',
  review: 'waiting_on_you',
  'needs-you': 'waiting_on_you',
  failed: 'failed',
  cancelled: 'cancelled',
}

/** The card's bold status line, without the task reference and markdown. */
export function taskReportStatus(text: string): string {
  const line = text.split('\n\n').find((part) => part.trim() && !/^\[\[task:[^\]]+\]\]$/.test(part.trim())) ?? ''
  return line.replace(/\*\*/g, '').trim()
}

/**
 * A run of task updates as chips: one per task, its newest update, in the order they last reported.
 * The live task list wins for the dot and title, so a chip follows its task after the report.
 */
export function taskUpdateChips(
  reports: readonly TaskReportMessage[],
  scope: { workspaceId: string; goalId: string; tasks: readonly { projectId: string; runId: string; title: string; taskState: TaskState; items?: readonly { title: string }[] | undefined }[]; checklist?: GoalChecklist | undefined },
): TaskUpdateChip[] {
  const latest = new Map<string, TaskReportMessage>()
  for (const message of reports) {
    const key = `${message.taskReport.projectId}/${message.taskReport.runId}`
    latest.delete(key)
    latest.set(key, message)
  }
  return [...latest.values()].map((message) => {
    const { projectId, runId, rootRunId, state, title } = message.taskReport
    const live = scope.tasks.find((task) => task.projectId === projectId && task.runId === runId)
    const linked = live?.items?.[0] ?? scope.checklist?.mine?.find((entry) => entry.task?.projectId === projectId && (entry.task.runId === runId || entry.task.runId === rootRunId))
    return {
      messageId: message.id,
      projectId,
      runId,
      title: live?.title ?? title ?? runId.slice(0, 8),
      state: live?.taskState ?? REPORT_STATE[state],
      status: taskReportStatus(message.text),
      href: goalTaskPath(scope.workspaceId, scope.goalId, projectId, runId),
      ...(linked ? { item: linked.title } : {}),
    }
  })
}

/**
 * Tasks started when a goal opened or during a manager reply, mapped against the live goal task
 * list so each chip's dot and state label update in place.
 */
export function startedTaskChips(
  messageId: string,
  startedTasks: ReadonlyArray<{ projectId: string; runId: string; title?: string | undefined }>,
  scope: { workspaceId: string; goalId: string; tasks: readonly { projectId: string; runId: string; title: string; taskState: TaskState; items?: readonly { title: string }[] | undefined }[]; checklist?: GoalChecklist | undefined },
): TaskUpdateChip[] {
  const seen = new Set<string>()
  const chips: TaskUpdateChip[] = []
  for (const started of startedTasks) {
    const key = `${started.projectId}/${started.runId}`
    if (seen.has(key)) continue
    seen.add(key)
    const live = scope.tasks.find((task) => task.projectId === started.projectId && task.runId === started.runId)
    const linked = live?.items?.[0] ?? scope.checklist?.mine?.find((entry) => entry.task?.projectId === started.projectId && entry.task.runId === started.runId)
    const state: TaskState = live?.taskState ?? 'in_progress'
    chips.push({
      messageId,
      projectId: started.projectId,
      runId: started.runId,
      title: live?.title ?? started.title ?? started.runId.slice(0, 8),
      state,
      status: TASK_STATE_META[state].label,
      href: goalTaskPath(scope.workspaceId, scope.goalId, started.projectId, started.runId),
      ...(linked ? { item: linked.title } : {}),
    })
  }
  return chips
}

function TaskChip({ chip }: { chip: TaskUpdateChip }) {
  const label = TASK_STATE_META[chip.state].label
  return (
    <Link
      to={chip.href}
      data-slot="chat-task-update"
      data-message-id={chip.messageId}
      data-task-state={chip.state}
      title={[chip.status, chip.item ? `Checklist: ${chip.item}` : ''].filter(Boolean).join('\n')}
      aria-label={`Task: ${chip.title} (${label})${chip.item ? `, for checklist item ${chip.item}` : ''}`}
      className={CHAT_CHIP_CLASS}
    >
      <TaskStateDot state={chip.state} decorative />
      <span className="min-w-0 truncate">{chip.title}</span>
      <span className="shrink-0">· {label}</span>
      {chip.item ? <span className="hidden min-w-0 max-w-[12rem] truncate sm:inline">→ Checklist: {chip.item}</span> : null}
    </Link>
  )
}

/** Goal task updates under the chat: quiet chips that open the task, "+N" past two. */
export function TaskUpdateChips({ chips }: { chips: readonly TaskUpdateChip[] }) {
  return (
    <ChatChipRow
      items={chips}
      keyOf={(chip) => `${chip.projectId}/${chip.runId}`}
      render={(chip) => <TaskChip chip={chip} />}
      slot="chat-task-updates"
      moreLabel={(hidden) => `Show ${hidden} more task updates`}
      align="start"
    />
  )
}
