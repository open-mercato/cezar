import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, GitMergeIcon, ListChecksIcon, MessageSquareIcon, SearchIcon, XIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { ReferenceChip, useReferenceLink } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { shortAge } from '@/lib/format'
import { cn } from '@/lib/utils'
import { TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'

import { goalPath, goalTaskPath, newViewTaskPath } from '../paths'
import { RowMenu, useRowMenu, type RowMenuItem } from '../row-menu'
import { taskStateText } from '@/lib/task-state'
import type { GoalTask, TaskState } from './goal-data'
import { GoalPrStatusesContext, goalPrKey, isEndedGoalPr } from './goal-tasks'

const LIVE = new Set<TaskState>(['queued', 'in_progress', 'waiting_on_you'])
const isLive = (task: GoalTask) => LIVE.has(task.taskState)
/** Nothing left to do: a merged or closed PR's tasks land here, never under Code changes. */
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

/** The task open beside the panel (scenario `rail-select`): marked, and a second click goes back to the chat. */
export interface OpenTaskRef { projectId: string; runId: string }
const isOpen = (task: GoalTask, open: OpenTaskRef | null | undefined) => open?.projectId === task.projectId && open.runId === task.runId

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
  return <ReferenceChip reference={{ kind: 'PR', number: pr.number, ...(pr.url ? { url: pr.url } : {}) }} taskTitle={title} projectId={pr.projectId} lookupStatus={lookupStatus} {...(status ? { status } : {})} />
}

function PrChip({ task }: { task: GoalTask }) {
  const pr = taskPrReference(task)
  return pr ? <GoalPrChip pr={pr} title={task.title} /> : null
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

/** A rail task's menu: the row's own links (open, back to the chat, the merge question, its PR) in one list. */
function useRailTaskMenuItems(task: GoalTask, to: string, selected: boolean, mergeLink: string | undefined, navigate: (to: string) => void): RowMenuItem[] {
  const { kind, url } = useReferenceLink({
    kind: 'PR',
    ...(task.prNumber === undefined ? {} : { number: task.prNumber }),
    ...(task.prUrl ? { url: task.prUrl } : {}),
  }, task.projectId)
  const items: RowMenuItem[] = [
    selected
      ? { key: 'open', label: 'Back to the goal chat', icon: MessageSquareIcon, slot: 'rail-task-menu-open', onSelect: () => navigate(to) }
      : { key: 'open', label: 'Open task', icon: ListChecksIcon, slot: 'rail-task-menu-open', onSelect: () => navigate(to) },
  ]
  if (mergeLink) items.push({ key: 'merge', label: 'Merge? In the chat', icon: GitMergeIcon, slot: 'rail-task-menu-merge', onSelect: () => navigate(mergeLink) })
  if (kind === 'PR' && url && task.prNumber !== undefined) items.push({ key: 'pr', label: `Open pull request #${task.prNumber}`, icon: ExternalLinkIcon, slot: 'rail-task-menu-pr', onSelect: () => window.open(url, '_blank', 'noreferrer') })
  return items
}

function TaskRow({ task, selected = false, mergeLink, nested = false, slot }: { task: GoalTask; selected?: boolean; mergeLink?: string | undefined; nested?: boolean; slot?: string }) {
  const href = useTaskHref()
  const scope = useContext(GoalScopeContext)
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const to = selected && scope ? goalPath(scope.workspaceId, scope.goalId) : href(task)
  const state = selected ? undefined : taskOrigin
  const menu = useRowMenu({ nativeLinkMenu: true })
  const navigate = useNavigate()
  const items = useRailTaskMenuItems(task, to, selected, nested ? undefined : mergeLink, (path) => void navigate(path, path === to ? { state } : undefined))
  return (
    <div
      {...menu.press}
      data-slot={slot ?? (nested ? 'goal-panel-nested-task' : 'goal-panel-task')}
      data-selected={selected || undefined}
      className={cn(
        menu.press.className,
        'group relative flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted',
        nested && 'py-1',
        selected && 'bg-muted shadow-[inset_2px_0_0_var(--color-foreground)]',
      )}
    >
      {/* Above the row's link overlay, so hovering the dot shows its state name. */}
      <span className="relative z-10 mt-0.5 flex"><TaskStateDot state={task.taskState} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Link
          to={to}
          state={state}
          aria-current={selected ? 'page' : undefined}
          className={cn(
            'truncate outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50',
            nested ? 'text-meta text-foreground' : 'text-ui',
            selected && 'font-semibold',
          )}
          title={selected ? `${task.title} · open, click again to go back to the goal chat` : task.title}
        >
          {task.title}
        </Link>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-meta text-muted-foreground">
          {/* Above the row's link overlay, so the chip opens the pull request, not the task. */}
          {/* A PR group's nested rows share its chip; an item's child has its own. */}
          {!nested || task.viaItem ? <span className="relative z-10 empty:hidden"><PrChip task={task} /></span> : null}
          {(!nested || task.viaItem) && task.prBase && !isEndedGoalPr(task.prStatus) ? <PrStackLink base={task.prBase} /> : null}
          {/* The chip stays a plain chip: an open merge is only a question in the chat (F1 #2600). */}
          {!nested && mergeLink ? <Link to={mergeLink} data-slot="goal-panel-merge-link" className="relative z-10 underline underline-offset-2 hover:text-foreground">Merge? In the chat</Link> : null}
          <span className="truncate">{taskStateText(task.taskState, task)} · {shortAge(task.lastActivityAt)}</span>
        </span>
      </span>
      <RowMenu label={`More for “${task.title}”`} title={task.title} items={items} open={menu.open} onOpenChange={menu.setOpen} reveal="group-hover:opacity-100" className="-my-1 size-6 text-soft-foreground" />
    </div>
  )
}

function PrGroupRow({
  group,
  selected,
  expanded,
  onToggleExpand,
  children,
}: {
  group: CodeChangeGroup
  selected?: OpenTaskRef | null
  expanded: boolean
  onToggleExpand: () => void
  /** The group's item-linked children (`ItemGroups`). */
  children?: React.ReactNode
}) {
  const href = useTaskHref()
  const scope = useContext(GoalScopeContext)
  const taskOrigin = useContext(GoalTaskListOriginContext)
  const anySelected = group.tasks.some((t) => isOpen(t, selected))
  const to = anySelected && scope ? goalPath(scope.workspaceId, scope.goalId) : href(group.main)
  const state = anySelected ? undefined : taskOrigin
  const hasMultiple = group.tasks.length > 1
  const menu = useRowMenu({ nativeLinkMenu: true })
  const navigate = useNavigate()
  const items = useRailTaskMenuItems(group.main, to, anySelected, group.mergeLink, (path) => void navigate(path, path === to ? { state } : undefined))

  return (
    <div data-slot={`pr-group-${group.prNumber}`}>
      <div
        {...menu.press}
        data-slot="goal-panel-task"
        data-selected={anySelected || undefined}
        className={cn(menu.press.className, 'group relative flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted', anySelected && 'bg-muted shadow-[inset_2px_0_0_var(--color-foreground)]')}
      >
        <span className="relative z-10 mt-0.5 flex"><TaskStateDot state={group.state} /></span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Link
            to={to}
            state={state}
            aria-current={anySelected ? 'page' : undefined}
            className={cn('truncate text-ui outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50', anySelected && 'font-semibold')}
            title={anySelected ? `${group.title} · open, click again to go back to the goal chat` : group.title}
          >
            {group.title}
          </Link>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-meta text-muted-foreground">
            <span className="relative z-10 empty:hidden"><PrChip task={group.main} /></span>
            {group.prBase ? <PrStackLink base={group.prBase} /> : null}
            {group.mergeLink ? <Link to={group.mergeLink} data-slot="goal-panel-merge-link" className="relative z-10 underline underline-offset-2 hover:text-foreground">Merge? In the chat</Link> : null}
            <span className={cn('truncate', group.state === 'waiting_on_you' && 'font-medium text-foreground')}>
              {taskStateText(group.state, group.main)} · {shortAge(group.lastActivityAt)}
            </span>
            {hasMultiple ? (
              <button
                type="button"
                aria-expanded={expanded}
                data-slot={`pr-fold-${group.prNumber}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleExpand()
                }}
                className="relative z-10 rounded px-1 text-meta text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground"
              >
                {group.tasks.length} tasks
              </button>
            ) : null}
          </span>
        </span>
        <RowMenu label={`More for “${group.title}”`} title={group.title} items={items} open={menu.open} onOpenChange={menu.setOpen} reveal="group-hover:opacity-100" className="-my-1 size-6 text-soft-foreground" />
      </div>
      {hasMultiple && expanded ? (
        <div data-slot={`pr-nested-${group.prNumber}`} className="mt-0.5 mb-1 ml-4 flex flex-col gap-0.5 border-l border-border pl-2">
          {group.tasks.map((task) => (
            <TaskRow key={`${task.projectId}/${task.runId}`} task={task} selected={isOpen(task, selected)} nested />
          ))}
        </div>
      ) : null}
      {children}
    </div>
  )
}

function Section({ title, count, children, pinned = false, slot }: { title: string; count: number; children: React.ReactNode; pinned?: boolean; slot?: string }) {
  return (
    <section data-slot={slot ?? (pinned ? 'goal-panel-code' : 'goal-panel-other')} className={cn('flex flex-col gap-0.5', pinned && 'rounded-xl bg-muted/50 p-1')}>
      <h3 className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-meta font-semibold text-muted-foreground">
        {title} <span className="font-normal tabular-nums">{count}</span>
      </h3>
      {children}
    </section>
  )
}

const CODE_PANEL_LIMIT = 5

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

/** The item groups nested under any of `rows`. */
const nestedUnder = (nested: ReadonlyMap<string, RailItemGroup[]>, rows: readonly GoalTask[]) => rows.flatMap((task) => nested.get(taskKey(task)) ?? [])

/** Item-linked children under their item's title: indented under a lead, flush when they stand alone. */
function ItemGroups({ groups, selected, indented }: { groups: readonly RailItemGroup[]; selected?: OpenTaskRef | null; indented: boolean }) {
  if (!groups.length) return null
  return (
    <div data-slot={indented ? 'goal-panel-item-children' : 'goal-panel-item-loose'} className={cn('flex flex-col gap-0.5', indented && 'mt-0.5 mb-1 ml-4 border-l border-border pl-2')}>
      {groups.map((group) => (
        <div key={group.key} data-slot="goal-panel-item-group" className="flex flex-col">
          <p data-slot="goal-panel-item-label" className="truncate px-2 pt-1 text-meta text-soft-foreground" title={group.label}>{group.label}</p>
          {group.tasks.map((task) => <TaskRow key={taskKey(task)} task={task} selected={isOpen(task, selected)} nested={indented} slot="goal-panel-item-task" />)}
        </div>
      ))}
    </div>
  )
}

/**
 * The goal's task panel (prototype `rail()`): code changes still in play grouped by pull request (top 5,
 * needing-you first, with expandable "N tasks" fold and "Show all N"), then other live tasks, then Done
 * (merged or closed pull requests and finished tasks); "See all tasks" toggles the full list.
 */
export function GoalPanel({ tasks: allTasks, allOpen, onToggleAll, onShowAllCode, onHide, className, routines, selected, mergeLinks, checklist, isItemLinked, inert }: {
  tasks: readonly GoalTask[]
  /** The goal's checklist (`GoalChecklistSection`), first in the panel. */
  checklist?: React.ReactNode
  /** A task a checklist item shows: left out of the list below it. */
  isItemLinked?: (task: GoalTask) => boolean
  /** The task open in the main column, marked in the list. */
  selected?: OpenTaskRef | null
  /** `project#pr` → where that pull request's open merge question sits in the chat. */
  mergeLinks?: ReadonlyMap<string, string>
  /** The Routines section (`GoalRoutines`), under the tasks. */
  routines?: React.ReactNode
  allOpen: boolean
  onToggleAll: () => void
  onShowAllCode?: () => void
  onHide?: (() => void) | undefined
  className?: string
  inert?: boolean
}) {
  // Under a checklist the list holds only what no item covers: "Other tasks".
  const tasks = useMemo(() => (isItemLinked ? allTasks.filter((task) => !isItemLinked(task)) : allTasks), [allTasks, isItemLinked])
  const [query, setQuery] = useState('')
  const [expandedPrs, setExpandedPrs] = useState<ReadonlySet<string>>(() => new Set())
  const q = query.trim().toLowerCase()
  const match = (task: GoalTask) => !q || hay(task).includes(q)
  const all = useMemo(() => goalRailSections(tasks, mergeLinks), [tasks, mergeLinks])
  const shown = useMemo(() => (q ? goalRailSections(tasks.filter(match), mergeLinks) : all), [q, tasks, mergeLinks, all])
  const allCodeGroups = all.code
  const filteredCodeGroups = shown.code
  const shownCodeGroups = q ? filteredCodeGroups : filteredCodeGroups.slice(0, CODE_PANEL_LIMIT)
  const otherShown = shown.other
  // Hundreds of tasks: the panel keeps the live ones and the last three finished; See all tasks has the rest.
  const many = all.other.length + all.done.length + railItemTaskCount(all.looseLive) + railItemTaskCount(all.looseDone) > 8 && !q
  const doneShown = many ? shown.done.slice(0, 3) : shown.done
  // A section counts its rows and the item children nested under them; Code changes counts pull requests.
  const kidCount = (sections: GoalRailSections, rows: readonly GoalTask[]) => railItemTaskCount(nestedUnder(sections.nested, rows))
  const otherCount = (sections: GoalRailSections) => sections.other.length + kidCount(sections, sections.other) + railItemTaskCount(sections.looseLive)
  const doneCount = (sections: GoalRailSections) =>
    sections.done.length + kidCount(sections, sections.done.flatMap((item) => (item.kind === 'group' ? item.group.tasks : [item.task]))) + railItemTaskCount(sections.looseDone)
  const kidsOf = (rows: readonly GoalTask[]) => <ItemGroups groups={nestedUnder(shown.nested, rows)} selected={selected} indented />

  const togglePr = (key: string) => {
    setExpandedPrs((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <aside id="goal-panel" inert={inert} aria-label={checklist ? 'Checklist and tasks of this goal' : 'Tasks of this goal'} data-slot="goal-panel" className={cn('flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3', className)}>
      {checklist ? (
        <div className="relative">
          {checklist}
          {onHide ? (
            <Button variant="ghost" size="icon-sm" aria-label="Hide the goal panel" title="Hide" onClick={onHide} className="absolute top-0 right-0">
              <XIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ) : null}
      <div data-slot="goal-panel-tasks-head" className={cn('flex items-center gap-1 px-1', checklist && 'border-t border-border pt-3')}>
        <b className={cn(checklist ? 'text-meta font-semibold text-muted-foreground' : 'text-ui font-semibold')}>{checklist ? 'Other tasks' : 'Tasks'}</b>
        <span className="text-meta text-muted-foreground tabular-nums">{tasks.length}</span>
        <TaskStateLegendButton />
        <span className="flex-1" />
        {!checklist && onHide ? (
          <Button variant="ghost" size="icon-sm" aria-label="Hide the task panel" title="Hide tasks" onClick={onHide}>
            <XIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>
      {tasks.length > 3 ? (
        <label className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-meta focus-within:ring-[3px] focus-within:ring-ring/50">
          <SearchIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a task or pull request" aria-label="Find a task or pull request" className="min-w-0 flex-1 bg-transparent outline-none" />
        </label>
      ) : null}
      {allTasks.length === 0 ? <p className="px-2 text-meta text-muted-foreground">No tasks yet. When this goal starts work, its tasks show here.</p> : null}
      {allTasks.length > 0 && tasks.length === 0 ? <p data-slot="goal-panel-all-linked" className="px-2 text-meta text-muted-foreground">Every task works on a checklist item.</p> : null}
      {shownCodeGroups.length ? (
        <Section title="Code changes" count={q ? filteredCodeGroups.length : allCodeGroups.length} pinned>
          {shownCodeGroups.map((group) => (
            <PrGroupRow
              key={group.key}
              group={group}
              selected={selected}
              expanded={expandedPrs.has(group.key)}
              onToggleExpand={() => togglePr(group.key)}
            >
              {kidsOf(group.tasks)}
            </PrGroupRow>
          ))}
          {!q && allCodeGroups.length > CODE_PANEL_LIMIT ? (
            <button
              type="button"
              data-slot="goal-panel-code-all"
              onClick={onShowAllCode ?? onToggleAll}
              className="mt-0.5 self-start rounded-md px-2 py-1 text-meta font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Show all {allCodeGroups.length}
            </button>
          ) : null}
        </Section>
      ) : null}
      {otherShown.length || shown.looseLive.length ? (
        <Section title={allCodeGroups.length > 0 && !checklist ? 'Other tasks' : 'Tasks'} count={otherCount(q ? shown : all)}>
          {otherShown.map((task) => (
            <div key={`${task.projectId}/${task.runId}`}>
              <TaskRow task={task} selected={isOpen(task, selected)} />
              {kidsOf([task])}
            </div>
          ))}
          <ItemGroups groups={shown.looseLive} selected={selected} indented={false} />
        </Section>
      ) : null}
      {doneShown.length || shown.looseDone.length ? (
        <Section title="Done" count={doneCount(q ? shown : all)} slot="goal-panel-done">
          {doneShown.map((item) => item.kind === 'group' ? (
            <PrGroupRow
              key={item.group.key}
              group={item.group}
              selected={selected}
              expanded={expandedPrs.has(item.group.key)}
              onToggleExpand={() => togglePr(item.group.key)}
            >
              {kidsOf(item.group.tasks)}
            </PrGroupRow>
          ) : (
            <div key={`${item.task.projectId}/${item.task.runId}`}>
              <TaskRow task={item.task} selected={isOpen(item.task, selected)} />
              {kidsOf([item.task])}
            </div>
          ))}
          <ItemGroups groups={many ? shown.looseDone.slice(0, 3) : shown.looseDone} selected={selected} indented={false} />
        </Section>
      ) : null}
      {q && !shownCodeGroups.length && !otherShown.length && !doneShown.length && !shown.looseLive.length && !shown.looseDone.length ? <p className="px-2 text-meta text-muted-foreground">No task matches.</p> : null}
      {allTasks.length ? (
        <button
          type="button"
          data-slot="goal-panel-all"
          aria-pressed={allOpen}
          title={allOpen ? 'Back to the chat' : 'Open the full list'}
          onClick={onToggleAll}
          className={cn('flex items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted', allOpen && 'bg-muted font-semibold')}
        >
          See all tasks
          <span className="flex-1" />
          {allOpen ? <XIcon aria-hidden="true" className="size-3.5" /> : <ChevronRightIcon aria-hidden="true" className="size-3.5" />}
        </button>
      ) : null}
      {routines}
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

  return (
    <div data-slot={row.slot} className={row.className}>
      <div data-slot="goal-list-row" className={cn(
        'relative flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted',
        wrapMetadata && 'max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)_auto] max-sm:gap-y-1',
      )}>
        <span className="relative z-10 flex"><TaskStateDot state={row.state} {...(row.statusLabel ? { label: row.statusLabel } : {})} /></span>
        {to ? (
          <Link to={to} state={row.task ? taskOrigin : undefined} title={row.title} data-slot="goal-list-row-title" className={cn(rowLinkClass, 'text-ui')}>
            {row.title}
          </Link>
        ) : (
          <span title={row.title} data-slot="goal-list-row-title" className="min-w-0 flex-1 truncate text-ui">{row.title}</span>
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
              <Link to={href(task)} state={taskOrigin} className={cn(rowLinkClass, 'text-meta text-foreground')}>{task.title}</Link>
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
}: {
  tasks: readonly GoalTask[]
  onClose: () => void
  initialFilter?: AllTasksFilter
  mergeLinks?: ReadonlyMap<string, string>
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
