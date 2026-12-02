import { TASK_STATES, taskStateText, type GoalSummary, type ManagerSummary, type RunIndexEntry } from '@open-mercato/cezar-api-client'
import { ArrowRightLeftIcon, EllipsisIcon, ListChecksIcon, RepeatIcon, SearchIcon, TargetIcon, XIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useSearchParams } from 'react-router'

import { useProjects, useRunsIndex } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { ScreenLoading } from '@/components/loading-state'
import { TaskStateDescription, TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { taskReference, taskReferences } from '@/lib/tasks-table'
import { lastActivityAt, runTitle } from '@/lib/task-groups'
import { taskState, type TaskState } from '@/lib/task-state'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { TasksBulkActions } from '@/routes/tasks-bulk-actions'

import { HandOffDialog, type HandOffTask } from './hand-off-dialog'
import { NewViewPage } from './new-view-shell'
import { goalPath, newViewTaskPath, workspacePath } from './paths'
import { placeOf, placeTasks, useWorkspaceIndex, type TaskPlace } from './workspace-index'

/** The filter chips (prototype phone Tasks' hold menu and All tasks' subtabs), one step away. */
const FILTERS = [
  { id: 'all', label: 'All', states: TASK_STATES },
  { id: 'running', label: 'In progress', states: ['queued', 'in_progress'] },
  { id: 'waiting', label: 'Waiting on you', states: ['waiting_on_you'] },
  { id: 'failed', label: 'Failed', states: ['failed'] },
  { id: 'finished', label: 'Finished', states: ['done', 'cancelled', 'closed_after_inactivity'] },
] as const satisfies readonly { id: string; label: string; states: readonly TaskState[] }[]
type FilterId = (typeof FILTERS)[number]['id']

const FILTER_PARAM = 'state'
const WORKSPACE_PARAM = 'ws'
const QUERY_PARAM = 'q'
/** Radix Select forbids an empty item value: the unscoped choice gets a sentinel. */
const EVERY_WORKSPACE = '__every__'
/** Per goal: the rest folds behind "Show N more" (prototype `atLimit`). */
const GROUP_LIMIT = 8

interface Row {
  run: RunIndexEntry
  state: TaskState
  place: TaskPlace
  projectName: string
}

interface GoalGroup {
  key: string
  goal: GoalSummary | undefined
  rows: Row[]
}

interface WorkspaceGroup {
  key: string
  workspace: ManagerSummary | undefined
  goals: GoalGroup[]
  count: number
}

const rowKey = (run: Pick<RunIndexEntry, 'projectId' | 'id'>) => `${run.projectId}/${run.id}`

/** Waiting on you first, then failed, then live, then the rest; newest first inside each (prototype phone Tasks' sections). */
const STATE_ORDER: Record<TaskState, number> = { waiting_on_you: 0, failed: 1, in_progress: 2, queued: 3, done: 4, closed_after_inactivity: 5, cancelled: 6 }

export function groupRows(rows: readonly Row[], workspaces: readonly ManagerSummary[], goals: ReadonlyMap<string, readonly GoalSummary[]>): WorkspaceGroup[] {
  const sorted = [...rows].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || lastActivityAt(b.run).localeCompare(lastActivityAt(a.run)))
  const order = [...workspaces.map((workspace) => workspace.id), '']
  const byWorkspace = new Map<string, WorkspaceGroup>()
  for (const row of sorted) {
    const id = row.place.workspace?.id ?? ''
    const group = byWorkspace.get(id) ?? { key: id || 'none', workspace: row.place.workspace, goals: [], count: 0 }
    const goalKey = row.place.goal?.id ?? ''
    let goalGroup = group.goals.find((candidate) => candidate.key === goalKey)
    if (!goalGroup) {
      goalGroup = { key: goalKey, goal: row.place.goal, rows: [] }
      group.goals.push(goalGroup)
    }
    goalGroup.rows.push(row)
    group.count += 1
    byWorkspace.set(id, group)
  }
  for (const group of byWorkspace.values()) {
    const goalOrder = (goals.get(group.workspace?.id ?? '') ?? []).map((goal) => goal.id)
    group.goals.sort((a, b) => rank(goalOrder, a.key) - rank(goalOrder, b.key))
  }
  return [...byWorkspace.entries()].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b)).map(([, group]) => group)
}

/** A goal group shows every row when expanded, searched, or holding a selected row — bulk actions never reach a folded row. */
export function isGroupOpen({ expanded, searching, rows, selected }: {
  expanded: boolean
  searching: boolean
  rows: readonly Pick<Row, 'run'>[]
  selected: ReadonlySet<string>
}): boolean {
  return expanded || searching || rows.some((row) => selected.has(rowKey(row.run)))
}

const rank = (order: readonly string[], key: string) => (key === '' ? Number.MAX_SAFE_INTEGER : order.indexOf(key) === -1 ? order.length : order.indexOf(key))

/**
 * The new view's cross-workspace Tasks tab (`/w/tasks`, prototype `phoneTasks()`, All tasks and
 * `#uc=task-states`), on F2's one `taskState()` rule, dot and legend: every task across the workspaces with the shared
 * status dot, grouped by workspace and goal. Filters sit above the list; select rows for Classic's
 * bulk Stop, Archive and Delete; ⋯ hands a task to another workspace.
 */
export function NewViewTasksTab() {
  const [search, setSearch] = useSearchParams()
  const index = useWorkspaceIndex()
  // No interval: the run stream already invalidates this index (`useRunsIndex`, F2).
  const runsIndex = useRunsIndex()
  const projects = useProjects()
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set())
  const [handOff, setHandOff] = React.useState<HandOffTask>()
  const [expanded, setExpanded] = React.useState<ReadonlySet<string>>(new Set())

  const filter: FilterId = FILTERS.find((candidate) => candidate.id === search.get(FILTER_PARAM))?.id ?? 'all'
  const scopeId = search.get(WORKSPACE_PARAM) ?? undefined
  const scope = index.workspaces.find((workspace) => workspace.id === scopeId)
  const query = search.get(QUERY_PARAM) ?? ''
  const setParam = (key: string, value: string | undefined) => {
    const next = new URLSearchParams(search)
    if (value) next.set(key, value)
    else next.delete(key)
    setSearch(next, { replace: true })
  }

  const runs = runsIndex.data?.runs
  const places = React.useMemo(() => placeTasks(runs ?? [], index), [runs, index])
  const projectNames = React.useMemo(() => new Map((projects.data?.projects ?? []).map((project) => [project.id, project.name])), [projects.data])
  const all = React.useMemo<Row[]>(
    () => (runs ?? []).filter((run) => !run.archived).map((run) => ({
      run,
      state: taskState(run),
      place: placeOf(places, run.projectId, run.id),
      projectName: projectNames.get(run.projectId) ?? run.projectId,
    })),
    [runs, places, projectNames],
  )
  const scoped = scope ? all.filter((row) => row.place.workspace?.id === scope.id) : all
  const needle = query.trim().toLowerCase()
  const matched = needle
    ? scoped.filter((row) => [runTitle(row.run), row.projectName, row.run.branch, row.place.goal?.title, row.run.prNumber ? `#${row.run.prNumber}` : undefined].some((text) => text?.toLowerCase().includes(needle)))
    : scoped
  const countOf = (id: FilterId) => matched.filter((row) => (FILTERS.find((candidate) => candidate.id === id)!.states as readonly TaskState[]).includes(row.state)).length
  const states = FILTERS.find((candidate) => candidate.id === filter)!.states as readonly TaskState[]
  const shown = matched.filter((row) => states.includes(row.state))
  const groups = groupRows(shown, index.workspaces, index.goals)
  // Every row's PR or issue is cezar's chip; only the rows on screen ask for its status.
  const referenceRequests = shown.flatMap((row) => taskReferences(row.run).map((reference) => ({ projectId: row.run.projectId, kind: reference.kind, number: reference.number })))

  // Bulk actions reach only what is on screen, like Classic's `useTasksOverviewSelection`.
  const selectedRuns = shown.filter((row) => selected.has(rowKey(row.run))).map((row) => row.run)
  const shownKeys = shown.map((row) => rowKey(row.run)).join('\n')
  React.useEffect(() => {
    const visible = new Set(shownKeys.split('\n'))
    setSelected((current) => {
      const next = new Set([...current].filter((key) => visible.has(key)))
      return next.size === current.size ? current : next
    })
  }, [shownKeys])
  const toggle = (key: string) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  if (runsIndex.isPending || index.loading) return <ScreenLoading label="Loading tasks…" />
  // F2's review: a failed load says so and can retry, instead of an empty list. A failed
  // background refetch keeps the list it already has.
  if (runsIndex.isError && !runsIndex.data) {
    return (
      <NewViewPage title="Tasks" slot="new-view-tasks-tab">
        <CenteredState
          icon={<ListChecksIcon />}
          tone="danger"
          heading="h2"
          title="Tasks did not load"
          subtitle={runsIndex.error.message}
          action={
            <Button type="button" variant="outline" data-action="retry-new-view-tasks" onClick={() => void runsIndex.refetch()}>
              Try again
            </Button>
          }
        />
      </NewViewPage>
    )
  }

  const subtitle = scope ? (
    <>
      Only {scope.name} ·{' '}
      <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setParam(WORKSPACE_PARAM, undefined)}>all</button>
    </>
  ) : 'Across your workspaces'

  return (
    <NewViewPage title="Tasks" subtitle={subtitle} slot="new-view-tasks-tab" actions={<TaskStateLegendButton align="end" />}>
      <div className="flex flex-col gap-3" data-slot="new-view-tasks-filters">
        <div className="flex items-center gap-2">
          <label className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md bg-muted px-2.5 text-muted-foreground">
            <SearchIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <input
              value={query}
              onChange={(event) => setParam(QUERY_PARAM, event.target.value || undefined)}
              placeholder="Find a task, goal, branch or pull request"
              aria-label="Find a task"
              className="min-w-0 flex-1 bg-transparent text-ui text-foreground outline-none placeholder:text-muted-foreground"
              data-slot="new-view-tasks-search"
            />
          </label>
          {index.workspaces.length > 1 ? (
            <Select value={scope?.id ?? EVERY_WORKSPACE} onValueChange={(value) => setParam(WORKSPACE_PARAM, value === EVERY_WORKSPACE ? undefined : value)}>
              <SelectTrigger aria-label="Workspace" data-slot="new-view-tasks-workspace" className="max-w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERY_WORKSPACE}>Every workspace</SelectItem>
                {index.workspaces.map((workspace) => <SelectItem key={workspace.id} value={workspace.id}>{workspace.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : null}
        </div>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1" data-slot="new-view-tasks-chips">
          {FILTERS.map((candidate) => {
            const count = countOf(candidate.id)
            if (count === 0 && candidate.id !== 'all' && candidate.id !== filter) return null
            return (
              <button
                key={candidate.id}
                type="button"
                aria-pressed={filter === candidate.id}
                onClick={() => setParam(FILTER_PARAM, candidate.id === 'all' ? undefined : candidate.id)}
                className={cn('flex h-8 items-center gap-1.5 rounded-full px-3 text-ui outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', filter === candidate.id ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground')}
              >
                {candidate.label}
                <span className="font-mono text-meta tabular-nums opacity-70">{count}</span>
              </button>
            )
          })}
        </div>
        {selectedRuns.length > 0 ? (
          <div data-slot="new-view-tasks-selection" className="sticky top-16 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2">
            <span className="text-ui font-medium">{selectedRuns.length} selected</span>
            <span className="flex-1" />
            <TasksBulkActions selected={selectedRuns} archived={false} disabled={false} onDone={() => setSelected(new Set())} />
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Clear the selection" onClick={() => setSelected(new Set())}>
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </div>
      <ReferenceStatusProvider requests={referenceRequests}>
      <LiveNowProvider intervalMs={30_000}>
        <div className="mt-4 flex flex-col gap-6" data-slot="new-view-tasks-list">
          {groups.length === 0 ? (
            <p className="px-1 py-6 text-center text-ui text-muted-foreground">
              {all.length === 0 ? 'No tasks yet. Your workspaces start them as they work on your goals.' : 'No task matches.'}
            </p>
          ) : groups.map((group) => (
            <section key={group.key} data-slot="new-view-tasks-workspace-group" className="flex flex-col gap-2">
              <h2 className="flex items-center gap-2 px-1">
                {group.workspace ? (
                  <>
                    <ManagerAvatar avatar={group.workspace.avatar} mascot={group.workspace.mascot} className="size-5" sizes="20px" />
                    <Link to={workspacePath(group.workspace.id)} className="text-ui font-semibold hover:underline">{group.workspace.name}</Link>
                  </>
                ) : <span className="text-ui font-semibold">Not in a workspace</span>}
                <span className="font-mono text-meta text-muted-foreground tabular-nums">{group.count}</span>
              </h2>
              {group.goals.map((goalGroup) => {
                const key = `${group.key}:${goalGroup.key}`
                const open = isGroupOpen({ expanded: expanded.has(key), searching: needle !== '', rows: goalGroup.rows, selected })
                const rows = open ? goalGroup.rows : goalGroup.rows.slice(0, GROUP_LIMIT)
                const hidden = goalGroup.rows.length - rows.length
                return (
                  <div key={key} className="flex flex-col" data-slot="new-view-tasks-goal-group">
                    <GoalHeading workspace={group.workspace} goal={goalGroup.goal} count={goalGroup.rows.length} />
                    <ul className="flex flex-col">
                      {rows.map((row) => (
                        <TaskRow
                          key={rowKey(row.run)}
                          row={row}
                          checked={selected.has(rowKey(row.run))}
                          onToggle={() => toggle(rowKey(row.run))}
                          onHandOff={index.workspaces.length > 1 ? () => setHandOff({
                            projectId: row.run.projectId,
                            projectName: row.projectName,
                            runId: row.run.id,
                            title: runTitle(row.run),
                            from: row.place.workspace,
                            fromGoal: row.place.goal,
                          }) : undefined}
                        />
                      ))}
                    </ul>
                    {hidden > 0 ? (
                      <button type="button" className="self-start px-2 py-1 text-label text-muted-foreground hover:text-foreground" onClick={() => setExpanded((current) => new Set(current).add(key))}>
                        Show {hidden} more
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </section>
          ))}
        </div>
      </LiveNowProvider>
      </ReferenceStatusProvider>
      <HandOffDialog task={handOff} workspaces={index.workspaces} goals={index.goals} onClose={() => setHandOff(undefined)} />
    </NewViewPage>
  )
}

function GoalHeading({ workspace, goal, count }: { workspace: ManagerSummary | undefined; goal: GoalSummary | undefined; count: number }) {
  const Icon = goal?.kind === 'ongoing' ? RepeatIcon : TargetIcon
  const label = goal ? goal.title : workspace ? 'Started in the classic view' : 'Projects no workspace looks after'
  return (
    <p className="flex items-center gap-1.5 px-1 pb-1 eyebrow text-soft-foreground">
      {goal ? <Icon className="size-3" aria-hidden="true" /> : null}
      {goal && workspace ? <Link to={goalPath(workspace.id, goal.id)} className="truncate hover:text-foreground hover:underline">{label}</Link> : <span className="truncate">{label}</span>}
      <span className="tabular-nums">{count}</span>
    </p>
  )
}

function TaskRow({ row, checked, onToggle, onHandOff }: { row: Row; checked: boolean; onToggle: () => void; onHandOff: (() => void) | undefined }) {
  const { run, state, projectName } = row
  const title = runTitle(run)
  const reference = taskReference(run)
  const statusId = React.useId()
  return (
    <li data-slot="new-view-task-row" data-state={state} className={cn('group/row flex min-h-11 items-center gap-2.5 rounded-md px-2 hover:bg-muted', checked && 'bg-muted')}>
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={`Select “${title}”`}
        className={cn('size-3.5 shrink-0 accent-primary', !checked && 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100')}
      />
      <TaskStateDot state={state} />
      <Link to={newViewTaskPath(run.projectId, run.id)} aria-describedby={statusId} className="min-w-0 flex-1 py-1.5 outline-none focus-visible:underline">
        <span className={cn('block truncate text-ui', state === 'waiting_on_you' || state === 'failed' ? 'font-semibold text-foreground' : 'text-foreground')}>{title}</span>
        <span className="block truncate text-label text-muted-foreground">
          {projectName} · {taskStateText(state, run)} · <RelativeAge at={lastActivityAt(run)} />
        </span>
        <TaskStateDescription id={statusId} state={state} />
      </Link>
      {/* Beside the row's link, not in it (Classic's rows, #788): a PR chip opens the task's changes. */}
      {reference ? <TaskReferenceChip run={run} reference={reference} projectId={run.projectId} compact className="shrink-0" /> : null}
      {onHandOff ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" aria-label={`More for “${title}”`} className="opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100">
              <EllipsisIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onHandOff} data-slot="task-hand-off">
              <ArrowRightLeftIcon aria-hidden="true" />
              Hand to another workspace…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  )
}
