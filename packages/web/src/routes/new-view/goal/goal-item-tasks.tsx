import { useContext } from 'react'
import { Link } from 'react-router'

import { TaskStateDot } from '@/components/task-state-dot'
import { taskStateText } from '@/lib/task-state'

import { goalPath, goalTaskPath, newViewTaskPath } from '../paths'
import type { GoalTask, TaskState } from './goal-data'
import { GoalTaskListOriginContext, type GoalScope } from './goal-panel'
import { goalPrKey } from './goal-tasks'
import type { WhatsLeftItem } from './goal-whats-left'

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
function directItemTask(item: WhatsLeftItem, tasks: ReadonlyMap<string, GoalTask>): GoalTask | undefined {
  const ref = item.task ?? item.work?.worker
  const key = ref ? keyOf(ref) : item.id.startsWith('task:') ? item.id.slice('task:'.length) : undefined
  if (!key) return undefined
  const worker = item.work?.worker
  return tasks.get(key) ?? (worker && keyOf(worker) === key ? workerTask(worker) : undefined)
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
  add(directItemTask(item, byKey))
  if (item.id.startsWith('pr:')) {
    const prKey = item.id.slice('pr:'.length)
    for (const task of tasks) if (!task.viaItem && task.prNumber !== undefined && goalPrKey(task) === prKey) add(task)
  }
  for (const child of item.work?.children ?? []) add(byKey.get(keyOf(child)) ?? { ...child, linkedAt: child.createdAt })
  for (const task of tasks) if (task.items?.some((entry) => entry.id === item.id)) add(task)
  return [...out.values()]
}

/** One task under an item, opening it in the goal. */
function ItemTaskLink({ task, scope }: { task: GoalTask; scope?: GoalScope | null | undefined }) {
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const href = scope ? goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId) : newViewTaskPath(task.projectId, task.runId)
  // The dot is decorative inside a link; its state word rides the link's name and tooltip.
  const state = taskStateText(task.taskState, task)
  const label = `${task.title} · ${state}`
  return (
    <Link
      to={href}
      state={scope ? taskOrigin : undefined}
      title={label}
      aria-label={label}
      data-slot="goal-item-task"
      className="flex min-w-0 items-start gap-1.5 rounded-md px-1.5 py-1 text-label text-foreground hover:bg-muted"
    >
      <TaskStateDot state={task.taskState} decorative className="mt-1" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">{task.title}</span>
        <span className="text-soft-foreground">{state}</span>
      </span>
    </Link>
  )
}

/**
 * The expanded checklist item's tasks and the chat message that raised it.
 */
export function GoalItemTasks({
  item,
  tasks,
  scope,
}: {
  item: WhatsLeftItem
  tasks: readonly GoalTask[]
  scope?: GoalScope | null
}) {
  // A gap offers its own "Start task"; saying "No task yet" beside it would repeat it.
  const noTask = tasks.length === 0 && !item.gap
  if (tasks.length === 0 && !noTask && !(item.fromMessageId && scope)) return null
  return (
    <div
      data-slot="goal-item-tasks"
      className="flex min-w-0 flex-col gap-0.5 text-label text-muted-foreground"
    >
      {tasks.map((task) => (
        <ItemTaskLink key={keyOf(task)} task={task} scope={scope} />
      ))}
      {noTask ? <span data-slot="goal-item-no-task" className="text-soft-foreground">No task yet</span> : null}
      {item.fromMessageId && scope ? (
        <Link
          to={`${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}`}
          data-slot="whats-left-item-message"
          className="self-start px-0.5 text-soft-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Raised in the chat
        </Link>
      ) : null}
    </div>
  )
}
