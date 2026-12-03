import { useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon, MessageSquareIcon, PlusIcon, XIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'

import { goalQueryKeys, linkTaskToGoal, type GoalChecklist } from '@/api/goals'
import { createWorkspaceTask } from '@/api/managers'
import { useRunsIndex } from '@/api/queries'
import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { TaskStateDot } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { taskState } from '@/lib/task-state'
import { runTitle } from '@/lib/task-groups'
import { taskReference } from '@/lib/tasks-table'
import { cn } from '@/lib/utils'
import type { ManagerSummary, ReferenceStatus, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { classifyNewViewPrTask, continueExistingPrRun, findExistingPrRun } from '../pr-task-reuse'
import { goalPath, goalTaskPath, newViewTaskPath } from '../paths'
import { useGoalChecklistItems, useUpdateGoal, type GoalSummary, type GoalTask } from './goal-data'
import { groupCodeChanges, taskHref, type GoalScope } from './goal-panel'
import type { GoalTasksView } from './goal-tasks'

export interface WhatsLeftItem {
  id: string
  title: string
  sub?: string
  done: boolean
  href?: string
  gap?: boolean
  gapId?: string
  mine?: boolean
  /** A checklist item's linked task, a dispatched child included. */
  task?: { projectId: string; runId: string }
  /** The goal-chat message that raised it. */
  fromMessageId?: string
}

const TERMINAL_OK = new Set(['done', 'cancelled', 'closed_after_inactivity'])

function cleanPrTitle(prNumber: number, title: string): string {
  return title.replace(new RegExp(`^#?${prNumber}\\s*[:\\-–—]?\\s*`, 'i'), '').trim() || title
}
const PR_STATUS_SUB: Partial<Record<ReferenceStatus, string>> = {
  ready: 'Ready to merge',
  'changes-requested': 'Changes requested',
  'checks-failing': 'Checks failing',
  'checks-pending': 'Checks running',
  'review-required': 'Waiting for review',
  draft: 'Draft pull request',
  merged: 'Merged',
  closed: 'Closed',
}

/**
 * Pure derivation of a goal's "What's left" checklist (prototype `leftItems`, #uc=left-prs / left-none / left-gap).
 * Combines pull-request status, running/failed non-PR tasks, uncovered gaps, and user-added items,
 * applying persisted `dismissed` and `ticked` overrides from `goal.checklist`.
 */
export function deriveWhatsLeftItems(
  goal: Pick<GoalSummary, 'checklist'>,
  tasks: readonly GoalTask[],
  mergeLinks?: ReadonlyMap<string, string>,
  scope?: GoalScope | null,
  prStatuses?: ReadonlyMap<string, ReferenceStatus>,
): WhatsLeftItem[] {
  const checklist = goal.checklist
  const dismissed = checklist?.dismissed ?? {}
  const ticked = checklist?.ticked ?? {}
  const items: WhatsLeftItem[] = []

  // 1. Pull requests (grouped by project#prNumber)
  const groups = groupCodeChanges(tasks, mergeLinks)
  for (const group of groups) {
    const id = `pr:${group.key}`
    if (dismissed[id]) continue
    const forgeStatus = prStatuses?.get(group.key)
    const forgeDone = forgeStatus === 'merged' || forgeStatus === 'closed'
    const forgeOpen = forgeStatus !== undefined && !forgeDone
    const derivedDone = forgeDone || (!forgeOpen && !group.mergeLink && TERMINAL_OK.has(group.state))
    const done = ticked[id] !== undefined ? ticked[id]! : derivedDone
    const sub = forgeDone
      ? PR_STATUS_SUB[forgeStatus] ?? 'Merged'
      : group.mergeLink
        ? 'Ready to merge · in the chat'
        : forgeOpen
          ? PR_STATUS_SUB[forgeStatus] ?? 'Open pull request'
          : group.state === 'waiting_on_you'
            ? 'Waiting on you'
            : group.state === 'in_progress'
              ? 'Running'
              : group.state === 'failed'
                ? 'Failed'
                : group.state === 'queued'
                  ? 'Queued'
                  : 'Done'
    const cleanTitle = cleanPrTitle(group.prNumber, group.title)
    items.push({
      id,
      title: derivedDone ? `#${group.prNumber}: ${cleanTitle}` : `Merge #${group.prNumber}: ${cleanTitle}`,
      sub,
      done,
      href: group.mergeLink ?? taskHref(group.main, scope),
    })
  }

  // 2. Non-PR live or failed tasks; one a checklist item waits on shows as that item's chip instead.
  const covered = new Set((checklist?.mine ?? []).flatMap((mine) => (mine.task ? [`${mine.task.projectId}/${mine.task.runId}`] : [])))
  for (const task of tasks) {
    if (task.prNumber !== undefined) continue
    const id = `task:${task.projectId}/${task.runId}`
    if (dismissed[id] || covered.has(`${task.projectId}/${task.runId}`)) continue
    if (task.taskState === 'failed') {
      const done = ticked[id] !== undefined ? ticked[id]! : false
      items.push({
        id,
        title: `Failed: ${task.title}`,
        sub: 'Retry it or drop it',
        done,
        href: taskHref(task, scope),
      })
    } else if (task.taskState === 'in_progress' || task.taskState === 'queued' || task.taskState === 'waiting_on_you') {
      const done = ticked[id] !== undefined ? ticked[id]! : false
      items.push({
        id,
        title: task.title,
        sub: task.taskState === 'waiting_on_you' ? 'Waiting on you' : task.taskState === 'queued' ? 'Queued' : 'Running',
        done,
        href: taskHref(task, scope),
      })
    }
  }

  // 3. Uncovered pieces (gaps)
  for (const gap of checklist?.gaps ?? []) {
    const id = `gap:${gap.id}`
    if (dismissed[id]) continue
    const linked = gap.taskRef
      ? tasks.find((t) => t.projectId === gap.taskRef!.projectId && t.runId === gap.taskRef!.runId)
      : undefined
    const derivedDone = linked ? linked.taskState === 'done' : false
    const done = ticked[id] !== undefined ? ticked[id]! : derivedDone
    if (linked) {
      items.push({
        id,
        title: gap.title,
        sub: linked.taskState === 'done' ? 'Covered' : linked.taskState === 'failed' ? 'Task failed' : 'Task running',
        done,
        href: taskHref(linked, scope),
      })
    } else {
      items.push({
        id,
        title: gap.title,
        sub: 'No task covers this yet',
        done,
        gap: true,
        gapId: gap.id,
      })
    }
  }

  // 4. User-added items
  for (const mine of checklist?.mine ?? []) {
    if (dismissed[mine.id]) continue
    items.push({
      id: mine.id,
      title: mine.title,
      done: mine.done,
      ...(mine.doneBy === 'landed' ? { sub: 'Its task landed' } : {}),
      mine: true,
      ...(mine.task ? { task: mine.task } : {}),
      ...(mine.fromMessageId ? { fromMessageId: mine.fromMessageId } : {}),
    })
  }

  return items
}

function emptyChecklist(current?: GoalChecklist): GoalChecklist {
  return {
    ...(current?.ticked ? { ticked: { ...current.ticked } } : {}),
    ...(current?.dismissed ? { dismissed: { ...current.dismissed } } : {}),
    ...(current?.mine ? { mine: [...current.mine] } : {}),
    ...(current?.gaps ? { gaps: [...current.gaps] } : {}),
  }
}

/**
 * Header control for non-recurring open goals (prototype `leftControl` & `leftPopover`, #uc=left-prs / left-none / left-gap):
 * - Recurring goals (`kind === 'ongoing'`) render only the plain `Mark goal as done` button (no checklist).
 * - Desktop: `Mark goal as done` (turns primary when 0 open items) + joined `N left` / `Nothing left` trigger.
 * - Phone: single `✓` icon button with count badge (or green check when nothing left) opening the same popover.
 */
export function GoalWhatsLeftControl({
  manager,
  goal,
  view,
  mergeLinks,
  scope,
  phone,
  markingDone,
  onMarkDone,
}: {
  manager: ManagerSummary
  goal: GoalSummary
  /** The page's one task source (`useGoalTasks`), shared with the rail. */
  view: GoalTasksView
  mergeLinks?: ReadonlyMap<string, string>
  scope: GoalScope
  phone: boolean
  markingDone: boolean
  onMarkDone: (openChecklistItems?: readonly string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [newItemText, setNewItemText] = useState('')
  const [startingGapId, setStartingGapId] = useState<string | null>(null)
  const updateGoal = useUpdateGoal(manager.id, goal.id)
  const checklistItems = useGoalChecklistItems(manager.id, goal.id)
  const queryClient = useQueryClient()
  const runsIndex = useRunsIndex()

  const { tasks, prStatuses } = view
  const items = useMemo(
    () => deriveWhatsLeftItems(goal, tasks, mergeLinks, scope, prStatuses),
    [goal, tasks, mergeLinks, scope, prStatuses],
  )
  const openItems = items.filter((item) => !item.done)
  const doneItems = items.filter((item) => item.done)
  const openCount = openItems.length

  // Recurring goals have no completion checklist — keep the simple Mark goal as done button.
  if (goal.kind === 'ongoing') {
    return (
      <Button variant="ghost" size="sm" data-slot="goal-mark-done" disabled={markingDone} onClick={() => onMarkDone()}>
        <CheckIcon aria-hidden="true" />
        <span className={cn(phone && 'sr-only')}>Mark goal as done</span>
      </Button>
    )
  }

  const persistChecklist = (next: GoalChecklist) => {
    updateGoal.mutate(
      { checklist: next },
      { onError: (cause) => toast(cause instanceof Error ? cause.message : 'Could not update checklist.', { tone: 'danger' }) },
    )
  }

  const failed = (cause: unknown) => toast(cause instanceof Error ? cause.message : 'Could not update checklist.', { tone: 'danger' })

  // An item goes through its own route, so a manager's item added meanwhile is never overwritten.
  const toggleItem = (item: WhatsLeftItem) => {
    if (item.mine) {
      checklistItems.update.mutate({ itemId: item.id, done: !item.done, by: 'user' }, { onError: failed })
      return
    }
    const next = emptyChecklist(goal.checklist)
    next.ticked = { ...(next.ticked ?? {}), [item.id]: !item.done }
    persistChecklist(next)
  }

  const dismissItem = (item: WhatsLeftItem) => {
    if (item.mine) {
      checklistItems.remove.mutate(item.id, { onError: failed })
      return
    }
    const next = emptyChecklist(goal.checklist)
    next.dismissed = { ...(next.dismissed ?? {}), [item.id]: true }
    persistChecklist(next)
  }

  const addMine = () => {
    const title = newItemText.trim()
    if (!title) return
    setNewItemText('')
    checklistItems.add.mutate({ title, addedBy: 'user' }, { onError: failed })
  }

  const runFor = (task: WhatsLeftItem['task']) =>
    task ? runsIndex.data?.runs.find((run) => run.projectId === task.projectId && run.id === task.runId) : undefined
  // The goal's own resolved tasks name a linked one before (or without) the runs index.
  const goalTaskFor = (task: WhatsLeftItem['task']) =>
    task ? tasks.find((entry) => entry.projectId === task.projectId && entry.runId === task.runId) : undefined

  const startGapTask = async (item: WhatsLeftItem) => {
    if (!item.gapId || startingGapId) return
    const projectId = goal.projects?.[0] ?? manager.connectedProjectIds[0]
    if (!projectId) {
      toast('Connect a project to this workspace to start a task.', { tone: 'danger' })
      return
    }
    setStartingGapId(item.gapId)
    try {
      const promptText = `${item.title} (for goal: ${goal.title})`
      const prTask = classifyNewViewPrTask('quick-task', item.title)
      const existing = prTask
        ? findExistingPrRun(runsIndex.data?.runs ?? [], projectId, prTask.prNumber, prTask.kind)
        : undefined
      let runId: string
      let continued = false
      if (prTask && existing) {
        await continueExistingPrRun(projectId, existing.id, promptText)
        runId = existing.id
        continued = true
      } else {
        // The workspace's own task route: the task runs on the workspace's accounts, not the project default.
        runId = (await createWorkspaceTask(manager.id, { projectId, workflow: 'quick-task', task: promptText })).runId
      }
      await linkTaskToGoal(manager.id, goal.id, { projectId, runId })
      const next = emptyChecklist(goal.checklist)
      const linkedAt = new Date().toISOString()
      next.gaps = (next.gaps ?? []).map((g) =>
        g.id === item.gapId ? { ...g, taskRef: { projectId, runId, linkedAt } } : g,
      )
      await updateGoal.mutateAsync({ checklist: next })
      await queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(manager.id, goal.id), exact: true })
      toast(continued ? `Continued existing ${prTask!.kind} task for PR #${prTask!.prNumber}.` : `Started a task for “${item.title}”.`)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not start task.', { tone: 'danger' })
    } finally {
      setStartingGapId(null)
    }
  }

  const popoverBody = (
    <PopoverContent
      align="end"
      data-slot="goal-whats-left-popover"
      aria-label="What’s left"
      className="w-[340px] max-w-[calc(100vw-1.5rem)] p-0"
    >
      <div className="border-b border-border px-3.5 py-3">
        {openCount === 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-ui text-foreground" data-slot="whats-left-empty">
              <b className="font-semibold">Nothing left.</b> Everything this goal needs is done.
            </p>
            <Button
              type="button"
              size="sm"
              className="self-start"
              disabled={markingDone}
              data-slot="whats-left-mark-done"
              onClick={() => {
                setOpen(false)
                onMarkDone()
              }}
            >
              <CheckIcon className="size-3.5" aria-hidden="true" />
              Mark goal as done
            </Button>
          </div>
        ) : (
          <p className="text-ui text-foreground" data-slot="whats-left-summary">
            <b className="font-semibold">{openCount} {openCount === 1 ? 'thing' : 'things'} left</b> before “{goal.title}” is complete.
          </p>
        )}
      </div>

      <div className="max-h-[300px] overflow-y-auto px-2 py-2">
        {openItems.length > 0 ? (
          <div className="flex flex-col gap-0.5" data-slot="whats-left-open">
            {openItems.map((item) => (
              <ChecklistRow
                key={item.id}
                item={item}
                onToggle={() => toggleItem(item)}
                onDismiss={() => dismissItem(item)}
                onStartGap={item.gap ? () => void startGapTask(item) : undefined}
                startingGap={startingGapId === item.gapId}
                onNavigate={() => setOpen(false)}
                run={runFor(item.task)}
                goalTask={goalTaskFor(item.task)}
                scope={scope}
              />
            ))}
          </div>
        ) : null}

        {doneItems.length > 0 ? (
          <div className={cn('flex flex-col gap-0.5', openItems.length > 0 && 'mt-2 border-t border-border pt-2')} data-slot="whats-left-done">
            <p className="px-1.5 pb-0.5 text-label font-medium text-soft-foreground">Done</p>
            {doneItems.map((item) => (
              <ChecklistRow
                key={item.id}
                item={item}
                onToggle={() => toggleItem(item)}
                onDismiss={() => dismissItem(item)}
                onNavigate={() => setOpen(false)}
                run={runFor(item.task)}
                goalTask={goalTaskFor(item.task)}
                scope={scope}
              />
            ))}
          </div>
        ) : null}
      </div>

      <form
        className="flex items-center gap-1.5 border-t border-border px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault()
          addMine()
        }}
      >
        <Input
          value={newItemText}
          onChange={(event) => setNewItemText(event.target.value)}
          placeholder="Add your own item"
          aria-label="Add your own checklist item"
          data-slot="whats-left-add-input"
          className="h-7 text-meta"
        />
        <Button type="submit" variant="ghost" size="sm" disabled={!newItemText.trim()} data-slot="whats-left-add-btn">
          <PlusIcon className="size-3.5" aria-hidden="true" />
          Add
        </Button>
      </form>

      {openCount > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-3.5 py-2 text-meta text-muted-foreground">
          <span>You can still mark it done; these stay listed in the goal.</span>
          <button
            type="button"
            disabled={markingDone}
            data-slot="whats-left-done-anyway"
            onClick={() => {
              setOpen(false)
              onMarkDone(openItems.map((item) => item.title))
            }}
            className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >
            Mark done anyway
          </button>
        </div>
      ) : null}
    </PopoverContent>
  )

  if (phone) {
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={openCount === 0 ? 'Nothing left · mark goal as done' : `${openCount} left before goal is done`}
            data-slot="goal-whats-left-trigger"
            className="relative"
          >
            <CheckIcon className={cn('size-4', openCount === 0 && 'text-success-strong')} aria-hidden="true" />
            {openCount > 0 ? (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-pending px-1 text-micro font-semibold text-background tabular-nums"
              >
                {openCount}
              </span>
            ) : null}
          </Button>
        </PopoverTrigger>
        {popoverBody}
      </Popover>
    )
  }

  return (
    <div data-slot="goal-whats-left-group" className="inline-flex items-center gap-1">
      <Button
        variant={openCount === 0 ? 'primary' : 'ghost'}
        size="sm"
        data-slot="goal-mark-done"
        disabled={markingDone}
        onClick={() => onMarkDone(openCount > 0 ? openItems.map((item) => item.title) : undefined)}
      >
        <CheckIcon aria-hidden="true" />
        Mark goal as done
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-slot="goal-whats-left-trigger"
            className={cn('gap-1 px-2 text-meta', openCount === 0 ? 'text-success-strong' : 'text-muted-foreground')}
          >
            <span className="tabular-nums">{openCount === 0 ? 'Nothing left' : `${openCount} left`}</span>
            <ChevronDownIcon className="size-3" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        {popoverBody}
      </Popover>
    </div>
  )
}

function ChecklistRow({
  item,
  onToggle,
  onDismiss,
  onStartGap,
  startingGap = false,
  onNavigate,
  run,
  goalTask,
  scope,
}: {
  item: WhatsLeftItem
  onToggle: () => void
  onDismiss: () => void
  onStartGap?: () => void
  startingGap?: boolean
  onNavigate: () => void
  /** The linked task's row from the runs index, once it has loaded. */
  run?: RunIndexEntry
  goalTask?: GoalTask
  scope?: GoalScope | null
}) {
  return (
    <div
      data-slot={`whats-left-item-${item.id}`}
      className={cn('group flex items-start gap-2 rounded-md px-1.5 py-1.5 hover:bg-muted/70', item.done && 'opacity-65')}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={item.done}
        aria-label={item.done ? `Mark ${item.title} not done` : `Mark ${item.title} done`}
        onClick={onToggle}
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
          item.done ? 'border-success-strong bg-success-strong text-background' : 'border-border bg-background hover:border-foreground/50',
        )}
      >
        {item.done ? <CheckIcon className="size-3" aria-hidden="true" /> : null}
      </button>
      <div className="min-w-0 flex-1">
        {item.href ? (
          <Link
            to={item.href}
            onClick={onNavigate}
            className={cn('block truncate text-ui text-foreground hover:underline', item.done && 'line-through')}
          >
            {item.title}
          </Link>
        ) : (
          <span className={cn('block text-ui text-foreground', item.done && 'line-through')}>{item.title}</span>
        )}
        {item.sub ? <span className="block text-label text-muted-foreground">{item.sub}</span> : null}
        {item.task || item.fromMessageId ? (
          <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1" data-slot="whats-left-item-links">
            {item.task ? <LinkedTaskChip task={item.task} run={run} goalTask={goalTask} scope={scope} onNavigate={onNavigate} /> : null}
            {item.fromMessageId && scope ? (
              <Link
                to={`${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}`}
                onClick={onNavigate}
                data-slot="whats-left-item-message"
                className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-label text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-8"
              >
                <MessageSquareIcon className="size-3" aria-hidden="true" />
                Raised in the chat
              </Link>
            ) : null}
          </span>
        ) : null}
        {onStartGap && !item.done ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={startingGap}
            data-slot={`whats-left-start-${item.gapId}`}
            onClick={onStartGap}
            className="mt-1 h-6 px-2 text-label"
          >
            {startingGap ? 'Starting…' : 'Start task'}
          </Button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={`Dismiss ${item.title}`}
        onClick={onDismiss}
        className="flex size-5 shrink-0 items-center justify-center rounded text-soft-foreground opacity-60 hover:bg-muted hover:text-foreground hover:opacity-100"
      >
        <XIcon className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

/** The task an item waits on: its state and title, then its PR chip, as the task lists show it. */
function LinkedTaskChip({ task, run, goalTask, scope, onNavigate }: {
  task: { projectId: string; runId: string }
  run?: RunIndexEntry
  goalTask?: GoalTask
  scope?: GoalScope | null
  onNavigate: () => void
}) {
  const href = scope ? goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId) : newViewTaskPath(task.projectId, task.runId)
  const reference = run ? taskReference(run) : undefined
  const title = run ? runTitle(run) : goalTask?.title ?? `Task ${task.runId.slice(0, 8)}`
  const state = run ? taskState(run) : goalTask?.taskState ?? 'queued'
  return (
    <>
      <Link
        to={href}
        onClick={onNavigate}
        data-slot="whats-left-item-task"
        className="inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md border border-border px-1.5 text-label text-foreground hover:bg-muted pointer-coarse:h-8"
      >
        <TaskStateDot state={state} decorative />
        <span className="truncate">{title}</span>
      </Link>
      {run && reference ? <TaskReferenceChip run={run} reference={reference} projectId={run.projectId} compact className="shrink-0" /> : null}
    </>
  )
}
