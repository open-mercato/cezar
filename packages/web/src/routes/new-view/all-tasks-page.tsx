import type { GoalSummary, RunIndexEntry, RunsIndexQuery, RunsIndexResponse, RunsIndexTab } from '@open-mercato/cezar-api-client'
import { taskStateText } from '@open-mercato/cezar-api-client'
import { useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon, ListChecksIcon, SearchIcon, XIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { bulkRunAction, continueProjectRun } from '@/api/client'
import { refreshAllTasks, rememberReferenceStatuses, useProjects, useRunsIndexPages } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toaster'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { runTitle } from '@/lib/task-groups'
import { taskState } from '@/lib/task-state'
import { taskReference, taskReferences } from '@/lib/tasks-table'
import { cn } from '@/lib/utils'

import {
  agentLine,
  ALL_TASKS_TABS,
  buildTaskNodes,
  codeChangeOf,
  csv,
  groupByDay,
  isAllTasksTab,
  liveTaskNote,
  mergeStatuses,
  needsYou,
  PR_STATE_TEXT,
  runKey,
  treeNeedsYou,
  type CiState,
  type CodeChange,
  type TaskNode,
} from './all-tasks-model'
import { CANCEL_UNDO_MS, scheduleCancel, undoCancel, useCancelledKeys } from './all-tasks-cancels'
import { GoalIcon } from './goal-icon'
import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { ALL_TASKS_FROM_PARAM, goalPath, newViewTaskPath } from './paths'
import { TaskHandOffButton } from './task-hand-off'
import { useWorkspaceIndex } from './workspace-index'

const ALL_TASKS_PARAMS = { tab: 'tab', q: 'q', workspace: 'ws', goal: 'goal', project: 'project', from: ALL_TASKS_FROM_PARAM } as const
const PAGE_SIZE = '40'
const STRIP_SIZE = '8'

/** Workspace task slots, for a queued row's "Waits for a free slot (4 of 4 busy)". */
const SlotsContext = React.createContext<RunsIndexResponse['slots']>(undefined)

type Row = TaskNode['children'][number] | TaskNode

/**
 * The global All tasks view (design all-tasks-design.html, Variant A "Same list, wider scope"):
 * the goal's day-grouped list, one step out. A Needs you strip above Today, state tabs with
 * server counts, Goal / Project / Workspace behind one Filter button, dispatch trees folded into
 * their parent's "N tasks", hover actions on desktop and a sheet on phone. Pages load as you scroll.
 */
export function AllTasksPage() {
  const [search, setSearch] = useSearchParams()
  const phone = useNewViewPhone()
  const index = useWorkspaceIndex()
  const projects = useProjects()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const rawTab = search.get(ALL_TASKS_PARAMS.tab)
  const tab: RunsIndexTab = isAllTasksTab(rawTab) ? rawTab : 'all'
  const q = search.get(ALL_TASKS_PARAMS.q) ?? ''
  const workspaces = csv(search.get(ALL_TASKS_PARAMS.workspace))
  const goals = csv(search.get(ALL_TASKS_PARAMS.goal))
  const projectIds = csv(search.get(ALL_TASKS_PARAMS.project))
  const from = search.get(ALL_TASKS_PARAMS.from)?.split('~')
  const fromGoal = from && from.length === 2 ? index.goals.get(from[0]!)?.find((goal) => goal.id === from[1]) : undefined

  const update = (patch: Partial<Record<keyof typeof ALL_TASKS_PARAMS, string | undefined>>) => {
    const next = new URLSearchParams(search)
    for (const [key, value] of Object.entries(patch)) {
      const param = ALL_TASKS_PARAMS[key as keyof typeof ALL_TASKS_PARAMS]
      if (value) next.set(param, value)
      else next.delete(param)
    }
    // "All goals" names the goal you came from; once the workspace filter changes it no longer holds.
    if ('workspace' in patch && !('from' in patch)) next.delete(ALL_TASKS_PARAMS.from)
    setSearch(next, { replace: true })
  }

  // The search box answers each keystroke; the server is asked once typing pauses.
  const [draft, setDraft] = React.useState(q)
  React.useEffect(() => setDraft(q), [q])
  React.useEffect(() => {
    if (draft === q) return
    const timer = setTimeout(() => update({ q: draft.trim() ? draft : undefined }), 250)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft])

  const filters: Omit<RunsIndexQuery, 'before' | 'paged' | 'state' | 'limit'> = {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(workspaces.length ? { workspace: workspaces.join(',') } : {}),
    ...(goals.length ? { goal: goals.join(',') } : {}),
    ...(projectIds.length ? { project: projectIds.join(',') } : {}),
  }
  const main = useRunsIndexPages({ ...filters, state: tab, limit: PAGE_SIZE })
  const strip = useRunsIndexPages({ ...filters, state: 'needs', limit: STRIP_SIZE }, tab === 'all')

  const pages = main.data?.pages
  const counts = pages?.[0]?.counts
  const slots = pages?.[0]?.slots
  const statuses = React.useMemo(() => mergeStatuses([...(pages ?? []), ...(strip.data?.pages ?? [])]), [pages, strip.data])
  React.useEffect(() => { rememberReferenceStatuses(statuses) }, [statuses])
  const projectNames = React.useMemo(() => new Map((projects.data?.projects ?? []).map((project) => [project.id, project.name])), [projects.data])
  const repoBases = React.useMemo(() => new Map((projects.data?.projects ?? []).flatMap((project) => (project.repoUrl ? [[project.id, project.repoUrl] as const] : []))), [projects.data])
  const goalById = React.useMemo(() => {
    const map = new Map<string, GoalSummary>()
    for (const list of index.goals.values()) for (const goal of list) map.set(goal.id, goal)
    return map
  }, [index.goals])

  const runs = React.useMemo(() => (pages ?? []).flatMap((page) => page.runs), [pages])
  const nodes = React.useMemo(() => buildTaskNodes(runs, { tab, q, projectNames }), [runs, tab, q, projectNames])
  const stripNodes = React.useMemo(
    () => (tab === 'all' ? buildTaskNodes((strip.data?.pages ?? []).flatMap((page) => page.runs), { tab: 'needs', q, projectNames }).filter(treeNeedsYou) : []),
    [strip.data, tab, q, projectNames],
  )
  const stripKeys = new Set(stripNodes.map((node) => node.key))
  // The strip draws trees and `counts.needs` counts tasks: compare tasks with tasks.
  const stripNeedTasks = stripNodes.reduce((sum, node) => sum + (needsYou(node.state) ? 1 : 0) + node.children.filter((child) => needsYou(child.state)).length, 0)
  const listNodes = tab === 'all' ? nodes.filter((node) => !stripKeys.has(node.key)) : nodes
  // One row per task even while a refresh moves a task across a page boundary.
  const codeRows = React.useMemo(() => {
    if (tab !== 'code') return []
    const seen = new Set<string>()
    return runs.filter((run) => !seen.has(runKey(run)) && Boolean(seen.add(runKey(run)))).map((run) => codeChangeOf(run, statuses, repoBases.get(run.projectId)))
  }, [tab, runs, statuses, repoBases])

  const actions = useRowActions(() => void refreshAllTasks(queryClient))
  // A tree's open state the user chose; otherwise a tree opens when a search or tab matched a child.
  const [overrides, setOverrides] = React.useState<ReadonlyMap<string, boolean>>(new Map())
  const isOpen = (node: TaskNode) => overrides.get(node.key) ?? node.forcedOpen
  const toggle = (node: TaskNode) => setOverrides((current) => new Map(current).set(node.key, !isOpen(node)))
  const [peek, setPeek] = React.useState<RunIndexEntry>()
  const parentTitle = (run: RunIndexEntry) => {
    const parentId = run.dispatch?.parentRunId
    const parent = parentId ? runs.find((candidate) => candidate.projectId === run.projectId && candidate.id === parentId) : undefined
    return parent ? runTitle(parent) : undefined
  }

  // Older days load as the list's end scrolls into view.
  const sentinel = React.useRef<HTMLDivElement>(null)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = main
  React.useEffect(() => {
    const node = sentinel.current
    if (!node || !hasNextPage || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !isFetchingNextPage) void fetchNextPage()
    }, { rootMargin: '240px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  const referenceRequests = runs.flatMap((run) => taskReferences(run).map((reference) => ({ projectId: run.projectId, kind: reference.kind, number: reference.number })))
  const filterCount = goals.length + projectIds.length + workspaces.length
  const workspaceNames = workspaces.map((id) => index.workspaces.find((workspace) => workspace.id === id)?.name ?? id)
  const subtitle = fromGoal
    ? undefined
    : `${counts ? `${counts.all} task${counts.all === 1 ? '' : 's'} across ` : ''}${workspaces.length ? workspaceNames.join(', ') : 'all workspaces'}`

  const scope = fromGoal && from ? (
    <span role="group" aria-label="Scope" data-slot="all-tasks-scope" className="ml-2 inline-flex rounded-full bg-muted p-0.5 align-middle text-label font-normal">
      <button type="button" data-slot="all-tasks-scope-goal" onClick={() => void navigate(goalPath(from[0]!, from[1]!), { state: { phoneGoalList: { kind: 'tasks', filter: 'all' } } })} className="rounded-full px-2.5 py-0.5 text-muted-foreground hover:text-foreground">
        {phone ? 'This goal' : fromGoal.title}
      </button>
      <span aria-current="true" className="rounded-full bg-foreground px-2.5 py-0.5 text-background">All goals</span>
    </span>
  ) : null

  const searchBox = (
    <label className={cn('flex h-8 items-center gap-2 rounded-lg border border-border px-2.5 text-meta focus-within:ring-[3px] focus-within:ring-ring/50', phone ? 'w-full' : 'w-64')}>
      <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="Find a task, goal, branch or #PR"
        aria-label="Find a task"
        data-slot="all-tasks-search"
        className="min-w-0 flex-1 bg-transparent text-ui outline-none placeholder:text-muted-foreground"
      />
      {draft ? <button type="button" aria-label="Clear the search" onClick={() => { setDraft(''); update({ q: undefined }) }}><XIcon className="size-3.5" aria-hidden="true" /></button> : null}
    </label>
  )

  if (main.isError && !main.data) {
    return (
      <NewViewPage title="All tasks" slot="all-tasks">
        <CenteredState
          icon={<ListChecksIcon />}
          tone="danger"
          heading="h2"
          title="Tasks did not load"
          subtitle={main.error.message}
          action={<Button type="button" variant="outline" data-action="retry-all-tasks" onClick={() => void main.refetch()}>Try again</Button>}
        />
      </NewViewPage>
    )
  }

  const loading = main.isPending
  const empty = !loading && (tab === 'code' ? codeRows.length === 0 : listNodes.length === 0 && stripNodes.length === 0)
  // Top-level rows only: a dispatch child rides inside its tree.
  const shownCount = tab === 'code' ? codeRows.length : listNodes.length + stripNodes.length

  return (
    <NewViewPage
      title={<>All tasks{scope}</>}
      subtitle={subtitle}
      slot="all-tasks"
      actions={phone ? <TaskStateLegendButton align="end" /> : <>{searchBox}<TaskStateLegendButton align="end" /></>}
    >
      {phone ? <div className="mb-2">{searchBox}</div> : null}
      <div className="flex items-center gap-1 border-b border-border">
        <div role="group" aria-label="Show" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]" data-slot="all-tasks-tabs">
          {ALL_TASKS_TABS.filter((candidate) => candidate.id === 'all' || candidate.id === 'code' || candidate.id === 'running' || candidate.id === tab || (counts?.[candidate.id] ?? 0) > 0).map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              aria-pressed={tab === candidate.id}
              data-slot={`all-tasks-tab-${candidate.id}`}
              onClick={() => { update({ tab: candidate.id === 'all' ? undefined : candidate.id }); setOverrides(new Map()) }}
              className={cn('-mb-px shrink-0 border-b-2 px-2.5 py-1.5 text-ui whitespace-nowrap', tab === candidate.id ? 'border-foreground font-semibold' : 'border-transparent text-muted-foreground hover:text-foreground')}
            >
              {candidate.label} <span className="text-meta tabular-nums text-muted-foreground">{counts ? counts[candidate.id] : ''}</span>
            </button>
          ))}
        </div>
        <FilterButton
          count={filterCount}
          index={index}
          projects={projects.data?.projects ?? []}
          workspaces={workspaces}
          goals={goals}
          projectIds={projectIds}
          onChange={(patch) => update(patch)}
        />
      </div>
      <FilterChips
        workspaces={workspaces.map((id, position) => ({ id, label: workspaceNames[position]! }))}
        goals={goals.map((id) => ({ id, label: id === 'none' ? 'Not in a goal' : goalById.get(id)?.title ?? id }))}
        projects={projectIds.map((id) => ({ id, label: projectNames.get(id) ?? id }))}
        onRemove={(kind, id) => {
          const list = kind === 'workspace' ? workspaces : kind === 'goal' ? goals : projectIds
          const rest = list.filter((value) => value !== id).join(',')
          update({ [kind === 'workspace' ? 'workspace' : kind === 'goal' ? 'goal' : 'project']: rest || undefined })
        }}
        onClear={() => update({ workspace: undefined, goal: undefined, project: undefined })}
      />
      <ReferenceStatusProvider requests={referenceRequests}>
        <SlotsContext.Provider value={slots}>
        <LiveNowProvider intervalMs={30_000}>
          <div data-slot="all-tasks-list" className="mt-1 flex flex-col">
            {loading ? <SkeletonRows count={8} /> : null}
            {empty ? (
              <p className="py-8 text-center text-ui text-muted-foreground" data-slot="all-tasks-empty">
                {q ? <>Nothing matches “{q}”. </> : 'Nothing here. '}
                {q || filterCount ? (
                  <button type="button" className="text-primary hover:underline" onClick={() => { setDraft(''); update({ q: undefined, workspace: undefined, goal: undefined, project: undefined }) }}>
                    Clear filters
                  </button>
                ) : null}
              </p>
            ) : null}
            {stripNodes.length > 0 ? (
              <section data-slot="all-tasks-needs" aria-label="Needs you">
                <DayHeading label="Needs you" count={counts?.needs ?? stripNodes.length} />
                {stripNodes.map((node) => (
                  <TaskTree key={node.key} node={node} open={isOpen(node)} onToggle={() => toggle(node)} phone={phone} goalById={goalById} projectNames={projectNames} actions={actions} onPeek={setPeek} hideGoal={false} />
                ))}
                {(counts?.needs ?? 0) > stripNeedTasks ? (
                  <button type="button" className="px-2 py-1 text-label text-muted-foreground hover:text-foreground" onClick={() => update({ tab: 'needs' })}>
                    All {counts!.needs} that need you ›
                  </button>
                ) : null}
              </section>
            ) : null}
            {tab === 'code'
              ? groupByDay(codeRows, (row) => row.run.lastActivityAt).map(({ day, items }) => (
                  <section key={day} aria-label={day}>
                    <DayHeading label={day} />
                    {items.map((row) => <CodeChangeRow key={runKey(row.run)} row={row} phone={phone} goalById={goalById} projectNames={projectNames} onPeek={setPeek} />)}
                  </section>
                ))
              : groupByDay(listNodes, (node) => node.lastAt).map(({ day, items }) => (
                  <section key={day} aria-label={day}>
                    <DayHeading label={day} />
                    {items.map((node) => (
                      <TaskTree key={node.key} node={node} open={isOpen(node)} onToggle={() => toggle(node)} phone={phone} goalById={goalById} projectNames={projectNames} actions={actions} onPeek={setPeek} hideGoal={false} />
                    ))}
                  </section>
                ))}
            {hasNextPage ? (
              <div ref={sentinel} data-slot="all-tasks-more" className="py-2">
                {isFetchingNextPage ? <SkeletonRows count={3} /> : (
                  <button type="button" className="w-full py-1 text-center text-label text-muted-foreground hover:text-foreground" onClick={() => void fetchNextPage()}>
                    Older days load as you scroll
                  </button>
                )}
              </div>
            ) : !loading && !empty ? (
              <p data-slot="all-tasks-end" className="py-3 text-center text-label text-muted-foreground">
                That's everything · {shownCount} {tab === 'code' ? 'change' : 'task'}{shownCount === 1 ? '' : 's'}
              </p>
            ) : null}
          </div>
        </LiveNowProvider>
        </SlotsContext.Provider>
        <TaskPeek run={peek} phone={phone} goalById={goalById} projectNames={projectNames} parentTitle={peek ? parentTitle(peek) : undefined} actions={actions} onClose={() => setPeek(undefined)} />
      </ReferenceStatusProvider>
    </NewViewPage>
  )
}

function DayHeading({ label, count }: { label: string; count?: number }) {
  return (
    <p data-slot="all-tasks-day" className="flex items-center gap-1.5 px-2 pt-3 pb-1 text-meta font-semibold text-muted-foreground">
      {label}
      {count !== undefined ? <span className="font-normal tabular-nums">{count}</span> : null}
    </p>
  )
}

function SkeletonRows({ count }: { count: number }) {
  return (
    <div data-slot="all-tasks-skeleton" aria-hidden="true" className="flex flex-col gap-2 px-2 py-2">
      {Array.from({ length: count }, (_, position) => <Skeleton key={position} className="h-6 w-full" />)}
    </div>
  )
}

// ---- actions ---------------------------------------------------------------------------------

export interface RowActions {
  cancelled: ReadonlySet<string>
  cancel: (run: RunIndexEntry) => void
  retry: (run: RunIndexEntry) => void
}

/**
 * Cancel waits out its Undo before it reaches the server (`all-tasks-cancels.ts`, which keeps the
 * wait alive when the page unmounts); Retry reopens a failed run's own session, as the task page's
 * Retry does.
 */
export function useRowActions(refresh: () => void, send = bulkRunAction, reopen = continueProjectRun): RowActions {
  const cancelled = useCancelledKeys()
  const cancel = (run: RunIndexEntry) => {
    const key = scheduleCancel(run, {
      send,
      onSettled: (outcome, title) => {
        if (!outcome.ok) toast(`Could not cancel “${title}”: ${outcome.message}`, { tone: 'danger' })
        refresh()
      },
    })
    toast(`Cancelled “${runTitle(run)}”`, { durationMs: CANCEL_UNDO_MS, action: { label: 'Undo', onClick: () => undoCancel(key) } })
  }
  const retry = (run: RunIndexEntry) => {
    const title = runTitle(run)
    void reopen(run.projectId, run.id)
      .then(() => {
        toast(`Retrying “${title}”`)
        refresh()
      })
      .catch((error: unknown) => toast(`Could not retry “${title}”: ${error instanceof Error ? error.message : String(error)}`, { tone: 'danger' }))
  }
  return { cancelled, cancel, retry }
}

type ActionKind = 'answer' | 'cancel' | 'retry' | 'continue' | 'open'

/**
 * What a row offers (design `actions()`): one primary, plus Open. Retry is for a failed task
 * only; a finished one continues from its task page, where the composer takes the next message.
 */
export function rowActionKinds(state: Row['state']): { kind: ActionKind; primary: boolean }[] {
  const out: { kind: ActionKind; primary: boolean }[] = []
  if (state === 'waiting_on_you') out.push({ kind: 'answer', primary: true })
  if (state === 'failed') out.push({ kind: 'retry', primary: true })
  if (state === 'in_progress' || state === 'queued') out.push({ kind: 'cancel', primary: false })
  if (state === 'done' || state === 'cancelled' || state === 'closed_after_inactivity') out.push({ kind: 'continue', primary: false })
  out.push({ kind: 'open', primary: out.length === 0 })
  return out
}

const ACTION_LABEL: Record<ActionKind, string> = { answer: 'Answer', cancel: 'Cancel', retry: 'Retry', continue: 'Continue', open: 'Open' }

// ---- rows ------------------------------------------------------------------------------------

interface RowContext {
  phone: boolean
  goalById: ReadonlyMap<string, GoalSummary>
  projectNames: ReadonlyMap<string, string>
  onPeek: (run: RunIndexEntry) => void
}

function GoalTag({ run, goalById, projectNames }: Pick<RowContext, 'goalById' | 'projectNames'> & { run: RunIndexEntry }) {
  if (!run.goal) return <span data-slot="all-tasks-goal" className="shrink-0 truncate text-meta text-soft-foreground">{projectNames.get(run.projectId) ?? run.projectId}</span>
  const summary = goalById.get(run.goal.id)
  return (
    <span data-slot="all-tasks-goal" className="flex min-w-0 shrink items-center gap-1 text-meta text-muted-foreground">
      <GoalIcon kind={summary?.kind} color={summary?.color} className="size-2.5" />
      <span className="truncate">{run.goal.title}</span>
    </span>
  )
}

function StatusText({ run, state }: { run: RunIndexEntry; state: Row['state'] }) {
  const slots = React.useContext(SlotsContext)
  if (state === 'queued') return <><span data-slot="all-tasks-queued">{liveTaskNote({ run, state }, slots)}</span> · <RelativeAge at={run.lastActivityAt} /></>
  if (state === 'in_progress') {
    const agent = agentLine(run)
    return (
      <>
        {agent ? <span data-slot="all-tasks-agent" className="text-soft-foreground">{agent} </span> : null}
        <span data-slot="all-tasks-step">{liveTaskNote({ run, state }, slots)}</span> · <RelativeAge at={run.lastActivityAt} />
      </>
    )
  }
  return (
    <>
      <span className={cn(state === 'waiting_on_you' && 'text-pending-strong', state === 'failed' && 'text-destructive')}>{taskStateText(state, run)}</span> · <RelativeAge at={run.lastActivityAt} />
    </>
  )
}

function TaskTree({ node, open, onToggle, actions, hideGoal, ...context }: RowContext & {
  node: TaskNode
  open: boolean
  onToggle: () => void
  actions: RowActions
  hideGoal: boolean
}) {
  // A tree a match opened shows the matching children first; "Show all" reveals the rest.
  const [showAll, setShowAll] = React.useState(false)
  const onlyHits = node.forcedOpen && !showAll && node.childHits.length > 0 && node.childHits.length < node.children.length
  const children = onlyHits ? node.childHits : node.children
  return (
    <div data-slot="all-tasks-tree">
      <TaskRow {...context} run={node.run} state={node.state} actions={actions} hideGoal={hideGoal} kids={node.children.length} open={open} onToggle={onToggle} />
      {open && node.children.length > 0 ? (
        <div data-slot="all-tasks-children" className="mb-1 ml-5 flex flex-col border-l border-border pl-2">
          {children.map((child) => (
            <div key={runKey(child.run)} style={{ paddingLeft: `${(child.depth - 1) * 12}px` }}>
              <TaskRow {...context} run={child.run} state={child.state} actions={actions} hideGoal child />
            </div>
          ))}
          {onlyHits ? (
            <button type="button" data-slot="all-tasks-show-all" onClick={() => setShowAll(true)} className="self-start px-2 py-1 text-label text-muted-foreground hover:text-foreground">
              Show all {node.children.length} dispatched tasks
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function TaskRow({ run, state: rawState, actions, hideGoal, child = false, kids = 0, open = false, onToggle, phone, goalById, projectNames, onPeek }: RowContext & {
  run: RunIndexEntry
  state: Row['state']
  actions: RowActions
  hideGoal: boolean
  child?: boolean
  kids?: number
  open?: boolean
  onToggle?: () => void
}) {
  const navigate = useNavigate()
  const state = actions.cancelled.has(runKey(run)) ? 'cancelled' : rawState
  const title = runTitle(run)
  const reference = taskReference(run)
  const act = (kind: ActionKind) => {
    if (kind === 'cancel') actions.cancel(run)
    else if (kind === 'retry') actions.retry(run)
    else if (kind === 'answer' || kind === 'continue') void navigate(newViewTaskPath(run.projectId, run.id))
    else onPeek(run)
  }
  return (
    <div
      data-slot="all-tasks-row"
      data-state={state}
      data-child={child || undefined}
      className={cn('group/row relative flex items-center gap-2 rounded-lg px-2 hover:bg-muted', phone ? 'min-h-12 py-1.5' : 'min-h-9 py-1')}
    >
      <span className="relative z-10 flex"><TaskStateDot state={state} /></span>
      <button
        type="button"
        onClick={() => onPeek(run)}
        title={title}
        data-slot="all-tasks-row-open"
        className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
      >
        <span className={cn('flex min-w-0 flex-1', phone ? 'flex-col' : 'items-center gap-2')}>
          <span className={cn('truncate', child ? 'text-meta' : 'text-ui', needsYou(state) && !child && 'font-semibold')}>{title}</span>
          {phone ? (
            <span className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
              {!child && !hideGoal && run.goal ? <GoalTag run={run} goalById={goalById} projectNames={projectNames} /> : null}
              <span className="truncate"><StatusText run={run} state={state} /></span>
            </span>
          ) : !child && !hideGoal ? <GoalTag run={run} goalById={goalById} projectNames={projectNames} /> : null}
        </span>
      </button>
      <span className="relative z-10 flex shrink-0 items-center gap-2">
        {reference ? <TaskReferenceChip run={run} reference={reference} projectId={run.projectId} compact /> : null}
        {kids > 0 ? (
          <button type="button" aria-expanded={open} data-slot="all-tasks-kids" onClick={onToggle} className="rounded px-1 text-meta text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground">
            {open ? '▾ ' : ''}{kids + 1} tasks
          </button>
        ) : null}
        {phone ? null : (
          <>
            <span data-slot="all-tasks-status" className="text-meta whitespace-nowrap text-muted-foreground group-focus-within/row:hidden group-hover/row:hidden">
              <StatusText run={run} state={state} />
            </span>
            <span data-slot="all-tasks-actions" className="hidden items-center gap-1 group-focus-within/row:flex group-hover/row:flex">
              {rowActionKinds(state).map(({ kind, primary }) => (
                <Button key={kind} type="button" size="xs" variant={primary ? 'primary' : 'outline'} data-slot={`all-tasks-action-${kind}`} onClick={() => act(kind)}>
                  {ACTION_LABEL[kind]}
                </Button>
              ))}
            </span>
          </>
        )}
      </span>
    </div>
  )
}

const CI_TEXT: Record<CiState, string> = { passing: '✓ checks', failing: '✕ checks', pending: '● checks' }
const PR_TONE: Record<NonNullable<CodeChange['pr']>, string> = {
  open: 'border-primary/40 text-primary',
  review: 'border-pending/50 text-pending-strong',
  changes: 'border-destructive/50 text-destructive',
  merged: 'border-merged/45 text-merged',
  closed: 'border-border text-muted-foreground',
}

function CodeChangeRow({ row, phone, goalById, projectNames, onPeek }: RowContext & { row: CodeChange }) {
  const { run } = row
  const title = runTitle(run).replace(/^Review: /, '')
  const label = row.number !== undefined ? `#${row.number}` : (run.branch ?? 'branch')
  return (
    <div data-slot="all-tasks-code-row" data-pr={row.pr} className="group/row relative flex min-h-9 items-center gap-2 rounded-lg px-2 py-1 hover:bg-muted">
      <span className={cn('min-w-16 shrink-0 rounded-md border px-1.5 text-center font-mono text-meta tabular-nums', row.pr ? PR_TONE[row.pr] : 'border-border text-muted-foreground')}>{label}</span>
      <button type="button" onClick={() => onPeek(run)} className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50">
        <span className={cn('flex min-w-0 flex-1', phone ? 'flex-col' : 'items-center gap-2')}>
          <span className="truncate text-ui">{title}</span>
          <GoalTag run={run} goalById={goalById} projectNames={projectNames} />
        </span>
      </button>
      <span className="relative z-10 flex shrink-0 items-center gap-2 text-meta text-muted-foreground">
        {row.ci ? <span data-slot="all-tasks-ci" className={cn(row.ci === 'failing' && 'text-destructive', row.ci === 'passing' && 'text-success', row.ci === 'pending' && 'text-pending-strong')}>{CI_TEXT[row.ci]}</span> : null}
        <span className="whitespace-nowrap">{row.pr ? PR_STATE_TEXT[row.pr] : row.number === undefined ? 'Branch' : 'Pull request'} · <RelativeAge at={run.lastActivityAt} /></span>
        {!phone ? (
          <span className="hidden items-center gap-1 group-focus-within/row:flex group-hover/row:flex">
            <Button asChild size="xs" variant="outline"><Link to={newViewTaskPath(run.projectId, run.id)}>Task</Link></Button>
            {row.url ? <Button asChild size="xs"><a href={row.url} target="_blank" rel="noreferrer">PR ↗</a></Button> : null}
          </span>
        ) : null}
      </span>
    </div>
  )
}

// ---- peek and phone sheet ----------------------------------------------------------------------

function TaskPeek({ run, phone, goalById, projectNames, parentTitle, actions, onClose }: Omit<RowContext, 'onPeek'> & {
  run: RunIndexEntry | undefined
  parentTitle: string | undefined
  actions: RowActions
  onClose: () => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const [last, setLast] = React.useState(run)
  React.useEffect(() => { if (run) setLast(run) }, [run])
  const shown = run ?? last
  if (!shown) return null
  const state = actions.cancelled.has(runKey(shown)) ? 'cancelled' : taskState(shown)
  const reference = taskReference(shown)
  // Every PR the task produced (a merged one stays listed after a continuation opens the next).
  const prs = taskReferences(shown).filter((entry) => entry.kind === 'PR')
  const project = projectNames.get(shown.projectId) ?? shown.projectId
  const agent = agentLine(shown)
  const go = (to: string) => { onClose(); void navigate(to, { state: { from: `${location.pathname}${location.search}` } }) }
  const kinds = rowActionKinds(state).filter(({ kind }) => kind === 'cancel' || kind === 'retry')
  const fields: [string, React.ReactNode][] = [
    ['Status', <StatusText run={shown} state={state} />],
    ['Goal', shown.goal ? <span className="inline-flex items-center gap-1"><GoalIcon kind={goalById.get(shown.goal.id)?.kind} color={goalById.get(shown.goal.id)?.color} className="size-3" />{shown.goal.title}</span> : 'Not in a goal'],
    ['Project · workspace', `${project}${shown.workspace ? ` · ${shown.workspace.name}` : ''}`],
    ...(agent ? [['Agent', agent] as [string, React.ReactNode]] : []),
    ...(shown.branch ? [['Branch', <span className="font-mono">{shown.branch}</span>] as [string, React.ReactNode]] : []),
    ...(prs.length > 1
      ? [['Pull requests', <span data-slot="all-tasks-peek-prs" className="flex flex-wrap gap-1">{prs.map((pr) => <TaskReferenceChip key={pr.url ?? pr.number} run={shown} reference={pr} projectId={shown.projectId} />)}</span>] as [string, React.ReactNode]]
      : reference ? [[reference.kind === 'PR' ? 'Pull request' : 'Issue', <TaskReferenceChip run={shown} reference={reference} projectId={shown.projectId} />] as [string, React.ReactNode]] : []),
    ...(parentTitle ? [['Dispatched by', parentTitle] as [string, React.ReactNode]] : []),
  ]
  return (
    <Sheet open={run !== undefined} onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent side={phone ? 'bottom' : 'right'} data-slot="all-tasks-peek" className={cn('gap-3 p-4', phone ? 'max-h-[75vh] rounded-t-2xl' : 'w-[360px] sm:max-w-[360px]')}>
        <div className="flex items-start gap-2 pr-8">
          <span className="mt-1.5 flex"><TaskStateDot state={state} /></span>
          <SheetTitle className="text-ui font-semibold">{runTitle(shown)}</SheetTitle>
        </div>
        <SheetDescription className="sr-only">Details and actions for this task</SheetDescription>
        <dl className="flex flex-col gap-2.5">
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt className="text-label text-muted-foreground">{label}</dt>
              <dd className="text-ui">{value}</dd>
            </div>
          ))}
        </dl>
        <div className={cn('mt-auto flex gap-2', phone && 'flex-col')}>
          <Button type="button" data-slot="all-tasks-peek-open" onClick={() => go(newViewTaskPath(shown.projectId, shown.id))}>
            {state === 'waiting_on_you' ? 'Answer the question' : state === 'done' || state === 'cancelled' || state === 'closed_after_inactivity' ? 'Open to continue' : 'Open task'}
          </Button>
          {kinds.map(({ kind }) => (
            <Button
              key={kind}
              type="button"
              variant="outline"
              className={cn(kind === 'cancel' && 'text-destructive')}
              data-slot={`all-tasks-peek-${kind}`}
              onClick={() => {
                if (kind === 'cancel') actions.cancel(shown)
                else actions.retry(shown)
                onClose()
              }}
            >
              {kind === 'cancel' ? 'Cancel task' : ACTION_LABEL[kind]}
            </Button>
          ))}
          <TaskHandOffButton projectId={shown.projectId} runId={shown.id} />
        </div>
      </SheetContent>
    </Sheet>
  )
}

// ---- filters -----------------------------------------------------------------------------------

type FilterKind = 'workspace' | 'goal' | 'project'

function FilterButton({ count, index, projects, workspaces, goals, projectIds, onChange }: {
  count: number
  index: ReturnType<typeof useWorkspaceIndex>
  projects: readonly { id: string; name: string }[]
  workspaces: readonly string[]
  goals: readonly string[]
  projectIds: readonly string[]
  onChange: (patch: Partial<Record<FilterKind, string | undefined>>) => void
}) {
  const toggle = (kind: FilterKind, list: readonly string[], id: string) => {
    const next = list.includes(id) ? list.filter((value) => value !== id) : [...list, id]
    onChange({ [kind]: next.join(',') || undefined })
  }
  const inScope = (workspaceId: string) => workspaces.length === 0 || workspaces.includes(workspaceId)
  const visibleGoals = index.workspaces.filter((workspace) => inScope(workspace.id)).flatMap((workspace) => (index.goals.get(workspace.id) ?? []).filter((goal) => goal.status !== 'done' || goals.includes(goal.id)).map((goal) => ({ goal, workspace: workspace.name })))
  const manyWorkspaces = workspaces.length !== 1 && index.workspaces.length > 1
  const visibleProjects = projects.filter((project) => workspaces.length === 0 || index.workspaces.some((workspace) => inScope(workspace.id) && (workspace.projects === 'all' || workspace.projects.includes(project.id))))
  const option = (key: string, label: React.ReactNode, on: boolean, onClick: () => void, slot?: string) => (
    <button key={key} type="button" role="menuitemcheckbox" aria-checked={on} data-slot={slot} onClick={onClick} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui hover:bg-muted">
      <span className="flex size-4 items-center justify-center">{on ? <CheckIcon className="size-3.5" aria-hidden="true" /> : null}</span>
      {label}
    </button>
  )
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant={count ? 'outline' : 'ghost'} data-slot="all-tasks-filter" className="mb-1 shrink-0">
          Filter{count ? ` · ${count}` : ''}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-64 overflow-y-auto p-1.5" data-slot="all-tasks-filter-menu">
        <p className="px-2 pt-1 pb-0.5 text-label text-muted-foreground">Workspace</p>
        {option('ws-all', 'All workspaces', workspaces.length === 0, () => onChange({ workspace: undefined }), 'all-tasks-filter-all-workspaces')}
        {index.workspaces.map((workspace) => option(`ws-${workspace.id}`, workspace.name, workspaces.includes(workspace.id), () => toggle('workspace', workspaces, workspace.id)))}
        <p className="px-2 pt-2 pb-0.5 text-label text-muted-foreground">Goal</p>
        {visibleGoals.map(({ goal, workspace }) => option(`goal-${goal.id}`, <span className="flex min-w-0 items-center gap-1.5"><GoalIcon kind={goal.kind} color={goal.color} className="size-3" /><span className="truncate">{goal.title}</span>{manyWorkspaces ? <span className="shrink-0 text-label text-soft-foreground">{workspace}</span> : null}</span>, goals.includes(goal.id), () => toggle('goal', goals, goal.id)))}
        {option('goal-none', 'Not in a goal', goals.includes('none'), () => toggle('goal', goals, 'none'))}
        <p className="px-2 pt-2 pb-0.5 text-label text-muted-foreground">Project</p>
        {visibleProjects.map((project) => option(`project-${project.id}`, <span className="truncate">{project.name}</span>, projectIds.includes(project.id), () => toggle('project', projectIds, project.id)))}
      </PopoverContent>
    </Popover>
  )
}

/** Chips only when a filter is set (design `chipsHtml`), each removable, plus Clear. */
function FilterChips({ workspaces, goals, projects, onRemove, onClear }: {
  workspaces: readonly { id: string; label: string }[]
  goals: readonly { id: string; label: string }[]
  projects: readonly { id: string; label: string }[]
  onRemove: (kind: FilterKind, id: string) => void
  onClear: () => void
}) {
  const chips: { kind: FilterKind; id: string; name: string; label: string }[] = [
    ...workspaces.map((chip) => ({ kind: 'workspace' as const, name: 'Workspace', ...chip })),
    ...goals.map((chip) => ({ kind: 'goal' as const, name: 'Goal', ...chip })),
    ...projects.map((chip) => ({ kind: 'project' as const, name: 'Project', ...chip })),
  ]
  if (chips.length === 0) return null
  return (
    <div data-slot="all-tasks-chips" className="flex flex-wrap items-center gap-1.5 pt-2">
      {chips.map((chip) => (
        <span key={`${chip.kind}:${chip.id}`} data-slot="all-tasks-chip" className="flex items-center gap-1 rounded-full border border-border py-0.5 pr-1 pl-2.5 text-label">
          <b className="font-medium text-muted-foreground">{chip.name}</b> {chip.label}
          <button type="button" aria-label={`Remove ${chip.name.toLowerCase()} ${chip.label}`} onClick={() => onRemove(chip.kind, chip.id)} className="rounded-full p-0.5 hover:bg-muted">
            <XIcon className="size-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      <button type="button" onClick={onClear} className="rounded-full border border-dashed border-border px-2.5 py-0.5 text-label text-muted-foreground hover:text-foreground">Clear</button>
    </div>
  )
}

