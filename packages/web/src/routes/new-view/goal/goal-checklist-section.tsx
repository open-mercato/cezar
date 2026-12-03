import { useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronRightIcon, PlusIcon, XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { goalQueryKeys, linkTaskToGoal, type GoalChecklist } from '@/api/goals'
import { createWorkspaceTask } from '@/api/managers'
import { useReferenceStatuses, useRunsIndex } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { taskState } from '@/lib/task-state'
import { runTitle } from '@/lib/task-groups'
import { cn } from '@/lib/utils'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { classifyNewViewPrTask, continueExistingPrRun, findExistingPrRun } from '../pr-task-reuse'
import { goalPath } from '../paths'
import { useGoalChecklistItems, useUpdateGoal, type GoalSummary, type GoalTask } from './goal-data'
import { GoalItemTasks } from './goal-item-tasks'
import type { GoalScope } from './goal-panel'
import type { GoalTasksView } from './goal-tasks'
import {
  deriveItemLinks,
  deriveWhatsLeftItems,
  emptyChecklist,
  fallbackWork,
  itemStatusText,
  PrChip,
  WorkerChip,
  type ItemPr,
  type ItemWorker,
  type WhatsLeftItem,
} from './goal-whats-left'

/**
 * A goal's checklist with its writes (prototype `leftItems`): every item through its own route, so a
 * manager's item added meanwhile is never overwritten.
 */
export function useGoalChecklist({ manager, goal, view, mergeLinks, scope }: {
  manager: ManagerSummary
  goal: GoalSummary
  view: GoalTasksView
  mergeLinks?: ReadonlyMap<string, string> | undefined
  scope: GoalScope
}) {
  const [startingGapId, setStartingGapId] = useState<string | null>(null)
  const updateGoal = useUpdateGoal(manager.id, goal.id)
  const checklistItems = useGoalChecklistItems(manager.id, goal.id)
  const queryClient = useQueryClient()
  const runsIndex = useRunsIndex()
  const { tasks, prStatuses } = view

  const derived = useMemo(() => deriveWhatsLeftItems(goal, tasks, mergeLinks, scope, prStatuses), [goal, tasks, mergeLinks, scope, prStatuses])
  // Every item gets a work line; an older server's goal (no `itemWork`) falls back to its linked task.
  const items = useMemo(
    () =>
      derived.map((item) => {
        if (!item.mine || item.work) return item
        const run = item.task ? runsIndex.data?.runs.find((entry) => entry.projectId === item.task!.projectId && entry.id === item.task!.runId) : undefined
        const goalTask = item.task ? tasks.find((entry) => entry.projectId === item.task!.projectId && entry.runId === item.task!.runId) : undefined
        const worker: ItemWorker | undefined = item.task && (run || goalTask)
          ? { ...item.task, title: run ? runTitle(run) : goalTask!.title, taskState: run ? taskState(run) : goalTask!.taskState }
          : undefined
        return { ...item, work: fallbackWork(item, worker) }
      }),
    [derived, runsIndex.data, tasks],
  )
  const prRequests = useMemo(
    () => items.flatMap((item) => (item.work?.prs ?? []).map((pr) => ({ projectId: pr.projectId, kind: 'PR' as const, number: pr.number }))),
    [items],
  )
  const prLookup = useReferenceStatuses(prRequests)
  // In the sidebar an expanded item shows its own PR and worker, shared or not.
  const linksOf = (item: WhatsLeftItem) => {
    const links = deriveItemLinks([item], (pr) => prLookup({ projectId: pr.projectId, kind: 'PR', number: pr.number })?.status)
    return { pr: links.rowPr.get(item.id), worker: links.rowWorker.get(item.id) }
  }

  const failed = (cause: unknown) => toast(cause instanceof Error ? cause.message : 'Could not update checklist.', { tone: 'danger' })
  const persistChecklist = (next: GoalChecklist) => updateGoal.mutate({ checklist: next }, { onError: failed })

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

  const addItem = (title: string) => checklistItems.add.mutate({ title, addedBy: 'user' }, { onError: failed })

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
      const existing = prTask ? findExistingPrRun(runsIndex.data?.runs ?? [], projectId, prTask.prNumber, prTask.kind) : undefined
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
      next.gaps = (next.gaps ?? []).map((g) => (g.id === item.gapId ? { ...g, taskRef: { projectId, runId, linkedAt } } : g))
      await updateGoal.mutateAsync({ checklist: next })
      await queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(manager.id, goal.id), exact: true })
      toast(continued ? `Continued existing ${prTask!.kind} task for PR #${prTask!.prNumber}.` : `Started a task for “${item.title}”.`)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not start task.', { tone: 'danger' })
    } finally {
      setStartingGapId(null)
    }
  }

  return {
    items,
    openItems: items.filter((item) => !item.done),
    doneItems: items.filter((item) => item.done),
    linksOf,
    toggleItem,
    dismissItem,
    addItem,
    startGapTask,
    startingGapId,
  }
}

/** An expanded item's default detail: its one status line, the task doing it, its PR and where it was raised. */
export function ItemStatusDetail({ item, pr, worker, scope, tasks }: { item: WhatsLeftItem; pr?: ItemPr | undefined; worker?: ItemWorker | undefined; scope: GoalScope; tasks?: readonly GoalTask[] | undefined }) {
  const status = item.mine && item.work ? itemStatusText(item.work, item) : item.sub
  // With the goal's tasks, the item lists its own tasks (and its Raised link) under the status line.
  if (tasks) {
    return (
      <span className="flex min-w-0 flex-col gap-0.5">
        {status || pr ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-muted-foreground" data-slot="whats-left-item-status">
            {status ? <span data-slot="whats-left-item-status-text">{status}</span> : null}
            {pr ? <PrChip pr={pr} /> : null}
          </span>
        ) : null}
        <GoalItemTasks item={item} tasks={tasks} scope={scope} />
      </span>
    )
  }
  if (!status && !worker && !pr && !item.fromMessageId) return null
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-label text-muted-foreground" data-slot="whats-left-item-status">
      {status ? <span data-slot="whats-left-item-status-text">{status}</span> : null}
      {worker ? <WorkerChip worker={worker} scope={scope} onNavigate={() => {}} /> : null}
      {pr ? <PrChip pr={pr} /> : null}
      {item.fromMessageId ? (
        <Link
          to={`${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}`}
          data-slot="whats-left-item-message"
          className="text-soft-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          Raised in the chat
        </Link>
      ) : null}
    </span>
  )
}

function SidebarItem({ item, expanded, onExpand, onToggle, onDismiss, detail, onStartGap, startingGap }: {
  item: WhatsLeftItem
  expanded: boolean
  onExpand: () => void
  onToggle: () => void
  onDismiss: () => void
  detail: ReactNode
  onStartGap?: (() => void) | undefined
  startingGap: boolean
}) {
  return (
    <div data-slot={`whats-left-item-${item.id}`} data-expanded={expanded || undefined} className={cn('group rounded-lg', expanded && 'bg-muted/50')}>
      <div className="flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted">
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
        <button
          type="button"
          aria-expanded={expanded}
          data-slot="checklist-item-expand"
          onClick={onExpand}
          title={item.title}
          className={cn(
            'min-w-0 flex-1 text-left text-ui text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
            expanded ? 'break-words' : 'truncate',
            item.done && 'text-muted-foreground line-through',
          )}
        >
          {item.title}
        </button>
        <button
          type="button"
          aria-label={`Dismiss ${item.title}`}
          onClick={onDismiss}
          className="flex size-5 shrink-0 items-center justify-center rounded text-soft-foreground opacity-0 group-hover:opacity-60 hover:bg-muted hover:text-foreground hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-60"
        >
          <XIcon className="size-3" aria-hidden="true" />
        </button>
      </div>
      {expanded ? (
        <div data-slot="checklist-item-detail" className="flex flex-col gap-1 pr-2 pb-2 pl-8">
          {detail}
          {item.href ? (
            <Link to={item.href} className="self-start text-label text-muted-foreground underline underline-offset-2 hover:text-foreground">
              Open
            </Link>
          ) : null}
          {onStartGap && !item.done ? (
            <Button type="button" variant="outline" size="sm" disabled={startingGap} data-slot={`whats-left-start-${item.gapId}`} onClick={onStartGap} className="h-6 self-start px-2 text-label">
              {startingGap ? 'Starting…' : 'Start task'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The sidebar lists open checklist items. The goal's Done view lists the completed items
 * with the same row actions.
 */
export function GoalChecklistSection({ manager, goal, view, mergeLinks, scope, mode = 'sidebar', onShowDone, focusNonce = 0, renderItemDetail, markingDone = false, onMarkDone }: {
  manager: ManagerSummary
  goal: GoalSummary
  view: GoalTasksView
  mergeLinks?: ReadonlyMap<string, string> | undefined
  scope: GoalScope
  mode?: 'sidebar' | 'done'
  onShowDone?: () => void
  /** Bumped by the header's "N left": scroll to the checklist and focus it. */
  focusNonce?: number
  /** An expanded item's detail; defaults to its status line. */
  renderItemDetail?: (item: WhatsLeftItem) => ReactNode
  markingDone?: boolean
  /** On a phone, where the header has no room for it: mark the goal done from the list. */
  onMarkDone?: ((openChecklistItems?: readonly string[]) => void) | undefined
}) {
  const checklist = useGoalChecklist({ manager, goal, view, mergeLinks, scope })
  const { openItems, doneItems } = checklist
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [newItemText, setNewItemText] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (!focusNonce || !heading.current) return
    heading.current.scrollIntoView({ block: 'start' })
    heading.current.focus({ preventScroll: true })
  }, [focusNonce])

  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const row = (item: WhatsLeftItem) => {
    const open = expanded.has(item.id)
    const detail = open ? (renderItemDetail ? renderItemDetail(item) : <ItemStatusDetail item={item} {...checklist.linksOf(item)} scope={scope} tasks={view.tasks} />) : null
    return (
      <SidebarItem
        key={item.id}
        item={item}
        expanded={open}
        onExpand={() => toggleExpand(item.id)}
        onToggle={() => checklist.toggleItem(item)}
        onDismiss={() => checklist.dismissItem(item)}
        detail={detail}
        onStartGap={item.gap ? () => void checklist.startGapTask(item) : undefined}
        startingGap={checklist.startingGapId === item.gapId}
      />
    )
  }

  const addItem = () => {
    const title = newItemText.trim()
    if (!title) return
    setNewItemText('')
    checklist.addItem(title)
  }

  if (mode === 'done') {
    return (
      <section aria-label="Done checklist items" data-slot="goal-checklist-done-list" className="flex flex-col gap-1">
        {doneItems.length
          ? doneItems.map(row)
          : <p className="px-2 py-1 text-meta text-muted-foreground">No completed checklist items.</p>}
      </section>
    )
  }

  return (
    <section id="goal-checklist" aria-labelledby="goal-checklist-heading" data-slot="goal-checklist" className="flex flex-col gap-0.5">
      <h3
        ref={heading}
        id="goal-checklist-heading"
        tabIndex={-1}
        className="flex scroll-mt-3 items-center gap-1.5 rounded px-2 pt-1 pb-0.5 text-meta font-semibold text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        TODO Checklist{' '}
        <span data-slot="goal-checklist-count" className={cn('font-normal tabular-nums', openItems.length === 0 && doneItems.length > 0 && 'text-success-strong')}>
          {openItems.length === 0 ? (doneItems.length ? 'Nothing left' : '') : `${openItems.length} left`}
        </span>
      </h3>
      {openItems.length === 0 && doneItems.length === 0 ? (
        <p className="px-2 py-1 text-meta text-muted-foreground">Nothing on the checklist yet.</p>
      ) : null}
      {openItems.length ? (
        <div className="flex flex-col gap-0.5" data-slot="whats-left-open">
          {openItems.map(row)}
        </div>
      ) : null}
      {doneItems.length > 0 && onShowDone ? (
        <button
          type="button"
          data-slot="goal-checklist-done-toggle"
          onClick={onShowDone}
          className="flex items-center gap-1 self-start rounded-md px-2 py-1 text-meta text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          Done <span className="tabular-nums">({doneItems.length})</span>
        </button>
      ) : null}
      <form
        className="mt-0.5 flex items-center gap-1 px-1"
        onSubmit={(event) => {
          event.preventDefault()
          addItem()
        }}
      >
        <Input
          value={newItemText}
          onChange={(event) => setNewItemText(event.target.value)}
          placeholder="Add your own item"
          aria-label="Add your own checklist item"
          data-slot="whats-left-add-input"
          className="h-7 border-transparent bg-transparent text-meta shadow-none hover:border-border focus-visible:border-border"
        />
        <Button type="submit" variant="ghost" size="icon-sm" aria-label="Add" disabled={!newItemText.trim()} data-slot="whats-left-add-btn">
          <PlusIcon className="size-3.5" aria-hidden="true" />
        </Button>
      </form>
      {onMarkDone ? (
        openItems.length === 0 ? (
          <Button type="button" size="sm" className="mx-1 mt-1 self-start" disabled={markingDone} data-slot="whats-left-mark-done" onClick={() => onMarkDone()}>
            <CheckIcon className="size-3.5" aria-hidden="true" />
            Mark goal as done
          </Button>
        ) : (
          <button
            type="button"
            disabled={markingDone}
            data-slot="whats-left-done-anyway"
            onClick={() => onMarkDone(openItems.map((item) => item.title))}
            className="mx-2 mt-1 self-start text-meta text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            Mark goal as done anyway
          </button>
        )
      ) : null}
    </section>
  )
}
