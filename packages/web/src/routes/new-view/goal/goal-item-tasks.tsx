import { Link } from 'react-router'

import { ApiError } from '@/api/client'
import { useChatMessageLocation } from '@/api/goals'

import type { GoalTask, TaskState } from './goal-data'
import { chatMessageHref, seekChatMessage } from './chat-message-href'
import type { GoalScope } from './goal-panel'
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

/**
 * Where an expanded checklist item was raised. The panel lists no tasks (prototype `leftPop`,
 * item-416b02): they stay behind See all tasks, the item's own Open link and the chat.
 */
export function ItemRaisedInChat({ item, scope }: { item: WhatsLeftItem; scope?: GoalScope | null }) {
  const messageId = item.fromMessageId
  const located = useChatMessageLocation(scope?.workspaceId, messageId)
  if (!messageId || !scope) return null
  const missing = located.isError && located.error instanceof ApiError && located.error.status === 404
  if (missing) {
    return <p data-slot="whats-left-item-message-missing" className="self-start text-label text-muted-foreground">That message is no longer in the chat.</p>
  }
  return (
    <Link
      to={chatMessageHref(scope.workspaceId, located.data?.thread, messageId, scope.goalId)}
      onClick={() => seekChatMessage(messageId)}
      data-slot="whats-left-item-message"
      className="self-start text-label text-soft-foreground underline-offset-2 hover:text-foreground hover:underline"
    >
      Raised in the chat
    </Link>
  )
}
