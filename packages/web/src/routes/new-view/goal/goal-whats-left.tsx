import { useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon, PlusIcon, XIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'

import { cez, unwrap } from '@/api/client'
import { goalQueryKeys, linkTaskToGoal, type GoalChecklist } from '@/api/goals'
import { useReferenceStatuses, useRunsIndex } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import type { ManagerSummary, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { classifyNewViewPrTask, continueExistingPrRun, findExistingPrRun } from '../pr-task-reuse'
import { useUpdateGoal, type GoalSummary, type GoalTask } from './goal-data'
import { groupCodeChanges, taskHref, type GoalScope } from './goal-panel'

export interface WhatsLeftItem {
  id: string
  title: string
  sub?: string
  done: boolean
  href?: string
  gap?: boolean
  gapId?: string
  mine?: boolean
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

  // 2. Non-PR live or failed tasks
  for (const task of tasks) {
    if (task.prNumber !== undefined) continue
    const id = `task:${task.projectId}/${task.runId}`
    if (dismissed[id]) continue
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
      mine: true,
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
  tasks,
  mergeLinks,
  scope,
  phone,
  markingDone,
  onMarkDone,
}: {
  manager: ManagerSummary
  goal: GoalSummary
  tasks: readonly GoalTask[]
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
  const queryClient = useQueryClient()
  const runsIndex = useRunsIndex()

  const prRequests = useMemo(
    () =>
      tasks.flatMap((t) =>
        t.prNumber !== undefined ? [{ projectId: t.projectId, kind: 'PR' as const, number: t.prNumber }] : [],
      ),
    [tasks],
  )
  const lookup = useReferenceStatuses(prRequests)
  const prStatuses = useMemo(() => {
    const map = new Map<string, ReferenceStatus>()
    for (const t of tasks) {
      if (t.prNumber === undefined) continue
      const entry = lookup({ projectId: t.projectId, kind: 'PR', number: t.prNumber })
      if (entry?.status) map.set(`${t.projectId}#${t.prNumber}`, entry.status)
    }
    return map
  }, [tasks, lookup])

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

  const toggleItem = (item: WhatsLeftItem) => {
    const next = emptyChecklist(goal.checklist)
    if (item.mine) {
      next.mine = (next.mine ?? []).map((m) => (m.id === item.id ? { ...m, done: !m.done } : m))
    } else {
      next.ticked = { ...(next.ticked ?? {}), [item.id]: !item.done }
    }
    persistChecklist(next)
  }

  const dismissItem = (item: WhatsLeftItem) => {
    const next = emptyChecklist(goal.checklist)
    if (item.mine) {
      next.mine = (next.mine ?? []).filter((m) => m.id !== item.id)
    } else {
      next.dismissed = { ...(next.dismissed ?? {}), [item.id]: true }
    }
    persistChecklist(next)
  }

  const addMine = () => {
    const title = newItemText.trim()
    if (!title) return
    const next = emptyChecklist(goal.checklist)
    const id = `mine:${Date.now().toString(36)}`
    next.mine = [...(next.mine ?? []), { id, title, done: false }]
    setNewItemText('')
    persistChecklist(next)
  }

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
        const created = await unwrap(
          await cez.api.v1.p[':projectId'].runs.$post({
            param: { projectId: encodeURIComponent(projectId) },
            json: { workflow: 'quick-task', task: promptText },
          }),
          `/p/${projectId}/runs`,
        )
        const run = 'runs' in created ? created.runs[0] : created
        if (!run) throw new Error('Task did not return a run id.')
        runId = run.id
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
                className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-pending px-1 text-[10px] font-semibold text-background tabular-nums"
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
}: {
  item: WhatsLeftItem
  onToggle: () => void
  onDismiss: () => void
  onStartGap?: () => void
  startingGap?: boolean
  onNavigate: () => void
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
