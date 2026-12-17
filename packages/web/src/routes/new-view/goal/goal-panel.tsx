import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon, XIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'

import { ReferenceChip } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { shortAge } from '@/lib/format'
import { hasReferenceMarker, inlineReferenceText } from '@/lib/managers'
import { ManagerReferenceText } from '@/routes/manager/manager-reference'
import { cn } from '@/lib/utils'
import { TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'

import { goalTaskPath, newViewTaskPath } from '../paths'
import { taskStateText } from '@/lib/task-state'
import type { GoalTask, TaskState } from './goal-data'
import { GoalPrStatusesContext, goalPrKey, isEndedGoalPr } from './goal-tasks'

const LIVE = new Set<TaskState>(['queued', 'in_progress', 'waiting_on_you'])
const isLive = (task: GoalTask) => LIVE.has(task.taskState)
/** Nothing left to do: a merged or closed PR's tasks are finished work. */
const FINISHED = new Set<TaskState>(['done', 'cancelled', 'closed_after_inactivity'])
export const isFinishedState = (state: TaskState) => FINISHED.has(state)
const isCode = (task: GoalTask) => task.prNumber !== undefined
const newest = (a: GoalTask, b: GoalTask) => (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0)
const hay = (task: GoalTask) => `${task.title} ${task.prNumber ? `#${task.prNumber}` : ''} ${task.branch ?? ''}`.toLowerCase()

const REVIEW_WORKFLOW_RE = /review/i
const REVIEW_OR_FIX_TITLE_RE = /^(re-?)?review\b|^fix review\b/i

export function isReviewTask(task: Pick<GoalTask, 'workflow' | 'title'>): boolean {
  return REVIEW_WORKFLOW_RE.test(task.workflow) || /^(re-?)?review\b/i.test(task.title.trim())
}

export interface CodeChangeGroup {
  /** Stable key: `${projectId}#${prNumber}`. */
  key: string
  projectId: string
  prNumber: number
  prUrl?: string
  prStatus?: GoalTask['prStatus']
  prBase?: GoalTask['prBase']
  /** Tasks folded into this pull request, newest first. */
  tasks: GoalTask[]
  /** Representative implementing task (or newest task if all are review/fix). */
  main: GoalTask
  title: string
  /** Aggregate state: waiting_on_you (or open merge) > in_progress > failed > queued > done. */
  state: TaskState
  lastActivityAt: string
  mergeLink?: string
}

const GROUP_RANK: Record<TaskState, number> = {
  waiting_on_you: 0,
  in_progress: 1,
  failed: 2,
  queued: 3,
  done: 4,
  cancelled: 5,
  closed_after_inactivity: 5,
}

/**
 * One row per pull request (prototype `prGroups`, #uc=pr-group): folds implementing, review, fix
 * and re-review tasks that share `${projectId}#${prNumber}` into one row, surfacing what needs
 * attention first.
 */
export function groupCodeChanges(
  tasks: readonly GoalTask[],
  mergeLinks?: ReadonlyMap<string, string>,
  prStatuses?: ReadonlyMap<string, NonNullable<GoalTask['prStatus']>>,
): CodeChangeGroup[] {
  const byKey = new Map<string, GoalTask[]>()
  for (const task of tasks) {
    if (task.prNumber === undefined) continue
    const key = `${task.projectId}#${task.prNumber}`
    const bucket = byKey.get(key)
    if (bucket) bucket.push(task)
    else byKey.set(key, [task])
  }
  const groups: CodeChangeGroup[] = []
  for (const [key, bucket] of byKey) {
    const sorted = [...bucket].sort(newest)
    const first = sorted[0]!
    const prStatus = sorted.some((task) => task.prStatus === 'merged')
      ? 'merged'
      : prStatuses?.get(key) ?? sorted.find((task) => task.prStatus)?.prStatus
    const ended = isEndedGoalPr(prStatus)
    const mergeLink = ended ? undefined : mergeLinks?.get(key)
    const states = sorted.map((t) => t.taskState)
    const state: TaskState =
      mergeLink || states.includes('waiting_on_you')
        ? 'waiting_on_you'
        : states.includes('in_progress')
          ? 'in_progress'
          : states.includes('failed')
            ? 'failed'
            : states.includes('queued')
              ? 'queued'
              : first.taskState
    const main =
      sorted.find((t) => !isReviewTask(t) && !REVIEW_OR_FIX_TITLE_RE.test(t.title.trim())) ??
      sorted.find((t) => !isReviewTask(t)) ??
      sorted.find((t) => t.taskState === 'waiting_on_you') ??
      first
    const prUrl = sorted.find((t) => t.prUrl)?.prUrl
    const base = sorted.find((task) => task.prBase)?.prBase
    const prBase = base && !ended && sorted.every((task) => (!task.prUrl || task.prUrl === prUrl) && (!task.prBase || task.prBase.url === base.url))
      ? base
      : undefined
    groups.push({
      key,
      projectId: first.projectId,
      prNumber: first.prNumber!,
      ...(prUrl ? { prUrl } : {}),
      ...(prStatus ? { prStatus } : {}),
      ...(prBase ? { prBase } : {}),
      tasks: sorted,
      main,
      title: main.title,
      state,
      lastActivityAt: first.lastActivityAt,
      ...(mergeLink ? { mergeLink } : {}),
    })
  }
  return groups.sort(
    (a, b) =>
      GROUP_RANK[a.state] - GROUP_RANK[b.state] ||
      (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0),
  )
}

/** Where a task opens: inside its goal's page when the goal is known, else the new view's task page; its changes when it has a pull request. */
export function taskHref(task: GoalTask, scope?: GoalScope | null): string {
  if (scope) return goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId, isCode(task) ? 'changes' : undefined)
  return newViewTaskPath(task.projectId, task.runId, isCode(task) ? 'changes' : undefined)
}

/** The goal a panel belongs to: its tasks open inside that goal's page (prototype `taskView`). */
export interface GoalScope { workspaceId: string; goalId: string }
export const GoalScopeContext = createContext<GoalScope | null>(null)

/** Phone lists and Done keep their goal history entry so a task can return to its list. */
export type PhoneGoalList = { kind: 'rail' } | { kind: 'tasks'; filter: AllTasksFilter } | { kind: 'done' }
export interface GoalTaskListOrigin { fromGoalList: { goal: string; list: PhoneGoalList } }
export const GoalTaskListOriginContext = createContext<GoalTaskListOrigin | undefined>(undefined)

const useTaskHref = () => {
  const scope = useContext(GoalScopeContext)
  return (task: GoalTask) => taskHref(task, scope)
}

interface GoalPrReference {
  projectId: string
  number: number
  url?: string | undefined
  status?: GoalTask['prStatus']
  lookupStatus?: boolean
}

function taskPrReference(task: GoalTask): GoalPrReference | undefined {
  if (task.prNumber === undefined) return undefined
  return { projectId: task.projectId, number: task.prNumber, url: task.prUrl }
}

function GoalPrChip({ pr, title }: { pr: GoalPrReference; title: string }) {
  const statuses = useContext(GoalPrStatusesContext)
  const lookupStatus = pr.lookupStatus !== false
  const status = pr.status ?? (lookupStatus ? statuses.get(goalPrKey({ projectId: pr.projectId, prNumber: pr.number })) : undefined)
  return <ReferenceChip reference={{ kind: 'PR', number: pr.number, ...(pr.url ? { url: pr.url } : {}) }} taskTitle={inlineReferenceText(title)} projectId={pr.projectId} lookupStatus={lookupStatus} {...(status ? { status } : {})} />
}

function PrStackLink({ base }: { base: NonNullable<GoalTask['prBase']> }) {
  return (
    <a
      href={base.url}
      target="_blank"
      rel="noreferrer"
      title={`Stacked on #${base.number}`}
      aria-label={`Stacked on #${base.number}`}
      data-slot="goal-pr-stack"
      className="relative z-10 shrink-0 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      ↳ on #{base.number}
    </a>
  )
}

/** A row of the panel's Done section: a finished pull request's group, or a finished task without one. */
export type GoalRailDoneItem = { kind: 'group'; group: CodeChangeGroup } | { kind: 'task'; task: GoalTask }

/** Tasks a checklist item links (`viaItem`), under that item's title. */
export interface RailItemGroup {
  key: string
  label: string
  tasks: GoalTask[]
}

export interface GoalRailSections {
  /** Pull requests still in play (live, waiting on you or failed), needing-you first. */
  code: CodeChangeGroup[]
  /** Tasks without a pull request still in play: live or failed. */
  other: GoalTask[]
  /** Finished work, newest first: merged or closed pull requests and finished tasks. */
  done: GoalRailDoneItem[]
  /** Item-linked children under the row of the lead that dispatched them, keyed `project/runId` of the lead. */
  nested: ReadonlyMap<string, RailItemGroup[]>
  /** Item-linked children still in play whose lead is not a row beside them. */
  looseLive: RailItemGroup[]
  /** Finished item-linked children whose lead is not a row in Done. */
  looseDone: RailItemGroup[]
}

const taskKey = (task: Pick<GoalTask, 'projectId' | 'runId'>) => `${task.projectId}/${task.runId}`

function byItem(tasks: readonly GoalTask[]): RailItemGroup[] {
  const groups = new Map<string, RailItemGroup>()
  for (const task of [...tasks].sort(newest)) {
    const key = task.items?.map((item) => item.id).join('+') || '-'
    const group = groups.get(key)
    if (group) group.tasks.push(task)
    else groups.set(key, { key, label: task.items?.map((item) => item.title).join(' · ') || 'Checklist item', tasks: [task] })
  }
  return [...groups.values()]
}

export const railItemTaskCount = (groups: readonly RailItemGroup[]) => groups.reduce((sum, group) => sum + group.tasks.length, 0)

/**
 * The rail's sections by real state: a merged or closed PR's group is Done, not a Code change. A task
 * reached only through a checklist item nests under its lead's row when that row sits in the same
 * section, else stands under its item's title in its own state's section.
 */
export function goalRailSections(tasks: readonly GoalTask[], mergeLinks?: ReadonlyMap<string, string>): GoalRailSections {
  const own = tasks.filter((task) => !task.viaItem)
  const groups = groupCodeChanges(own, mergeLinks)
  const isFinishedGroup = (group: CodeChangeGroup) => group.prStatus ? isEndedGoalPr(group.prStatus) : isFinishedState(group.state)
  const lastOf = (item: GoalRailDoneItem) => (item.kind === 'group' ? item.group.lastActivityAt : item.task.lastActivityAt)
  const done: GoalRailDoneItem[] = [
    ...groups.filter(isFinishedGroup).map((group) => ({ kind: 'group' as const, group })),
    ...own.filter((task) => !isCode(task) && isFinishedState(task.taskState)).map((task) => ({ kind: 'task' as const, task })),
  ].sort((a, b) => (lastOf(a) < lastOf(b) ? 1 : lastOf(a) > lastOf(b) ? -1 : 0))
  const code = groups.filter((group) => !isFinishedGroup(group))
  const other = own.filter((task) => !isCode(task) && !isFinishedState(task.taskState)).sort(newest)
  const liveRows = new Set([...code.flatMap((group) => group.tasks), ...other].map(taskKey))
  const doneRows = new Set(done.flatMap((item) => (item.kind === 'group' ? item.group.tasks : [item.task])).map(taskKey))
  const nestedTasks = new Map<string, GoalTask[]>()
  const looseLive: GoalTask[] = []
  const looseDone: GoalTask[] = []
  for (const task of tasks) {
    if (!task.viaItem) continue
    const finished = isFinishedState(task.taskState)
    const lead = task.leadRunId ? `${task.projectId}/${task.leadRunId}` : undefined
    if (lead && (finished ? doneRows : liveRows).has(lead)) nestedTasks.set(lead, [...(nestedTasks.get(lead) ?? []), task])
    else (finished ? looseDone : looseLive).push(task)
  }
  const nested = new Map([...nestedTasks].map(([lead, children]) => [lead, byItem(children)] as const))
  return { code, other, done, nested, looseLive: byItem(looseLive), looseDone: byItem(looseDone) }
}

/**
 * The goal's side panel: its checklist is the work. Routines and "See all tasks" are pinned under the
 * scroller, routines right above the link, so a long checklist never pushes them away (item-70e2dc,
 * design goal-routine-design.html variant C).
 */
export function GoalPanel({ tasks, allOpen, onToggleAll, onHide, className, routines, checklist, inert }: {
  tasks: readonly GoalTask[]
  /** The goal's checklist (`GoalChecklistSection`), first in the panel. */
  checklist?: React.ReactNode
  /** The Routines section (`GoalRoutines`), pinned at the bottom above "See all tasks". */
  routines?: React.ReactNode
  allOpen: boolean
  onToggleAll: () => void
  onHide?: (() => void) | undefined
  className?: string
  inert?: boolean
}) {
  return (
    <aside id="goal-panel" inert={inert} aria-label="Checklist and tasks of this goal" data-slot="goal-panel" className={cn('flex min-h-0 flex-col overflow-hidden', className)}>
      <div data-slot="goal-panel-scroll" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3">
        {checklist || onHide ? (
          <div className="relative">
            {checklist}
            {onHide ? (
              <Button variant="ghost" size="icon-sm" aria-label="Hide the goal panel" title="Hide" onClick={onHide} className={cn(checklist && 'absolute top-0 right-0')}>
                <XIcon aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {routines ? (
        <div data-slot="goal-panel-routines-dock" className="max-h-[45%] shrink-0 overflow-y-auto overscroll-contain border-t border-border px-4 py-2 empty:hidden">
          {routines}
        </div>
      ) : null}
      {tasks.length ? (
        <div data-slot="goal-panel-footer" className="shrink-0 border-t border-border px-4 py-2">
          <button
            type="button"
            data-slot="goal-panel-all"
            aria-pressed={allOpen}
            title={allOpen ? 'Back to the chat' : 'Open the full list'}
            onClick={onToggleAll}
            className={cn('flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted', allOpen && 'bg-muted font-semibold')}
          >
            See all tasks
            <span className="flex-1" />
            {allOpen ? <XIcon aria-hidden="true" className="size-3.5" /> : <ChevronRightIcon aria-hidden="true" className="size-3.5" />}
          </button>
        </div>
      ) : null}
    </aside>
  )
}

export type AllTasksFilter = 'all' | 'code' | 'live' | 'failed'
const PAGE = 40

export function GoalListView({ slot, heading, actions, onClose, children }: {
  slot: string
  heading: ReactNode
  actions?: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  return (
    <div data-slot="goal-list-scroll" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div data-slot={slot} className="mx-auto flex w-full max-w-[860px] flex-col gap-3 px-4 py-4 md:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" size="icon-sm" aria-label="Back to the chat" title="Back to the chat" onClick={onClose}>
            <ArrowLeftIcon aria-hidden="true" />
          </Button>
          <div className="min-w-0 flex-1">{heading}</div>
          {actions}
        </div>
        {children}
      </div>
    </div>
  )
}

function dayOf(date: Date, now = new Date()): string {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((start(now) - start(date)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

export interface GoalDatedListRow {
  key: string
  title: string
  state: TaskState
  at?: string | undefined
  task?: GoalTask
  to?: string | undefined
  pr?: GoalPrReference | undefined
  prChip?: ReactNode
  statusLabel?: string
  className?: string
  prBase?: GoalTask['prBase']
  relatedTasks?: readonly GoalTask[]
  statusText?: string
  actions?: ReactNode
  slot?: string
  foldSlot?: string
}

const rowLinkClass = 'min-w-0 flex-1 truncate outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50'

function DatedListRow({ row, expanded, onToggle }: { row: GoalDatedListRow; expanded: boolean; onToggle: () => void }) {
  const href = useTaskHref()
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const to = row.task ? href(row.task) : row.to
  const age = shortAge(row.at)
  const related = row.relatedTasks ?? []
  const hasRelated = related.length > 1
  const wrapMetadata = hasRelated || Boolean((row.pr || row.prChip) && row.actions)
  const metadata = [row.statusText, age].filter(Boolean).join(' · ')
  // Routine follow-ups carry `[[pr:…]]`/`[[task:…]]` markers: paint them as the chat's chips.
  const marked = hasReferenceMarker(row.title)
  const plainTitle = inlineReferenceText(row.title)

  return (
    <div data-slot={row.slot} className={row.className}>
      <div data-slot="goal-list-row" className={cn(
        'relative flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted',
        wrapMetadata && 'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-y-1',
      )}>
        <span className="relative z-10 flex"><TaskStateDot state={row.state} {...(row.statusLabel ? { label: row.statusLabel } : {})} /></span>
        {to && marked ? (
          <>
            {/* A link can't hold the chips' own links: it stays the row's overlay, the chips sit above it. */}
            <Link to={to} state={row.task ? taskOrigin : undefined} aria-label={plainTitle} data-slot="goal-list-row-link" className="absolute inset-0 rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
            <span title={plainTitle} data-slot="goal-list-row-title" className="min-w-0 flex-1 truncate text-ui"><ManagerReferenceText text={row.title} /></span>
          </>
        ) : to ? (
          <Link to={to} state={row.task ? taskOrigin : undefined} title={row.title} data-slot="goal-list-row-title" className={cn(rowLinkClass, 'text-ui')}>
            {row.title}
          </Link>
        ) : (
          <span title={plainTitle} data-slot="goal-list-row-title" className="min-w-0 flex-1 truncate text-ui"><ManagerReferenceText text={row.title} /></span>
        )}
        <div className={cn('flex shrink-0 items-center gap-2', wrapMetadata && 'max-sm:col-span-2 max-sm:col-start-2 max-sm:row-start-2 max-sm:flex-wrap')}>
          <span className="relative z-10 flex items-center gap-1 empty:hidden">
            {row.prChip ?? (row.pr ? <GoalPrChip pr={row.pr} title={row.title} /> : null)}
            {row.prBase ? <PrStackLink base={row.prBase} /> : null}
            {hasRelated ? (
              <button type="button" aria-expanded={expanded} data-slot={row.foldSlot} onClick={onToggle} className="rounded px-1 text-meta text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground">
                {related.length} tasks
              </button>
            ) : null}
          </span>
          {metadata ? <span className="text-meta text-muted-foreground">{metadata}</span> : null}
        </div>
        {row.actions ? <div className={cn('relative z-10 flex shrink-0 items-center', wrapMetadata && 'max-sm:col-start-3 max-sm:row-start-1')}>{row.actions}</div> : null}
      </div>
      {hasRelated && expanded ? (
        <div className="mb-1 ml-5 flex flex-col border-l border-border pl-2">
          {related.map((task) => (
            <div key={taskKey(task)} className="relative flex items-center gap-2 rounded-lg px-2 py-1 hover:bg-muted">
              <span className="relative z-10 flex"><TaskStateDot state={task.taskState} /></span>
              <Link to={href(task)} state={taskOrigin} className={cn(rowLinkClass, 'text-meta text-foreground')}>{inlineReferenceText(task.title)}</Link>
              <span className="shrink-0 text-meta text-muted-foreground">{shortAge(task.lastActivityAt)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Both goal lists group and page their rows the same way. Callers supply the timestamp appropriate to the view. */
export function GoalDatedList({ rows, emptyMessage, pageKey = 0 }: { rows: readonly GoalDatedListRow[]; emptyMessage: string; pageKey?: number }) {
  const [limit, setLimit] = useState(PAGE)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => { setLimit(PAGE) }, [pageKey])
  const toggle = (key: string) => setExpanded((prev) => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  let lastDay: string | undefined
  return (
    <div className="flex flex-col">
      {rows.slice(0, limit).map((row, index) => {
        const parsed = row.at ? new Date(row.at) : undefined
        const date = parsed && Number.isFinite(parsed.getTime()) ? parsed : undefined
        const day = date?.toDateString()
        const showDay = index === 0 || day !== lastDay
        lastDay = day
        return (
          <div key={row.key}>
            {showDay ? <p data-slot="goal-list-day" className="pt-3 pb-1 text-meta font-semibold text-muted-foreground">{date ? dayOf(date) : 'Date unavailable'}</p> : null}
            <DatedListRow row={row} expanded={expanded.has(row.key)} onToggle={() => toggle(row.key)} />
          </div>
        )
      })}
      {rows.length === 0 ? <p className="py-6 text-center text-meta text-muted-foreground">{emptyMessage}</p> : null}
      {rows.length > limit ? (
        <Button variant="ghost" size="sm" className="mt-2 self-center" onClick={() => setLimit(limit + PAGE)}>
          <ChevronDownIcon aria-hidden="true" />
          Show {Math.min(PAGE, rows.length - limit)} more of {rows.length - limit}
        </Button>
      ) : null}
    </div>
  )
}

function allTasksGroupRow(group: CodeChangeGroup): GoalDatedListRow {
  return {
    key: group.key, title: group.title, state: group.state, at: group.lastActivityAt, task: group.main,
    pr: taskPrReference(group.main), prBase: group.prBase, relatedTasks: group.tasks,
    statusText: taskStateText(group.state, group.main),
    slot: `all-pr-${group.prNumber}`, foldSlot: `all-pr-fold-${group.prNumber}`,
  }
}

/** Every task the goal ran, for the record (prototype `allTasksView()`): filters (including Code changes), PR grouping, search, by day. */
export function AllTasksView({
  tasks,
  onClose,
  initialFilter = 'all',
  mergeLinks,
  allGoalsTo,
}: {
  tasks: readonly GoalTask[]
  onClose: () => void
  initialFilter?: AllTasksFilter
  mergeLinks?: ReadonlyMap<string, string>
  /** The All tasks view, one step out (design all-tasks Variant A's This goal / All goals switch). */
  allGoalsTo?: string
}) {
  const [filter, setFilter] = useState<AllTasksFilter>(initialFilter)
  useEffect(() => { setFilter(initialFilter) }, [initialFilter])
  const [query, setQuery] = useState('')
  const [pageKey, setPageKey] = useState(0)
  const all = useMemo(() => [...tasks].sort(newest), [tasks])
  const allGroups = useMemo(() => groupCodeChanges(all, mergeLinks), [all, mergeLinks])
  const counts: Record<AllTasksFilter, number> = {
    all: all.length,
    code: allGroups.length,
    live: all.filter(isLive).length,
    failed: all.filter((task) => task.taskState === 'failed').length,
  }
  const q = query.trim().toLowerCase()

  const rows = useMemo<GoalDatedListRow[]>(() => {
    const filteredTasks = all
      .filter((task) =>
        filter === 'all' ||
        filter === 'code'
          ? true
          : filter === 'live'
            ? isLive(task)
            : task.taskState === 'failed',
      )
      .filter((task) => !q || hay(task).includes(q))

    if (filter === 'code') {
      const groups = groupCodeChanges(filteredTasks, mergeLinks)
      return groups.map(allTasksGroupRow)
    }

    const groups = groupCodeChanges(filteredTasks, mergeLinks)
    const groupByTask = new Map<string, CodeChangeGroup>()
    for (const group of groups) {
      for (const task of group.tasks) groupByTask.set(`${task.projectId}/${task.runId}`, group)
    }
    const seenGroups = new Set<string>()
    const out: GoalDatedListRow[] = []
    for (const task of filteredTasks) {
      const group = groupByTask.get(`${task.projectId}/${task.runId}`)
      if (group) {
        if (seenGroups.has(group.key)) continue
        seenGroups.add(group.key)
        out.push(allTasksGroupRow(group))
      } else {
        out.push({ key: taskKey(task), title: task.title, state: task.taskState, at: task.lastActivityAt, task, pr: taskPrReference(task) })
      }
    }
    return out
  }, [all, filter, q, mergeLinks])

  const since = all.reduce<string | undefined>((min, task) => (min === undefined || task.createdAt < min ? task.createdAt : min), undefined)
  return (
    <GoalListView
      slot="goal-all-tasks"
      onClose={onClose}
      heading={(
        <>
          <p className="flex items-center gap-1 text-ui">
            <b className="font-semibold">{all.length} tasks</b>
            {allGoalsTo ? (
              <span role="group" aria-label="Scope" data-slot="goal-all-tasks-scope" className="ml-1 inline-flex rounded-full bg-muted p-0.5 text-label">
                <span aria-current="true" className="rounded-full bg-foreground px-2.5 py-0.5 text-background">This goal</span>
                <Link to={allGoalsTo} data-slot="goal-all-tasks-all-goals" className="rounded-full px-2.5 py-0.5 text-muted-foreground hover:text-foreground">All goals</Link>
              </span>
            ) : null}
            <TaskStateLegendButton />
            <span className="text-muted-foreground">· everything this goal ran, for the record</span>
          </p>
          {since ? <p className="text-meta text-muted-foreground">Since {dayOf(new Date(since))}</p> : null}
        </>
      )}
      actions={(
        <label className="flex w-64 items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-meta focus-within:ring-[3px] focus-within:ring-ring/50 max-md:w-full">
          <SearchIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a task or pull request" aria-label="Find a task or pull request" className="min-w-0 flex-1 bg-transparent outline-none" />
        </label>
      )}
    >
      <div role="group" aria-label="Filter tasks" className="flex flex-wrap gap-1 border-b border-border">
        {([['all', 'All'], ['code', 'Code changes'], ['live', 'Running'], ['failed', 'Failed']] as const)
          .filter(([key]) => key === 'all' || key === filter || counts[key] > 0)
          .map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              data-slot={`all-tasks-filter-${key}`}
              onClick={() => { setFilter(key); setPageKey((page) => page + 1) }}
              className={cn('-mb-px border-b-2 px-2.5 py-1.5 text-ui', filter === key ? 'border-foreground font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground')}
            >
              {label} <span className="text-meta tabular-nums text-muted-foreground">{counts[key]}</span>
            </button>
          ))}
      </div>
      <GoalDatedList rows={rows} emptyMessage="No task matches." pageKey={pageKey} />
    </GoalListView>
  )
}
