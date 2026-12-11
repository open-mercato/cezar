import { useQueries, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronRightIcon } from 'lucide-react'
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { goalQueryKeys, linkTaskToGoal } from '@/api/goals'
import { runReferenceQuery } from '@/api/new-view-runs'
import { createWorkspaceTask } from '@/api/managers'
import { useReferenceStatuses, workspaceQueryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { inlineReferenceText } from '@/lib/managers'
import { scopeTo } from '@/lib/project-router'
import { scrollIntoOwnContainer } from '@/lib/scroll-within'
import { taskState } from '@/lib/task-state'
import { runTitle } from '@/lib/task-groups'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn, isHttpUrl } from '@/lib/utils'
import { isQuickTasksGoal, type ManagerSummary, type ProjectsResponse, type ReferenceStatus } from '@open-mercato/cezar-api-client'

import { classifyNewViewPrTask, continueExistingPrRun, findExistingPrRun } from '../pr-task-reuse'
import { useNewViewPhone } from '../new-view-shell'
import { ChecklistPrChip, ChecklistQuickChips, itemPrKey, itemPullRequests } from './goal-checklist-quick-chips'
import { GoalChecklistOrderList } from './goal-checklist-order'
import { useUpdateGoal, type GoalSummary, type GoalTask } from './goal-data'
import { useChecklistItemActions } from './goal-checklist-item-actions'
import { GoalChecklistRemovalControl, useRequestChecklistRemoval } from './goal-checklist-removal'
import { ChecklistSidebarItem, routineChecklistStatusText } from './goal-checklist-sidebar-item'
import { itemNextStep } from './goal-item-next-step'
import { ItemRaisedInChat, itemTasks } from './goal-item-tasks'
import { goalPath, goalTaskPath } from '../paths'
import { GoalDatedList, GoalListView, GoalScopeContext, GoalTaskListOriginContext, taskHref, type GoalDatedListRow, type GoalScope } from './goal-panel'
import { goalPrKey, type GoalTasksView } from './goal-tasks'
import {
  deriveWhatsLeftItems,
  emptyChecklist,
  fallbackWork,
  hasRoutines,
  ROUTINE_EMPTY_CHECKLIST,
  type ItemPr,
  type ItemWorker,
  type WhatsLeftItem,
} from './goal-whats-left'

/** A goal's checklist, task links and item actions (prototype `leftItems`). */
export function useGoalChecklist({ manager, goal, view, mergeLinks, scope }: {
  manager: ManagerSummary
  goal: GoalSummary
  view: GoalTasksView
  mergeLinks?: ReadonlyMap<string, string> | undefined
  scope: GoalScope
}) {
  const [startingGapId, setStartingGapId] = useState<string | null>(null)
  const updateGoal = useUpdateGoal(manager.id, goal.id)
  const requestRemoval = useRequestChecklistRemoval(manager.id, goal.id)
  const itemActions = useChecklistItemActions(manager.id, goal.id, manager.inactive !== undefined)
  const queryClient = useQueryClient()
  const { tasks, prStatuses } = view

  const derived = useMemo(() => deriveWhatsLeftItems(goal, tasks, mergeLinks, scope, prStatuses), [goal, tasks, mergeLinks, scope, prStatuses])
  // Older goals without a stored worker still resolve the linked task by its exact id.
  const goalTasksByKey = useMemo(() => new Map(tasks.map((task) => [`${task.projectId}/${task.runId}`, task])), [tasks])
  const missingWorkers = useMemo(() => {
    const refs = new Map<string, NonNullable<WhatsLeftItem['task']>>()
    for (const item of derived) {
      if (!item.mine || item.work || !item.task) continue
      const key = `${item.task.projectId}/${item.task.runId}`
      if (!goalTasksByKey.has(key)) refs.set(key, item.task)
    }
    return [...refs.values()]
  }, [derived, goalTasksByKey])
  // Each open item's task, for its diff signal; the index row carries `diffStat` when known.
  const primaryRefs = useMemo(() => {
    const refs = new Map(missingWorkers.map((task) => [`${task.projectId}/${task.runId}`, task] as const))
    for (const item of derived) {
      if (item.done) continue
      const [task] = itemTasks(item, tasks)
      const ref = task ?? item.task
      if (ref) refs.set(`${ref.projectId}/${ref.runId}`, { projectId: ref.projectId, runId: ref.runId })
    }
    return [...refs.values()]
  }, [derived, missingWorkers, tasks])
  const workers = useQueries({
    queries: primaryRefs.map((task) => ({ ...runReferenceQuery(task.projectId, { runId: task.runId }), staleTime: 60_000 })),
    combine: (queries) => queries.flatMap((query) => query.data?.runs ?? []),
  })
  const items = useMemo(
    () =>
      derived.map((item) => {
        if (!item.mine || item.work) return item
        const run = item.task ? workers.find((entry) => entry.projectId === item.task!.projectId && entry.id === item.task!.runId) : undefined
        const goalTask = item.task ? goalTasksByKey.get(`${item.task.projectId}/${item.task.runId}`) : undefined
        const worker: ItemWorker | undefined = item.task && (run || goalTask)
          ? { ...item.task, title: run ? runTitle(run) : goalTask!.title, taskState: run ? taskState(run) : goalTask!.taskState }
          : undefined
        return { ...item, work: fallbackWork(item, worker) }
      }),
    [derived, goalTasksByKey, workers],
  )
  const links = useMemo(() => new Map(items.map((item) => {
    const linkedTasks = itemTasks(item, tasks)
    return [item.id, { tasks: linkedTasks, prs: itemPullRequests(item, linkedTasks, item.done) }] as const
  })), [items, tasks])
  const prRequests = useMemo(() => {
    const taskPrs = new Set(tasks.filter((task) => task.prNumber !== undefined).map(goalPrKey))
    return [...links.values()].flatMap(({ prs }) => prs.flatMap((pr) =>
      pr.routineStatus !== undefined || taskPrs.has(itemPrKey(pr))
        ? []
        : [{ projectId: pr.projectId, kind: 'PR' as const, number: pr.number }],
    ))
  }, [links, tasks])
  const prLookup = useReferenceStatuses(prRequests)
  const statusOfPr = (pr: ItemPr) => pr.routineStatus !== undefined ? pr.routineStatus ?? undefined :
    prStatuses.get(itemPrKey(pr)) ??
    prLookup({ projectId: pr.projectId, kind: 'PR', number: pr.number })?.status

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
      const matches = prTask ? await queryClient.fetchQuery({
        ...runReferenceQuery(projectId, { pr: String(prTask.prNumber) }),
        staleTime: 0,
      }) : undefined
      const existing = prTask ? findExistingPrRun(matches?.runs ?? [], projectId, prTask.prNumber, prTask.kind) : undefined
      let runId: string
      let continued = false
      if (prTask && existing) {
        await continueExistingPrRun(projectId, existing.id, promptText)
        runId = existing.id
        continued = true
        await linkTaskToGoal(manager.id, goal.id, { projectId, runId })
      } else {
        // The workspace's own task route: the task runs on the workspace's accounts, not the project default.
        const created = await createWorkspaceTask(manager.id, { projectId, workflow: 'quick-task', task: promptText, goalId: goal.id })
        if (!created.goal) throw new Error(created.notice ?? 'The task started but could not be filed in this goal.')
        runId = created.runId
      }
      const next = emptyChecklist(goal.checklist)
      const linkedAt = new Date().toISOString()
      next.gaps = (next.gaps ?? []).map((g) => (g.id === item.gapId ? { ...g, taskRef: { projectId, runId, linkedAt } } : g))
      await updateGoal.mutateAsync({ checklist: next })
      await queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(manager.id, goal.id), exact: true })
      toast(continued ? `Continued existing ${prTask!.kind} task for PR #${prTask!.prNumber}.` : `Started a task for “${inlineReferenceText(item.title)}”.`)
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : 'Could not start task.', { tone: 'danger' })
    } finally {
      setStartingGapId(null)
    }
  }

  const diffOf = (task: { projectId: string; runId: string } | undefined) => {
    const stat = task && workers.find((run) => run.projectId === task.projectId && run.id === task.runId)?.diffStat
    return stat && (stat.adds || stat.dels) ? { adds: stat.adds, dels: stat.dels } : undefined
  }

  return {
    diffOf,
    openItems: items.filter((item) => !item.done),
    doneItems: items.filter((item) => item.done),
    links,
    statusOfPr,
    requestRemoval,
    itemActions,
    startGapTask,
    startingGapId,
  }
}

function ItemStatusDetail({ item, scope, tasks, prs, primary, statusOfPr }: {
  item: WhatsLeftItem
  scope: GoalScope
  tasks: readonly GoalTask[]
  prs: readonly ItemPr[]
  primary: ItemPr | undefined
  statusOfPr: (pr: ItemPr) => ReferenceStatus | undefined
}) {
  const next = itemNextStep(item, primary, primary && statusOfPr(primary), scope)
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const queryClient = useQueryClient()
  const projectId = item.task?.projectId ?? primary?.projectId ?? tasks[0]?.projectId
  const projects = queryClient.getQueryData<ProjectsResponse>(workspaceQueryKeys.projects)?.projects
  const projectName = projects?.find((project) => project.id === projectId)?.name ?? projectId
  return (
    <>
      <div data-slot="whats-left-item-status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-muted-foreground">
        <span data-slot="whats-left-item-status-text">{next.text}</span>
        {next.action ? (
          next.action.external ? (
            <a href={next.action.href} target="_blank" rel="noreferrer" data-slot="checklist-item-action" className="font-medium text-foreground underline underline-offset-2">
              {next.action.label}
            </a>
          ) : (
            <Link to={next.action.href} state={taskOrigin && next.action.href.startsWith(`${taskOrigin.fromGoalList.goal}/tasks/`) ? taskOrigin : undefined} data-slot="checklist-item-action" className="font-medium text-foreground underline underline-offset-2">{next.action.label}</Link>
          )
        ) : null}
      </div>
      {item.routine?.evidence ? <p className="text-label text-muted-foreground">{item.routine.evidence}</p> : null}
      {item.routine?.owner || item.routine?.source ? (
        <p data-slot="goal-checklist-item-origin" className="text-label wrap-anywhere text-muted-foreground">
          {[item.routine.owner && `Owner: ${item.routine.owner}`, item.routine.source].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      {projectId ? (
        <Link
          to={scopeTo(projectId, '/tasks')}
          aria-label={`Tasks in ${projectName}`}
          title={`Tasks in ${projectName}`}
          data-slot="goal-checklist-project"
          className="self-start text-label text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          {projectName}
        </Link>
      ) : null}
      {prs.length ? (
        <div data-slot="goal-checklist-preview-prs" className="flex flex-wrap gap-1">
          {prs.map((pr) => <ChecklistPrChip key={itemPrKey(pr)} pr={pr} status={statusOfPr(pr)} title={`#${pr.number} (${inlineReferenceText(item.title)})`} />)}
        </div>
      ) : null}
      <ItemRaisedInChat item={item} scope={scope} />
    </>
  )
}

function DoneChecklistToggle({ count, open, onClick }: { count: number; open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={open}
      aria-controls={open ? 'goal-checklist-done-list' : undefined}
      data-slot="goal-checklist-done-toggle"
      onClick={onClick}
      className={cn('flex items-center gap-1 self-start rounded-md px-2 py-1 text-meta text-muted-foreground hover:bg-muted hover:text-foreground', open && 'bg-muted text-foreground')}
    >
      <ChevronRightIcon className={cn('size-3.5', open && 'rotate-180')} aria-hidden="true" />
      Done <span className="tabular-nums">({count})</span>
    </button>
  )
}

function DoneChecklistList({ checklist, scope, focused }: { checklist: ReturnType<typeof useGoalChecklist>; scope: GoalScope; focused?: string | undefined }) {
  const sorted = checklist.doneItems.map((item) => {
    const time = Date.parse(item.doneAt ?? '')
    return { item, time: Number.isFinite(time) ? time : -Infinity }
  }).sort((a, b) => b.time - a.time)
  const rows = sorted.map(({ item }): GoalDatedListRow => {
    const { prs, tasks } = checklist.links.get(item.id)!
    const pr = prs[0]
    const status = pr && checklist.statusOfPr(pr)
    const [task] = tasks
    const raisedInChat = item.fromMessageId
      ? `${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}`
      : undefined
    const result = item.routine?.resultUrl
    return {
      key: item.id,
      slot: `whats-left-item-${item.id}`,
      className: cn('group/checklist-row', item.id === focused && 'rounded-lg ring-2 ring-primary/50'),
      title: item.title,
      state: item.closedPrHistory ? 'queued' : 'done',
      ...(item.closedPrHistory ? { statusLabel: 'Closed without merging' } : {}),
      statusText: item.routine ? routineChecklistStatusText(item.routine) : item.closedPrHistory ? 'Closed without merging' : 'Done',
      at: item.doneAt,
      ...(task ? { task } : { to: item.href ?? raisedInChat }),
      ...(pr ? { prChip: <ChecklistPrChip pr={pr} status={status} title={item.title} /> } : {}),
      actions: (
        <div className="flex items-center gap-1">
          {isHttpUrl(result) ? <a href={result} target="_blank" rel="noreferrer" className="text-meta text-muted-foreground underline">View result</a> : null}
          <GoalChecklistRemovalControl item={item} onRequest={checklist.requestRemoval} actions={checklist.itemActions} />
        </div>
      ),
    }
  })

  return (
    <section id="goal-checklist-done-list" aria-label="Done checklist items" data-slot="goal-checklist-done-list">
      <GoalScopeContext.Provider value={scope}>
        <GoalDatedList rows={rows} emptyMessage="No completed checklist items." />
      </GoalScopeContext.Provider>
    </section>
  )
}

/** The sidebar lists open checklist items. Done uses the goal's shared task list. */
export function GoalChecklistSection({ manager, goal, view, mergeLinks, scope, mode = 'sidebar', onShowDone, doneOpen = false, onClose, focusNonce = 0, focusItem, renderItemDetail, markingDone = false, onMarkDone }: {
  manager: ManagerSummary
  goal: GoalSummary
  view: GoalTasksView
  mergeLinks?: ReadonlyMap<string, string> | undefined
  scope: GoalScope
  mode?: 'sidebar' | 'done'
  onShowDone?: () => void
  doneOpen?: boolean
  onClose?: () => void
  /** Bumped by the header's "N left": scroll to the checklist and focus it. */
  focusNonce?: number
  /** A chat message's TODO chip: select and scroll to this item, once per navigation `key`. */
  focusItem?: { id: string; key: string } | undefined
  /** An expanded item's detail; defaults to its status line. */
  renderItemDetail?: (item: WhatsLeftItem) => ReactNode
  markingDone?: boolean
  /** On a phone, where the header has no room for it: mark the goal done from the list. */
  onMarkDone?: ((openChecklistItems?: readonly string[]) => void) | undefined
}) {
  const checklist = useGoalChecklist({ manager, goal, view, mergeLinks, scope })
  const { openItems, doneItems } = checklist
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const emptyRoutine = openItems.length === 0 && doneItems.length === 0 && hasRoutines(goal) && !isQuickTasksGoal(goal)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const phone = useNewViewPhone()
  const coarsePointer = useMediaQuery('(pointer: coarse)')
  // Use the compact controls in a narrow layout. The title still checks the pointer type for a hold.
  const compactReorder = phone || coarsePointer
  const [reordering, setReordering] = useState(false)
  const toggleReordering = compactReorder && openItems.length > 1
    ? () => setReordering((value) => !value)
    : undefined
  const heading = useRef<HTMLHeadingElement>(null)
  const root = useRef<HTMLElement | null>(null)
  const setRoot = (node: HTMLElement | null) => { root.current = node }
  const focusedFor = useRef<string | null>(null)
  const [doneFocus, setDoneFocus] = useState<string>()
  useEffect(() => {
    if (!doneFocus) return
    const timer = window.setTimeout(() => setDoneFocus(undefined), 2200)
    return () => window.clearTimeout(timer)
  }, [doneFocus])
  const checklistKey = `${manager.id}/${goal.id}/${mode}`
  const storedItems = goal.checklist?.mine
  const routineItems = goal.routineItems
  type ItemsInChecklist = { key: string; ids: ReadonlySet<string> }
  const knownItems = useRef<ItemsInChecklist | undefined>(undefined)
  const [highlighted, setHighlighted] = useState<ItemsInChecklist>()

  useEffect(() => {
    const previous = knownItems.current
    const ids = new Set([...(storedItems ?? []), ...(routineItems ?? [])].map((item) => item.id))
    knownItems.current = { key: checklistKey, ids }
    if (previous?.key !== checklistKey) {
      setHighlighted(undefined)
      return
    }
    if (mode !== 'sidebar') return
    const added = [...ids].filter((id) => !previous.ids.has(id))
    if (!added.length) return
    setHighlighted((current) => ({
      key: checklistKey,
      ids: new Set(current?.key === checklistKey ? [...current.ids, ...added] : added),
    }))
  }, [checklistKey, mode, storedItems, routineItems])

  useEffect(() => {
    if (!highlighted) return
    const timer = window.setTimeout(() => setHighlighted(undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [highlighted])

  useEffect(() => {
    if (!focusNonce || !heading.current) return
    scrollIntoOwnContainer(heading.current, 'start')
    heading.current.focus({ preventScroll: true })
  }, [focusNonce])

  const focusId = focusItem?.id
  const focusOpen = mode === 'sidebar' && openItems.some((item) => item.id === focusId)
  const focusDone = mode === 'done' && doneItems.some((item) => item.id === focusId)
  useEffect(() => {
    if (!focusItem || !(focusOpen || focusDone)) return
    const once = `${focusItem.key}:${focusItem.id}`
    if (focusedFor.current === once) return
    focusedFor.current = once
    if (focusDone) setDoneFocus(focusItem.id)
    if (focusOpen) {
      setExpanded((prev) => new Set([...prev, focusItem.id]))
      setHighlighted({ key: checklistKey, ids: new Set([focusItem.id]) })
    }
    const frame = window.requestAnimationFrame(() => {
      const slot = `whats-left-item-${focusItem.id}`
      const target = [...root.current?.querySelectorAll<HTMLElement>('[data-slot^="whats-left-item-"]') ?? []].find((node) => node.dataset.slot === slot)
      if (!target) return
      scrollIntoOwnContainer(target)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [focusItem, focusOpen, focusDone, checklistKey])

  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const isRunning = (item: WhatsLeftItem) => item.routine?.state === 'working'
    || checklist.links.get(item.id)!.tasks.some((task) => task.status === 'running' && task.taskState === 'in_progress')

  const row = (item: WhatsLeftItem, orderControl: ReactNode, running: boolean) => {
    const open = expanded.has(item.id)
    const { prs, tasks } = checklist.links.get(item.id)!
    const pr = prs.find((candidate) => {
      const status = checklist.statusOfPr(candidate)
      return status !== undefined && status !== 'merged' && status !== 'closed'
    }) ?? prs[0]
    const [task] = tasks
    const href = task ? taskHref(task, scope) : item.task ? goalTaskPath(scope.workspaceId, scope.goalId, item.task.projectId, item.task.runId) : undefined
    const raisedHref = item.fromMessageId ? `${goalPath(scope.workspaceId, scope.goalId)}#message-${encodeURIComponent(item.fromMessageId)}` : undefined
    const detail = open ? (renderItemDetail ? renderItemDetail(item) : (
      <ItemStatusDetail item={item} scope={scope} tasks={tasks} prs={prs} primary={pr} statusOfPr={checklist.statusOfPr} />
    )) : null
    return (
      <ChecklistSidebarItem
        key={item.id}
        item={item}
        highlighted={highlighted?.key === checklistKey && highlighted.ids.has(item.id)}
        expanded={open}
        onExpand={() => toggleExpand(item.id)}
        onRequestRemoval={checklist.requestRemoval}
        actions={checklist.itemActions}
        chips={(detailId) => (
          <ChecklistQuickChips
            title={item.title}
            pr={pr}
            prStatus={pr && checklist.statusOfPr(pr)}
            remaining={prs.length - (pr ? 1 : 0)}
            expanded={open}
            detailId={detailId}
            onShowAll={() => { if (!open) toggleExpand(item.id) }}
            diff={checklist.diffOf(task ?? item.task)}
          />
        )}
        taskHref={href}
        taskLinkState={href && taskOrigin && href.startsWith(`${taskOrigin.fromGoalList.goal}/tasks/`) ? taskOrigin : undefined}
        raisedHref={raisedHref}
        orderControl={orderControl}
        running={running}
        reordering={compactReorder && reordering}
        onToggleReordering={toggleReordering}
        detail={detail}
        onStartGap={item.gap && item.removal?.status !== 'pending' ? () => void checklist.startGapTask(item) : undefined}
        startingGap={checklist.startingGapId === item.gapId}
      />
    )
  }

  if (mode === 'done') {
    const list = <div ref={setRoot} className="contents"><DoneChecklistList checklist={checklist} scope={scope} focused={doneFocus} /></div>
    return onClose ? (
      <GoalListView
        slot="goal-done-checklist"
        onClose={onClose}
        heading={<h2 className="text-ui font-semibold">Done checklist items</h2>}
        actions={onShowDone ? <DoneChecklistToggle count={doneItems.length} open onClick={onShowDone} /> : null}
      >
        {list}
      </GoalListView>
    ) : list
  }

  return (
    <section ref={setRoot} id="goal-checklist" aria-labelledby="goal-checklist-heading" data-slot="goal-checklist" className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-1">
        <h3
          ref={heading}
          id="goal-checklist-heading"
          tabIndex={-1}
          className="flex scroll-mt-3 items-center gap-1.5 rounded px-2 pt-1 pb-0.5 text-meta font-semibold text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          Checklist{' '}
          <span data-slot="goal-checklist-count" className={cn('font-normal tabular-nums', openItems.length === 0 && doneItems.length > 0 && 'text-success-strong')}>
            {openItems.length === 0 ? (doneItems.length ? 'Nothing left' : '') : `${openItems.length} left`}
          </span>
        </h3>
        {toggleReordering && !coarsePointer ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={reordering}
            className="h-7 px-2 text-label text-muted-foreground"
            onClick={toggleReordering}
          >
            Reorder checklist
          </Button>
        ) : null}
      </div>
      {openItems.length === 0 && doneItems.length === 0 ? (
        <p data-slot="goal-checklist-empty" className="px-2 py-1 text-meta text-muted-foreground">{emptyRoutine ? `${ROUTINE_EMPTY_CHECKLIST}.` : 'Nothing on the checklist yet.'}</p>
      ) : null}
      {openItems.length ? (
        <GoalChecklistOrderList
          managerId={manager.id}
          goalId={goal.id}
          items={openItems}
          savedOrder={goal.checklistOrder}
          touch={compactReorder}
          reordering={reordering}
          isRunning={isRunning}
          className="flex flex-col gap-1"
          renderRow={row}
        />
      ) : null}
      {(doneItems.length > 0 || doneOpen) && onShowDone
        ? <DoneChecklistToggle count={doneItems.length} open={doneOpen} onClick={onShowDone} />
        : null}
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
