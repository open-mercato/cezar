import { useState } from 'react'
import { Link } from 'react-router'

import { TaskStateDot } from '@/components/task-state-dot'
import { taskStateMeta, taskStateText } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { goalPath, goalTaskPath, newViewTaskPath } from '../paths'
import type { GoalTask, TaskState } from './goal-data'
import type { GoalScope } from './goal-panel'
import { goalPrKey } from './goal-tasks'
import type { WhatsLeftItem } from './goal-whats-left'

const MAX_CHIPS = 2

const STATUS_OF: Record<TaskState, GoalTask['status']> = {
  queued: 'queued',
  in_progress: 'running',
  waiting_on_you: 'waiting',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  closed_after_inactivity: 'waiting',
}

/** The item's worker as a task, for a linked task the goal's list does not carry (yet). */
function workerTask(worker: NonNullable<NonNullable<WhatsLeftItem['work']>['worker']>): GoalTask {
  return { ...worker, linkedAt: '', status: STATUS_OF[worker.taskState], workflow: '', createdAt: '', lastActivityAt: '' }
}
const keyOf = (task: { projectId: string; runId: string }) => `${task.projectId}/${task.runId}`

/** The task the row points to, including the worker while it is still missing from the list. */
export function directItemTask(item: WhatsLeftItem, tasks: readonly GoalTask[]): GoalTask | undefined {
  const key = item.task ? keyOf(item.task) : item.id.startsWith('task:') ? item.id.slice('task:'.length) : undefined
  if (!key) return undefined
  const worker = item.work?.worker
  return tasks.find((task) => keyOf(task) === key) ?? (worker && keyOf(worker) === key ? workerTask(worker) : undefined)
}

/**
 * The tasks doing an item's work, linked task first: its own task (or the PR's / gap's task), the
 * tasks that task dispatched (`itemWork.children`), and any goal task naming the item.
 */
export function itemTasks(item: WhatsLeftItem, tasks: readonly GoalTask[]): GoalTask[] {
  const byKey = new Map(tasks.map((task) => [keyOf(task), task]))
  const out = new Map<string, GoalTask>()
  const add = (task: GoalTask | undefined) => {
    if (task && !out.has(keyOf(task))) out.set(keyOf(task), task)
  }
  if (item.task) add(directItemTask(item, tasks))
  if (item.id.startsWith('task:')) add(byKey.get(item.id.slice('task:'.length)))
  if (item.id.startsWith('pr:')) {
    const prKey = item.id.slice('pr:'.length)
    for (const task of tasks) if (!task.viaItem && task.prNumber !== undefined && goalPrKey(task) === prKey) add(task)
  }
  for (const child of item.work?.children ?? []) add(byKey.get(keyOf(child)) ?? { ...child, linkedAt: child.createdAt })
  for (const task of tasks) if (task.items?.some((entry) => entry.id === item.id)) add(task)
  return [...out.values()]
}

/** One task under an item, opening it in the goal. */
export function ItemTaskChip({ task, scope, onNavigate, showState = false }: { task: GoalTask; scope?: GoalScope | null; onNavigate?: (() => void) | undefined; showState?: boolean }) {
  const href = scope ? goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId) : newViewTaskPath(task.projectId, task.runId)
  // The dot is decorative inside a link; its state word rides the link's name and tooltip.
  const label = `${task.title} · ${taskStateText(task.taskState)}`
  return (
    <Link
      to={href}
      onClick={onNavigate}
      title={label}
      aria-label={label}
      data-slot={showState ? 'goal-checklist-task' : 'goal-item-task'}
      className="inline-flex h-5 max-w-[12rem] min-w-0 items-center gap-1 rounded border border-border bg-background px-1.5 text-label text-foreground hover:bg-muted pointer-coarse:h-7"
    >
      <TaskStateDot state={task.taskState} decorative />
      <span className="truncate">{showState ? taskStateMeta(task.taskState).label : task.title}</span>
    </Link>
  )
}

/**
 * The row under a checklist item: the tasks doing its work (two, then "+n" expanding in place),
 * "No task yet" when there are none, and the chat message that raised it.
 */
export function GoalItemTasks({
  item,
  tasks,
  scope,
  onNavigate,
  dimmed,
}: {
  item: WhatsLeftItem
  tasks: readonly GoalTask[]
  scope?: GoalScope | null
  onNavigate?: () => void
  dimmed?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const mine = itemTasks(item, tasks)
  const shown = expanded ? mine : mine.slice(0, MAX_CHIPS)
  const hidden = mine.length - shown.length
  // A gap offers its own "Start task"; saying "No task yet" beside it would repeat it.
  const noTask = mine.length === 0 && !item.gap
  const raised = Boolean(item.fromMessageId && scope)
  if (mine.length === 0 && !noTask && !raised) return null
  return (
    <div
      data-slot="goal-item-tasks"
      data-dimmed={dimmed ? 'true' : undefined}
      className={cn('mt-1 flex min-w-0 flex-wrap items-center gap-1 text-label text-muted-foreground', dimmed && 'opacity-60')}
    >
      {shown.map((task) => (
        <ItemTaskChip key={keyOf(task)} task={task} scope={scope} onNavigate={onNavigate} />
      ))}
      {hidden > 0 ? (
        <button
          type="button"
          data-slot="goal-item-tasks-more"
          aria-label={`Show ${hidden} more ${hidden === 1 ? 'task' : 'tasks'}`}
          onClick={() => setExpanded(true)}
          className="inline-flex h-5 items-center rounded px-1 text-label tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-7"
        >
          +{hidden}
        </button>
      ) : null}
      {noTask ? <span data-slot="goal-item-no-task" className="text-soft-foreground">No task yet</span> : null}
      {item.fromMessageId && scope ? (
        <Link
          to={`${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}`}
          onClick={onNavigate}
          data-slot="whats-left-item-message"
          className="px-0.5 text-soft-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Raised in the chat
        </Link>
      ) : null}
    </div>
  )
}
