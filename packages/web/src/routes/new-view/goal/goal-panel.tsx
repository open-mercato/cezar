import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon, XIcon } from 'lucide-react'
import { createContext, useContext, useMemo, useState } from 'react'
import { Link } from 'react-router'

import { ReferenceChip } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { shortAge } from '@/lib/format'
import { cn } from '@/lib/utils'
import { TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'

import { goalTaskPath } from '../paths'
import { TASK_STATE_META, type GoalTask } from './goal-data'

const LIVE = new Set(['queued', 'in_progress', 'waiting_on_you'])
const isLive = (task: GoalTask) => LIVE.has(task.taskState)
const isCode = (task: GoalTask) => task.prNumber !== undefined
const newest = (a: GoalTask, b: GoalTask) => (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0)
const hay = (task: GoalTask) => `${task.title} ${task.prNumber ? `#${task.prNumber}` : ''} ${task.branch ?? ''}`.toLowerCase()

/** Where a task opens: inside its goal's page when the goal is known, else Classic's task page; its changes when it has a pull request. */
export function taskHref(task: GoalTask, scope?: GoalScope | null): string {
  if (scope) return goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId, isCode(task) ? 'changes' : undefined)
  return `/p/${encodeURIComponent(task.projectId)}/tasks/${encodeURIComponent(task.runId)}${isCode(task) ? '/changes' : ''}`
}

/** The goal a panel belongs to: its tasks open inside that goal's page (prototype `taskView`). */
export interface GoalScope { workspaceId: string; goalId: string }
export const GoalScopeContext = createContext<GoalScope | null>(null)
const useTaskHref = () => {
  const scope = useContext(GoalScopeContext)
  return (task: GoalTask) => taskHref(task, scope)
}

function PrChip({ task }: { task: GoalTask }) {
  if (task.prNumber === undefined) return null
  return <ReferenceChip reference={{ kind: 'PR', number: task.prNumber, ...(task.prUrl ? { url: task.prUrl } : {}) }} taskTitle={task.title} projectId={task.projectId} />
}

function TaskRow({ task }: { task: GoalTask }) {
  const href = useTaskHref()
  return (
    <div data-slot="goal-panel-task" className="group relative flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-muted">
      {/* Above the row's link overlay, so hovering the dot shows its state name. */}
      <span className="relative z-10 mt-0.5 flex"><TaskStateDot state={task.taskState} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Link to={href(task)} className="truncate text-ui outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50" title={task.title}>
          {task.title}
        </Link>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-meta text-muted-foreground">
          {/* Above the row's link overlay, so the chip opens the pull request, not the task. */}
          <span className="relative z-10 empty:hidden"><PrChip task={task} /></span>
          <span className="truncate">{TASK_STATE_META[task.taskState].label} · {shortAge(task.lastActivityAt)}</span>
        </span>
      </span>
    </div>
  )
}

function Section({ title, count, children, pinned = false }: { title: string; count: number; children: React.ReactNode; pinned?: boolean }) {
  return (
    <section data-slot={pinned ? 'goal-panel-code' : 'goal-panel-other'} className={cn('flex flex-col gap-0.5', pinned && 'rounded-xl bg-muted/50 p-1')}>
      <h3 className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-meta font-semibold text-muted-foreground">
        {title} <span className="font-normal tabular-nums">{count}</span>
      </h3>
      {children}
    </section>
  )
}

/**
 * The goal's task panel (prototype `rail()`): code changes pinned first, then the other tasks, live
 * ones before finished ones; "See all tasks" toggles the full list in the main column.
 */
export function GoalPanel({ tasks, allOpen, onToggleAll, onHide, className, routines }: {
  tasks: readonly GoalTask[]
  /** The Routines section (`GoalRoutines`), under the tasks. */
  routines?: React.ReactNode
  allOpen: boolean
  onToggleAll: () => void
  onHide: () => void
  className?: string
}) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const match = (task: GoalTask) => !q || hay(task).includes(q)
  const code = tasks.filter(isCode).filter(match).sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || newest(a, b))
  const other = tasks.filter((task) => !isCode(task))
  const live = other.filter(isLive).sort(newest)
  const finished = other.filter((task) => !isLive(task)).sort(newest)
  // Hundreds of tasks: the panel keeps the live ones and the last three; See all tasks has the rest.
  const many = other.length > 8 && !q
  const otherShown = q ? other.filter(match).sort(newest) : [...live, ...(many ? finished.slice(0, 3) : finished)]
  return (
    <aside id="goal-panel" aria-label="Tasks of this goal" data-slot="goal-panel" className={cn('flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3', className)}>
      <div className="flex items-center gap-1 px-1">
        <b className="text-ui font-semibold">Tasks</b>
        <span className="text-meta text-muted-foreground tabular-nums">{tasks.length}</span>
        <TaskStateLegendButton />
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" aria-label="Hide the task panel" title="Hide tasks" onClick={onHide}>
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      {tasks.length > 3 ? (
        <label className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-meta focus-within:ring-[3px] focus-within:ring-ring/50">
          <SearchIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a task or pull request" aria-label="Find a task or pull request" className="min-w-0 flex-1 bg-transparent outline-none" />
        </label>
      ) : null}
      {tasks.length === 0 ? <p className="px-2 text-meta text-muted-foreground">No tasks yet. When this goal starts work, its tasks show here.</p> : null}
      {code.length ? (
        <Section title="Code changes" count={code.length} pinned>
          {code.map((task) => <TaskRow key={`${task.projectId}/${task.runId}`} task={task} />)}
        </Section>
      ) : null}
      {otherShown.length ? (
        <Section title={tasks.some(isCode) ? 'Other tasks' : 'Tasks'} count={other.length}>
          {otherShown.map((task) => <TaskRow key={`${task.projectId}/${task.runId}`} task={task} />)}
        </Section>
      ) : q && !code.length ? <p className="px-2 text-meta text-muted-foreground">No task matches.</p> : null}
      {tasks.length ? (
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

type Filter = 'all' | 'live' | 'failed'
const PAGE = 40

function dayOf(iso: string, now = new Date()): string {
  const date = new Date(iso)
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((start(now) - start(date)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

/** Every task the goal ran, for the record (prototype `allTasksView()`): filters, search, by day. */
export function AllTasksView({ tasks, onClose }: { tasks: readonly GoalTask[]; onClose: () => void }) {
  const href = useTaskHref()
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const all = useMemo(() => [...tasks].sort(newest), [tasks])
  const counts: Record<Filter, number> = {
    all: all.length,
    live: all.filter(isLive).length,
    failed: all.filter((task) => task.taskState === 'failed').length,
  }
  const q = query.trim().toLowerCase()
  const list = all
    .filter((task) => filter === 'all' || (filter === 'live' ? isLive(task) : task.taskState === 'failed'))
    .filter((task) => !q || hay(task).includes(q))
  const since = all.reduce<string | undefined>((min, task) => (min === undefined || task.createdAt < min ? task.createdAt : min), undefined)
  let lastDay = ''
  return (
    <div data-slot="goal-all-tasks" className="mx-auto flex w-full max-w-[860px] flex-col gap-3 px-4 py-4 md:px-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="icon-sm" aria-label="Back to the chat" title="Back to the chat" onClick={onClose}>
          <ArrowLeftIcon aria-hidden="true" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1 text-ui">
            <b className="font-semibold">{all.length} tasks</b>
            <TaskStateLegendButton />
            <span className="text-muted-foreground">· everything this goal ran, for the record</span>
          </p>
          {since ? <p className="text-meta text-muted-foreground">Since {dayOf(since)}</p> : null}
        </div>
        <label className="flex w-64 items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-meta focus-within:ring-[3px] focus-within:ring-ring/50 max-md:w-full">
          <SearchIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a task or pull request" aria-label="Find a task or pull request" className="min-w-0 flex-1 bg-transparent outline-none" />
        </label>
      </div>
      <div role="group" aria-label="Filter tasks" className="flex gap-1 border-b border-border">
        {([['all', 'All'], ['live', 'Running'], ['failed', 'Failed']] as const)
          .filter(([key]) => key === 'all' || key === filter || counts[key] > 0)
          .map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => { setFilter(key); setLimit(PAGE) }}
              className={cn('-mb-px border-b-2 px-2.5 py-1.5 text-ui', filter === key ? 'border-foreground font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground')}
            >
              {label} <span className="text-meta tabular-nums text-muted-foreground">{counts[key]}</span>
            </button>
          ))}
      </div>
      <div className="flex flex-col">
        {list.slice(0, limit).map((task) => {
          const day = dayOf(task.lastActivityAt)
          const head = day !== lastDay ? <p className="pt-3 pb-1 text-meta font-semibold text-muted-foreground">{day}</p> : null
          lastDay = day
          return (
            <div key={`${task.projectId}/${task.runId}`}>
              {head}
              <div className="relative flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted">
                <span className="relative z-10 flex"><TaskStateDot state={task.taskState} /></span>
                <Link to={href(task)} className="min-w-0 flex-1 truncate text-ui outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">{task.title}</Link>
                <span className="relative z-10 empty:hidden"><PrChip task={task} /></span>
                <span className="shrink-0 text-meta text-muted-foreground">{shortAge(task.lastActivityAt)}</span>
              </div>
            </div>
          )
        })}
        {list.length === 0 ? <p className="py-6 text-center text-meta text-muted-foreground">No task matches.</p> : null}
        {list.length > limit ? (
          <Button variant="ghost" size="sm" className="mt-2 self-center" onClick={() => setLimit(limit + PAGE)}>
            <ChevronDownIcon aria-hidden="true" />
            Show {Math.min(PAGE, list.length - limit)} more of {list.length - limit}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
