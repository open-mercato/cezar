import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  EyeIcon,
  EyeOffIcon,
  LayersIcon,
  ListChecksIcon,
  SearchIcon,
  SearchXIcon,
  XIcon,
} from 'lucide-react'
import * as React from 'react'
import { useOptionalTaskTags } from '@/api/task-tags'
import { groupTagsByName, NO_TASK_TAG, tagSwatchClass } from '@/lib/task-tags'
import { Link, useLocation, useNavigationType, useSearchParams } from 'react-router'

import { archiveProjectRun, setProjectRunRead } from '@/api/client'
import { useManagers } from '@/api/managers'
import {
  queryKeys,
  rememberReferenceStatuses,
  useHealth,
  useProjects,
  useRunsIndex,
  workspaceQueryKeys,
} from '@/api/queries'
import type { ManagerSummary, ProjectListEntry, RunIndexEntry, RunsIndexResponse } from '@open-mercato/cezar-api-client'
import { archivedSubtaskIds, dispatchKindLabel, subtaskLabel, taskTreeRows, type TaskTreeInput } from '@/lib/task-tree'
import { runModelLine, titleWithModel } from '@/lib/actual-model'
import { CenteredState } from '@/components/centered-state'
import { FacetFilter, SegmentedControl, ToggleChip } from '@/components/facet-filter'
import { Segmented } from '@/components/segmented'
import { useListView } from '@/components/list-view'
import { Pill } from '@/components/pill'
import { TaskStateDescription, TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceOverflow } from '@/components/reference-overflow'
import { ResolveConflictsForRun } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { SubtaskToggle } from '@/components/subtask-toggle'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { UnreadMarker } from '@/components/unread-marker'
import { isIdleClosed } from '@/lib/attention'
import { taskState, taskStateMeta } from '@/lib/task-state'
import {
  formatCost,
  taskReferences,
  usageCells,
  type TaskReference,
  type UsageCell,
} from '@/lib/tasks-table'
import {
  GROUP_BY_OPTIONS,
  NO_FILTERS,
  UNTAGGED,
  allStatuses,
  canReset,
  allWorkflows,
  facetCounts,
  filterGlobalTasks,
  filterGlobalTasksByOrigin,
  globalAutomationIndex,
  urlStateFromSearchParams,
  urlStateToSearchParams,
  groupGlobalTasks,
  sortGlobalTasks,
  sortTimestamp,
  SORT_OPTIONS,
  hasActiveFilters,
  tagValuesOf,
  taskTagValuesOf,
  tasksExcludingFacet,
  resetCount,
  tasksScroll,
  toGlobalTasks,
  toggleFacetValue,
  wantsScrollRestore,
  toggleGroupBy,
  truncatedProjectNames,
  type FacetId,
  type GlobalTask,
  type GlobalTaskFilters,
  type GlobalTasksUrlState,
  type GroupBy,
  type SortBy,
} from '@/lib/global-tasks'
import type { ManagerOrigin } from '@/lib/managers'
import { scopeTo } from '@/lib/project-router'
import { allProjectTags } from '@/lib/project-tags'
import { canBeUnread, isReadDoneItem, isUnread } from '@/lib/read-state'
import { runTitle, sortTimeLabel, type ListView } from '@/lib/task-groups'
import { TASK_ORIGIN_OPTIONS, useTaskOrigin, type TaskOrigin } from '@/lib/task-origin'
import { usageMetricVisibility } from '@/lib/token-metrics'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { RowSpacer, useWindowedRows } from '@/lib/use-windowed-rows'
import { cn } from '@/lib/utils'

/**
 * The global Tasks page at `/tasks` — every registered project's work in one table.
 *
 * It is deliberately NOT under `/p/:projectId`, for the same reason `/settings/global` is not:
 * "all projects" scoped to one project is a contradiction. That also decides its data. The page
 * reads the workspace-level cross-project index (`GET /api/v1/workspace/runs-index`) — one
 * request for the whole registry — rather than N per-project run lists, which would ship a full
 * `RunRecord` (`steps[]` and all) per run times the registry to paint a title and a dot.
 *
 * The trade that buys: the index is a slim row and a capped one, and it names any project the cap
 * bit rather than presenting a short list as a complete one. It is not stale, though: the one
 * `/workspace/events` stream carries every project's run news, and any of it invalidates this
 * index (`global-events.tsx`) — the interval below is the backstop for what a stream cannot
 * promise, not the mechanism.
 *
 * **Filters and grouping live in the URL** (`?q=&tag=&status=&workflow=&group=`), which makes a
 * filtered view survive a refresh, paste into a colleague's chat, and sit in a bookmark. The URL
 * is the state rather than a mirror of it — there is no second copy to drift — and every write is
 * a `replace`, so Back leaves the page instead of undoing one chip at a time.
 *
 * The Active/Archived split is in there too, as `archived=1` present-or-absent: Active is the
 * default and the common case, so a normal link carries no key for it. The shared
 * `useListView()` context still exists and this page publishes to it, so walking from an
 * archived view into a project keeps answering the same question — but here the URL is the
 * authority and the context follows, not the reverse.
 *
 * Presentational logic lives in `lib/global-tasks.ts`; what is here is markup, the router and the
 * local filter state.
 */

/** How often the page re-reads the cross-project index while some row carries a live process
 *  sample. The CPU and Mem columns read `usage` off the index row itself (the usage stream is
 *  project-scoped), so this is what keeps them moving; everything else on the page is refreshed
 *  by the workspace stream's invalidations. A stream that dies silently is caught by the global
 *  stream's liveness watchdog, whose reopen reconciles the index too.
 *  Slow enough that a forty-project workspace is not re-scanned every few seconds. */
const RUNS_INDEX_POLL_MS = 15_000

const pollWhileLive = (data: RunsIndexResponse | undefined): number | false =>
  data?.runs.some((run) => run.usage !== undefined) ? RUNS_INDEX_POLL_MS : false

const AGE_TICK_MS = 30_000

/** Router state every row link leaves on its task: set while the table shows one manager's tasks,
 *  so the task's header offers the way back here and to that manager. */
const RowLinkStateContext = React.createContext<{ manager: ManagerOrigin } | undefined>(undefined)

/** Keeps the shell's scroller position for this list, and puts it back on Back or the breadcrumb. */
function useTasksScroll(rootRef: React.RefObject<HTMLElement | null>, ready: boolean) {
  const { search, state } = useLocation()
  const navigationType = useNavigationType()
  const restore = React.useRef(navigationType === 'POP' || wantsScrollRestore(state))
  React.useEffect(() => {
    const main = rootRef.current?.closest<HTMLElement>('[data-slot="main"]')
    if (!main) return
    const save = () => tasksScroll.save(search, main.scrollTop)
    main.addEventListener('scroll', save, { passive: true })
    return () => main.removeEventListener('scroll', save)
  }, [rootRef, search])
  React.useEffect(() => {
    if (!ready || !restore.current) return
    restore.current = false
    const top = tasksScroll.get(search)
    const main = rootRef.current?.closest<HTMLElement>('[data-slot="main"]')
    if (!main || top === undefined) return
    // A passive effect lands after the shell's layout-time reset; the frames cover rows still painting.
    let frames = 0
    let handle = 0
    const apply = () => {
      main.scrollTop = top
      if (Math.abs(main.scrollTop - top) > 1 && ++frames < 10) handle = requestAnimationFrame(apply)
    }
    apply()
    return () => cancelAnimationFrame(handle)
  }, [ready, rootRef, search])
}

/** How long the search box waits before writing the URL. Long enough that a typed word is one
 *  history write rather than eight, short enough that a paste-and-share feels immediate. */
const QUERY_DEBOUNCE_MS = 250

/** How many reference chips a row paints before the rest collapse into a `+N`.
 *
 *  ONE. Two fit on a line but cost ~90px of a column that Task wants more, and nothing is lost
 *  by folding the rest: the `+N` opens on HOVER and lists every reference as a real link, so the
 *  second one is a pointer-move away rather than a click. The strongest reference — the PR a task
 *  created, else the one it is about, else its issue — is the one worth the row's own space. */
const MAX_VISIBLE_REFERENCES = 1

/** What "finished" means for the archive affordance — outcomes, not gates. A `review` run still
 *  wants a human, so it is not swept away, exactly as the per-project broom decides it. */
const ARCHIVABLE_STATUSES: ReadonlySet<string> = new Set(['done', 'failed', 'cancelled'])

/** Archive (or restore) one indexed run, in its own project. */
function useArchiveIndexedRun() {
  return useIndexedRunMutation({
    request: ({ task, archived }: { task: GlobalTask; archived: boolean }) =>
      archiveProjectRun(task.run.projectId, task.run.id, archived, 'all_tasks'),
    patch: ({ archived }) => (run) => ({ ...run, archived }),
    // Finished subtasks go with their parent (#1752). A restore moves the parent only: the rows
    // carry no `archivedWith`, and the refetch on settle brings back the ones the server restored.
    alsoPatch: ({ task, archived }, runs) =>
      archived
        ? archivedSubtaskIds(
            runs.filter((run) => run.projectId === task.run.projectId),
            task.run.id,
          )
        : new Set<string>(),
  })
}

/**
 * Mark one indexed run read or unread — the same cross-project shape as the archive above.
 *
 * The receipt matters more here than anywhere else: this page is where you notice that something
 * finished while you were not looking, and "I have dealt with that one" needs somewhere to go
 * that is not archiving it. Reading a thread already stamps it; this is the manual half, and its
 * inverse (#775) is what makes an accidental stamp recoverable.
 */
function useReadIndexedRun() {
  return useIndexedRunMutation({
    request: ({ task, read }: { task: GlobalTask; read: boolean }) =>
      setProjectRunRead(task.run.projectId, task.run.id, read),
    patch:
      ({ read }) =>
      (run) => {
        if (read) return { ...run, seenAt: new Date().toISOString() }
        // Cleared as a rest-destructure, not `seenAt: undefined`: the reader is `isUnread`, which
        // keys on the field being ABSENT, and the server never writes an explicit undefined.
        const { seenAt: _dropped, ...rest } = run
        return rest
      },
  })
}

/**
 * The shape both row actions share: act on a run in ITS OWN project, move the row optimistically
 * so the click lands immediately, reconcile afterwards, and roll back with the server's reason if
 * it refused.
 *
 * Two things are cross-project rather than scoped, and both follow from standing outside every
 * `/p/:projectId`: the request names the project explicitly (`queryScope()` would answer with the
 * BOOT project, so an action on another project's row would 404 or — with a colliding id — land
 * on the wrong task), and the cache patched is the workspace index rather than the project's own
 * run list, which may not even be loaded here.
 */
function useIndexedRunMutation<V extends { task: GlobalTask }>({
  request,
  patch,
  alsoPatch,
}: {
  request: (variables: V) => Promise<unknown>
  patch: (variables: V) => (run: RunIndexEntry) => RunIndexEntry
  /** Ids of OTHER runs in the task's project the same patch applies to. */
  alsoPatch?: (variables: V, runs: readonly RunIndexEntry[]) => ReadonlySet<string>
}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: request,
    onMutate: async (variables: V) => {
      await queryClient.cancelQueries({ queryKey: workspaceQueryKeys.runsIndex })
      const previous = queryClient.getQueryData<RunsIndexResponse>(workspaceQueryKeys.runsIndex)
      const apply = patch(variables)
      const { task } = variables
      queryClient.setQueryData<RunsIndexResponse>(workspaceQueryKeys.runsIndex, (current) =>
        {
          if (current === undefined) return current
          const also = alsoPatch?.(variables, current.runs) ?? new Set<string>()
          return {
            ...current,
            runs: current.runs.map((run) =>
              run.projectId === task.run.projectId && (run.id === task.run.id || also.has(run.id)) ? apply(run) : run,
            ),
          }
        },
      )
      return { previous }
    },
    onError: (error: Error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(workspaceQueryKeys.runsIndex, context.previous)
      }
      toast(error.message, { tone: 'danger' })
    },
    onSettled: (_data, _error, { task }) => {
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.runsIndex })
      // The run's own project may be the active scope (its list is `queryKeys.runs.all`) or a
      // sidebar group's explicit key — invalidate both spellings so neither shows a row this
      // page has just changed.
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
      void queryClient.invalidateQueries({ queryKey: [task.run.projectId, 'runs', 'list'] })
    },
  })
}

export function GlobalTasksRoute() {
  const projects = useProjects()
  const health = useHealth()
  // The same host gate the per-project table honours: `CEZ_HIDE_COST` and friends turn these
  // columns off everywhere, and a cross-project view is not an exception.
  const metrics = usageMetricVisibility(health.data)
  // Always enabled here — unlike the ⌘K palette, which parks it in a single-project workspace:
  // this page IS the index, so there is nothing else for it to fall back to. Any project's run
  // event invalidates this index through the one workspace stream, so a task that is renamed or
  // finishes while you watch updates on its own; the interval runs only while a live usage
  // sample is on screen (see `pollWhileLive`).
  const index = useRunsIndex(true, pollWhileLive)
  const managerList = useManagers(health.data?.capabilities.managers === true).data?.managers
  // The URL is the state, not a mirror of it: read here, written by the setters below. One
  // source of truth means a refresh, a pasted link and the Back button all land on the same
  // filtered view, with no effect syncing two copies that can disagree.
  const [searchParams, setSearchParams] = useSearchParams()
  const { search: locationSearch } = useLocation()
  const rootRef = React.useRef<HTMLDivElement>(null)
  useTasksScroll(rootRef, index.data !== undefined && projects.data !== undefined)
  const { filters, groupBy, sortBy, view } = React.useMemo(
    () => urlStateFromSearchParams(searchParams),
    [searchParams],
  )
  // …and the Active/Archived split is published to the SHARED filter context, one way. That
  // context is what keeps this page, the per-project table and the sidebar quick-list answering
  // one question; here the URL is the authority, so the context follows it rather than the other
  // way round. Nothing else on this route can change it — the multi-project sidebar's groups
  // only READ the view — so there is no loop to break.
  const [sharedView, setSharedView] = useListView()
  React.useEffect(() => {
    if (sharedView !== view) setSharedView(view)
  }, [view, sharedView, setSharedView])

  /**
   * `replace`, always: filtering is one continuous gesture, and a history entry per click would
   * turn Back into "undo one chip" instead of "leave this page".
   *
   * The whole state is re-decoded from the params INSIDE the updater rather than read from this
   * render's closure, so two changes landing in one tick compose instead of the second silently
   * reverting the first.
   */
  const commit = (next: (current: GlobalTasksUrlState) => GlobalTasksUrlState) =>
    setSearchParams((current) => urlStateToSearchParams(next(urlStateFromSearchParams(current))), {
      replace: true,
    })
  const setFilters = (next: (current: GlobalTaskFilters) => GlobalTaskFilters) =>
    commit((state) => ({ ...state, filters: next(state.filters) }))
  const setGroupBy = (groupBy: GroupBy) => commit((state) => ({ ...state, groupBy }))
  const setSortBy = (sortBy: SortBy) => commit((state) => ({ ...state, sortBy }))
  const setView = (nextView: ListView) => commit((state) => ({ ...state, view: nextView }))

  /**
   * The search box types locally and reaches the URL on a delay.
   *
   * Every other control writes the URL on the click that changed it, which is exactly right for
   * a discrete gesture. A text field is not discrete: writing per keystroke means a
   * `history.replaceState` per keystroke, and browsers rate-limit that (Safari drops calls past
   * ~100 in 30s) — so a fast typist's URL would silently stop tracking the box.
   *
   * The guard is what keeps two copies of one string honest: the URL is adopted back into the
   * draft only when it changed for a reason that is NOT this input — Back, a pasted link, Clear
   * filters — never when it is simply catching up to what was typed. Without it, a flush landing
   * mid-word would overwrite the characters typed since.
   */
  const [queryDraft, setQueryDraft] = React.useState(filters.query)
  // The subtask accordion (#1110), same contract as the per-project table: collapsed by default,
  // the parent row's chip is the handle. Held at page level and keyed by run id so regrouping or
  // refiltering re-buckets the rows without forgetting which parents were open. A live search
  // overrides the fold wholesale — a match must never hide under a collapsed parent.
  const [expandedSubtasks, setExpandedSubtasks] = React.useState<ReadonlySet<string>>(new Set())
  const toggleSubtasks = React.useCallback(
    (id: string) =>
      setExpandedSubtasks((current) => {
        const next = new Set(current)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    [],
  )
  const searching = filters.query.trim() !== ''
  const isSubtasksExpanded = React.useCallback(
    (id: string) => searching || expandedSubtasks.has(id),
    [searching, expandedSubtasks],
  )
  const sentQuery = React.useRef(filters.query)
  React.useEffect(() => {
    if (filters.query !== sentQuery.current) setQueryDraft(filters.query)
    sentQuery.current = filters.query
  }, [filters.query])
  React.useEffect(() => {
    if (queryDraft === sentQuery.current) return
    const timer = setTimeout(() => {
      sentQuery.current = queryDraft
      setFilters((current) => ({ ...current, query: queryDraft }))
    }, QUERY_DEBOUNCE_MS)
    return () => clearTimeout(timer)
    // `setFilters` is re-created every render (it closes over `setSearchParams` only, which is
    // stable) — depending on it would restart the timer on every render and never fire.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryDraft])

  // Statuses the server already had, riding along with the rows that carry the references — so
  // the chips are coloured in the SAME paint as the table rather than a round trip later. Cold
  // references are simply absent here; `ReferenceStatusProvider` below still asks for those.
  const indexedStatuses = index.data?.referenceStatuses
  React.useEffect(() => {
    if (indexedStatuses) rememberReferenceStatuses(indexedStatuses)
  }, [indexedStatuses])
  const registry = React.useMemo(() => projects.data?.projects ?? [], [projects.data])
  const taskTagRegistry = useOptionalTaskTags()
  const allTasks = React.useMemo(
    () => toGlobalTasks(index.data?.runs ?? [], registry, managerList, taskTagRegistry),
    [index.data, registry, managerList, taskTagRegistry],
  )
  // Who started each row (a person, or an automation) — the remembered origin split narrows the
  // list before any facet does, so the facet counts are counts of the list actually on screen.
  // It lives in localStorage rather than the URL: it is a standing preference shared with the
  // per-project table, not a narrowing worth pasting into a colleague's chat.
  const [origin, setOrigin] = useTaskOrigin()
  const automations = React.useMemo(() => globalAutomationIndex(allTasks), [allTasks])
  const tasks = React.useMemo(
    () => filterGlobalTasksByOrigin(allTasks, origin, automations),
    [allTasks, origin, automations],
  )
  const originCounts = React.useMemo(() => {
    const count = (value: TaskOrigin) =>
      filterGlobalTasks(filterGlobalTasksByOrigin(allTasks, value, automations), filters, view).length
    return { regular: count('regular'), automation: count('automation'), all: count('all') }
  }, [allTasks, automations, filters, view])
  const visible = React.useMemo(
    () => sortGlobalTasks(filterGlobalTasks(tasks, filters, view), sortBy),
    [tasks, filters, view, sortBy],
  )
  const groups = React.useMemo(() => groupGlobalTasks(visible, groupBy), [visible, groupBy])
  /**
   * Every tracker reference on screen, asked about ONCE.
   *
   * Collected here rather than per row for the obvious reason — a row-level hook would be a
   * request per chip, and this page routinely paints hundreds — and for a less obvious one: the
   * batching is per PROJECT, and only this level can see that forty rows belong to six repos.
   * A row that arrives after the cap, or whose forge is unreachable, keeps the neutral chip it
   * had before statuses existed.
   */
  const referenceRequests = React.useMemo(
    () =>
      visible.flatMap((task) =>
        taskReferences(task.run, task.project?.repoUrl).map((reference) => ({
          projectId: task.run.projectId,
          kind: reference.kind,
          number: reference.number,
        })),
      ),
    [visible],
  )
  // One manager's tasks: its name for the way back, and the origin each opened task carries.
  const backId = filters.managers.length === 1 ? filters.managers[0]! : undefined
  const backName = backId === undefined ? undefined : managerList?.find((manager) => manager.id === backId)?.name
  const rowLinkState = React.useMemo(
    () => (backId !== undefined && backName !== undefined
      ? { manager: { id: backId, name: backName, tasks: `/tasks${locationSearch}` } }
      : undefined),
    [backId, backName, locationSearch],
  )
  const truncated = truncatedProjectNames(index.data?.truncated ?? [], registry)

  const toggle = (facet: FacetId, value: string) =>
    setFilters((current) => ({ ...current, [facet]: toggleFacetValue(current[facet], value) }))
  const clearFacet = (facet: FacetId) => setFilters((current) => ({ ...current, [facet]: [] }))
  const archive = useArchiveIndexedRun()
  const setRead = useReadIndexedRun()
  // Stable across renders so the memoized rows they reach only re-render for their own task.
  const archiveMutate = archive.mutate
  const onArchive = React.useCallback(
    (task: GlobalTask, archived: boolean) => archiveMutate({ task, archived }),
    [archiveMutate],
  )
  const setReadMutate = setRead.mutate
  const onSetRead = React.useCallback(
    (task: GlobalTask, read: boolean) => setReadMutate({ task, read }),
    [setReadMutate],
  )

  if (index.isError || projects.isError) {
    return (
      <div data-route="global-tasks" className="flex min-h-full flex-col">
        <CenteredState
          icon={<LayersIcon />}
          tone="danger"
          title="Tasks across projects did not load"
          subtitle={(index.error ?? projects.error)?.message}
          actions={
            <Button
              type="button"
              variant="outline"
              data-action="retry-global-tasks"
              onClick={() => {
                void index.refetch()
                void projects.refetch()
              }}
            >
              Try again
            </Button>
          }
        />
      </div>
    )
  }

  const search = (
    <div className="relative w-full md:w-60">
      <SearchIcon
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-soft-foreground"
        aria-hidden="true"
      />
      <input
        type="text"
        value={queryDraft}
        onChange={(event) => setQueryDraft(event.target.value)}
        placeholder="Search every project…"
        aria-label="Search tasks across projects"
        className="h-9 w-full rounded-md border border-input bg-card pr-3 pl-8 text-ui text-foreground outline-none placeholder:text-soft-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />
    </div>
  )

  return (
    <div ref={rootRef} data-route="global-tasks" className="flex min-h-full flex-col">
      {/* Below `md` only the Active/Archived switch stays up here — the one way to reach (and
          restore) archived tasks on a phone; the search rides in the body instead. */}
      <header
        data-slot="global-tasks-header"
        className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-background px-3 md:h-14 md:px-5"
      >
        <div className="flex items-center gap-1">
          <h1 className="hidden text-base font-semibold md:block">All tasks</h1>
          <TaskStateLegendButton />
        </div>
        {/* These re-slice one list in place, they do not switch panels — the shared segmented
            control's `aria-pressed` is the honest reading, the same as the per-project table. */}
        <Segmented<ListView>
          slot="overview-tabs"
          label="Which tasks"
          value={view}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'archived', label: 'Archived' },
          ]}
          onChange={setView}
        />
        <div className="flex-1" />
        <span data-slot="global-tasks-count" className="hidden text-label text-soft-foreground tabular-nums md:inline">
          {visible.length} of {allTasks.length}
        </span>
        <div className="hidden md:block">{search}</div>
      </header>


      <div className="flex flex-1 flex-col gap-3 p-3 pb-[calc(90px+env(safe-area-inset-bottom))] md:p-5 md:pb-5">
        {/* Below `md` the header above is hidden, so the search box rides here instead. */}
        <div className="md:hidden">{search}</div>

        {backId !== undefined && backName !== undefined ? (
          <Link
            to={`/manager/${encodeURIComponent(backId)}`}
            data-slot="global-tasks-manager-back"
            className="inline-flex items-center gap-1 self-start rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <ArrowLeftIcon aria-hidden="true" className="size-3.5" />
            Back to {backName}
          </Link>
        ) : null}

        <FilterBar
          filters={filters}
          onToggle={toggle}
          onClearFacet={clearFacet}
          onClearAll={() => {
            setQueryDraft('')
            // Filters AND grouping — "Clear" is the one way back to a plain list.
            commit((state) => ({ ...state, filters: NO_FILTERS, groupBy: 'none' }))
          }}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          sortBy={sortBy}
          onSortByChange={setSortBy}
          projects={registry}
          managers={managerList}
          tasks={tasks}
          view={view}
          origin={origin}
          onOriginChange={setOrigin}
          originCounts={originCounts}
        />

        {truncated.length > 0 ? (
          <p data-slot="global-tasks-truncated" className="text-meta text-soft-foreground">
            Showing the {index.data?.perProjectLimit} most recently active tasks per project — older ones in{' '}
            {truncated.join(', ')} are only in that project&rsquo;s own Tasks page.
          </p>
        ) : null}

        {index.data === undefined ? null : visible.length === 0 ? (
          <GlobalTasksEmptyState
            view={view}
            filtered={hasActiveFilters(filters)}
            origin={origin}
            hiddenByOrigin={origin !== 'all' && originCounts.all > 0}
            onShowAll={() => setOrigin('all')}
          />
        ) : (
          // No `projectId` on the provider, uniquely on this page: every chip under it names its
          // own, because the rows next to each other belong to different repositories.
          <LiveNowProvider intervalMs={AGE_TICK_MS}>
          <RowLinkStateContext.Provider value={rowLinkState}>
          <ReferenceStatusProvider requests={referenceRequests}>
            {groups.map((group) => (
              <section key={group.key} data-slot="task-group" data-group-key={group.key}>
                {groupBy === 'none' ? null : (
                  <h2 className="mb-1.5 flex items-center gap-2 eyebrow text-soft-foreground">
                    {/* A project heading is a DOOR, not a label: that project's own Tasks page is
                        the better version of "just this project" (live SSE, the full column set,
                        the composer), which is why there is no project filter here at all. */}
                    {groupBy === 'project' ? (
                      <Link
                        to={scopeTo(group.key, '/')}
                        data-slot="group-project-link"
                        className="hover:text-foreground hover:underline"
                      >
                        {group.label}
                      </Link>
                    ) : (
                      group.label
                    )}
                    <span className="font-mono text-meta font-medium tabular-nums">
                      {group.tasks.length}
                    </span>
                  </h2>
                )}
                <TaskTable
                  tasks={group.tasks}
                  sortBy={sortBy}
                  isSubtasksExpanded={isSubtasksExpanded}
                  onToggleSubtasks={toggleSubtasks}
                  showProject={groupBy !== 'project'}
                  onArchive={onArchive}
                  onSetRead={onSetRead}
                  busy={archive.isPending || setRead.isPending}
                  showCost={metrics.cost}
                />
              </section>
            ))}
          </ReferenceStatusProvider>
          </RowLinkStateContext.Provider>
          </LiveNowProvider>
        )}
      </div>
    </div>
  )
}

/**
 * The filter row.
 *
 * Two shapes, chosen by what the facet IS rather than for variety:
 *
 *  - **Tags are laid out flat**, as one-click toggle chips. They are the reason this page exists
 *    ("show me the storefront work"), there are rarely more than a dozen, and seeing the whole
 *    set is most of the value — a popover would hide exactly what the user came to look at.
 *  - **Everything else is a searchable multi-select pill.** A workspace can hold forty projects
 *    and a dozen workflows; those do not lay out flat, and they do not need to.
 *
 * Every option carries the number of rows it would leave, counted against the list as the OTHER
 * facets narrow it — so a filter that would empty the table says so before it is clicked. And
 * every option list except the tags is derived from the tasks ACTUALLY on the page: an option
 * that can only ever produce an empty table is a dead end wearing a control's clothes. Tags are
 * the deliberate exception, taken from the registry, because a tag on a project with no tasks
 * yet is still the answer to "which repos are in this group?".
 */
function FilterBar({
  filters,
  onToggle,
  onClearFacet,
  onClearAll,
  groupBy,
  onGroupByChange,
  sortBy,
  onSortByChange,
  projects,
  managers,
  tasks,
  view,
  origin,
  onOriginChange,
  originCounts,
}: {
  filters: GlobalTaskFilters
  onToggle: (facet: FacetId, value: string) => void
  onClearFacet: (facet: FacetId) => void
  onClearAll: () => void
  groupBy: GroupBy
  onGroupByChange: (next: GroupBy) => void
  sortBy: SortBy
  onSortByChange: (next: SortBy) => void
  projects: readonly ProjectListEntry[]
  /** Undefined while loading or with managers off: the facet then shows only a selection. */
  managers: readonly ManagerSummary[] | undefined
  tasks: readonly GlobalTask[]
  view: ListView
  origin: TaskOrigin
  onOriginChange: (origin: TaskOrigin) => void
  /** Rows each origin would show under the current facets and view. */
  originCounts: Record<TaskOrigin, number>
}) {
  const tags = React.useMemo(() => allProjectTags(projects), [projects])
  const taskTagRegistry = useOptionalTaskTags()
  // One chip per case-folded name across projects (spec 2026-11-23-task-tags § 7.5).
  const taskTagGroups = React.useMemo(() => {
    const used = new Map((taskTagRegistry?.tags ?? []).map((tag) => [tag.id, tag.lastUsedAt]))
    return groupTagsByName(tasks.flatMap((task) => task.taskTags.map((tag) => ({ ...tag, lastUsedAt: used.get(tag.id) }))))
  }, [tasks, taskTagRegistry])

  // One `tasksExcludingFacet` per facet: the counts a facet shows must not already assume that
  // facet's own ticks, or unticking a value would promise fewer rows than it delivers.
  const counts = React.useMemo(() => {
    const per = (facet: FacetId, valueOf: (task: GlobalTask) => readonly string[]) =>
      facetCounts(tasksExcludingFacet(tasks, filters, view, facet), valueOf)
    return {
      tags: per('tags', tagValuesOf),
      taskTags: per('taskTags', taskTagValuesOf),
      statuses: per('statuses', (task) => [task.run.status]),
      workflows: per('workflows', (task) => [task.run.workflow]),
      managers: per('managers', (task) => task.managers),
    }
  }, [tasks, filters, view])

  // Managers with tasks to show, plus any the URL names — a deleted one stays removable.
  const managerOptions = React.useMemo(() => {
    const options = (managers ?? [])
      .filter((manager) => manager.followedTasks.length > 0 || filters.managers.includes(manager.id))
      .map((manager) => ({ value: manager.id, label: manager.name }))
    const unknown = filters.managers.filter((id) => !options.some((option) => option.value === id))
    return [...options, ...unknown.map((id) => ({ value: id, label: managers ? 'Deleted manager' : 'Manager' }))]
  }, [managers, filters.managers])

  const withCount = (map: Map<string, number>) => (option: { value: string; label: string }) => ({
    ...option,
    count: map.get(option.value) ?? 0,
  })

  return (
    <div
      data-slot="global-tasks-filters"
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5 shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Segmented
          slot="task-origin"
          label="Show tasks started by"
          value={origin}
          options={TASK_ORIGIN_OPTIONS.map((option) => ({ ...option, count: originCounts[option.value] }))}
          onChange={onOriginChange}
        />
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        {/* No project facet, deliberately — see the note in `lib/global-tasks.ts`. Narrowing to
            one project is that project's own Tasks page, which every project name here links to. */}
        <FacetFilter
          slot="status"
          label="Status"
          selected={filters.statuses}
          onToggle={(value) => onToggle('statuses', value)}
          onClear={() => onClearFacet('statuses')}
          options={allStatuses(tasks)
            .map((status) => ({ value: status, label: status }))
            .map(withCount(counts.statuses))}
          emptyLabel="No tasks to filter"
        />
        <FacetFilter
          slot="workflow"
          label="Workflow"
          selected={filters.workflows}
          onToggle={(value) => onToggle('workflows', value)}
          onClear={() => onClearFacet('workflows')}
          options={allWorkflows(tasks)
            .map((workflow) => ({ value: workflow, label: workflow }))
            .map(withCount(counts.workflows))}
          emptyLabel="No tasks to filter"
        />
        {managerOptions.length > 0 ? (
          <FacetFilter
            slot="manager"
            label="Started by"
            selected={filters.managers}
            onToggle={(value) => onToggle('managers', value)}
            onClear={() => onClearFacet('managers')}
            options={managerOptions.map(withCount(counts.managers))}
            searchPlaceholder="Search managers…"
          />
        ) : null}
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <span className="text-meta font-medium text-soft-foreground">Group by</span>
        {/* Pressing the pressed one releases it — see `toggleGroupBy`, which is why there is
            no "None" button to hunt for. */}
        <SegmentedControl
          slot="group-by"
          label="Group tasks by"
          value={groupBy}
          options={GROUP_BY_OPTIONS}
          onChange={(picked) => onGroupByChange(toggleGroupBy(groupBy, picked))}
        />
        {/* Same labelled-segmented grammar as Group by beside it. */}
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <span className="text-meta font-medium text-soft-foreground">Sort by</span>
        <Segmented
          slot="sort-by"
          label="Sort tasks by"
          value={sortBy}
          options={SORT_OPTIONS}
          onChange={onSortByChange}
        />
        {canReset({ filters, groupBy }) ? (
          <button
            type="button"
            data-action="clear-filters"
            onClick={onClearAll}
            className="ml-auto inline-flex h-7 items-center gap-1 rounded-full px-2 text-label font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <XIcon className="size-3" aria-hidden="true" />
            Clear
            {` (${resetCount({ filters, groupBy })})`}
          </button>
        ) : null}
      </div>

      {tags.length > 0 ? (
        <div data-slot="tag-filters" className="flex flex-wrap items-center gap-1.5">
          <span className="text-meta font-medium text-soft-foreground">Project tags</span>
          {tags.map((tag) => (
            <ToggleChip
              key={tag}
              slot="tag-filter"
              tone="tag"
              label={tag}
              count={counts.tags.get(tag) ?? 0}
              selected={filters.tags.some((picked) => picked.toLowerCase() === tag.toLowerCase())}
              onToggle={() => onToggle('tags', tag)}
            />
          ))}
          {/* Last, and named as the leftovers it is: "which repos still need labelling?" is a
              real question, and it is the one this chip answers. */}
          <ToggleChip
            slot="tag-filter"
            label="Untagged"
            count={counts.tags.get(UNTAGGED) ?? 0}
            selected={filters.tags.includes(UNTAGGED)}
            onToggle={() => onToggle('tags', UNTAGGED)}
          />
        </div>
      ) : (
        // Not silence: a workspace with no tags anywhere is the ONE state where the feature is
        // invisible, and the sentence that fixes it is one line long — with the door in it,
        // since the pane that fixes it is two clicks away and outside this page.
        <p data-slot="no-tags-hint" className="text-meta text-soft-foreground">
          Tag connected repositories in{' '}
          <Link to="/settings/global/projects" className="font-medium text-violet hover:underline">
            Settings → Projects
          </Link>{' '}
          to group their tasks together here.
        </p>
      )}
      {taskTagGroups.length > 0 ? (
        <div data-slot="task-tag-filters" className="flex flex-wrap items-center gap-1.5">
          <span className="text-meta font-medium text-soft-foreground">Task tags</span>
          {taskTagGroups.map((group) => (
            <ToggleChip
              key={group.key}
              slot="task-tag-filter"
              label={group.name}
              icon={<span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', tagSwatchClass(group.color))} />}
              count={counts.taskTags.get(group.key) ?? 0}
              selected={filters.taskTags.includes(group.key)}
              onToggle={() => onToggle('taskTags', group.key)}
            />
          ))}
          <ToggleChip
            slot="task-tag-filter"
            label="No tag"
            count={counts.taskTags.get(NO_TASK_TAG) ?? 0}
            selected={filters.taskTags.includes(NO_TASK_TAG)}
            onToggle={() => onToggle('taskTags', NO_TASK_TAG)}
          />
        </div>
      ) : null}
    </div>
  )
}

/**
 * Who dispatched this row's task, when the wire says (spec `.ai/specs/2026-09-10-dispatch.md`).
 *
 * Read through a cast because `RunIndexEntry` — the deliberately SLIM cross-project row — does
 * not carry `dispatch` today, so this page currently nests nothing and every row is a root, which
 * is the honest rendering of a wire that does not say otherwise. The read is here rather than
 * absent so that the day the index grows the field, this list nests exactly like the per-project
 * table without a second nesting rule being written for it.
 */
const dispatchOf = (run: RunIndexEntry): TaskTreeInput['dispatch'] =>
  (run as { dispatch?: TaskTreeInput['dispatch'] }).dispatch

/** The rows. One table per group, so a group heading owns its own header row rather than
 *  floating above a shared one that would scroll away from it. */
function TaskTable({
  tasks,
  sortBy,
  isSubtasksExpanded,
  onToggleSubtasks,
  showProject,
  onArchive,
  onSetRead,
  busy,
  showCost,
}: {
  tasks: readonly GlobalTask[]
  /** Picks the time column's heading and timestamp, so it always reads in row order. */
  sortBy: SortBy
  /** The page-level accordion (#1110): whether a parent's dispatched rows are unfolded. */
  isSubtasksExpanded: (id: string) => boolean
  onToggleSubtasks: (id: string) => void
  showProject: boolean
  onArchive: (task: GlobalTask, archived: boolean) => void
  onSetRead: (task: GlobalTask, read: boolean) => void
  busy: boolean
  showCost: boolean
}) {
  // Dispatched children nest under the task that ordered them, in that task's own place in the
  // ordering. Per TABLE, which is per group: a child grouped away from its parent (a different
  // tag, a different project) stands on its own rather than being filed where nobody is looking
  // for it.
  const rows = React.useMemo(
    () =>
      taskTreeRows(
        tasks.map((task) => ({
          id: task.run.id,
          dispatch: dispatchOf(task.run),
          task,
        })),
        isSubtasksExpanded,
      ),
    [tasks, isSubtasksExpanded],
  )
  const tableWindow = useWindowedRows<HTMLTableSectionElement>(rows.length)
  const headers = [
    <Th key="status" className="w-[104px]">Status</Th>,
    <Th key="task">Task</Th>,
    showProject ? <Th key="project" className="w-[124px]">Project</Th> : null,
    <Th key="tags" className="hidden w-[120px] xl:table-cell">Tags</Th>,
    <Th key="ref" className="w-[84px]">Ref</Th>,
    <Th key="workflow" className="hidden w-[108px] xl:table-cell">Workflow</Th>,
    showCost ? <Th key="cost" className="hidden w-[64px] text-right lg:table-cell">Cost</Th> : null,
    <Th key="cpu" className="hidden w-[56px] text-right xl:table-cell">CPU</Th>,
    <Th key="mem" className="hidden w-[84px] text-right xl:table-cell">Mem</Th>,
    <Th key="age" className="w-[72px] text-right">{sortTimeLabel(sortBy)}</Th>,
    <Th key="actions" className="w-[64px] text-right">
      <span className="sr-only">Actions</span>
    </Th>,
  ].filter((header) => header !== null)
  const columnCount = headers.length
  return (
    <div
      data-slot="global-tasks-table"
      className="overflow-x-auto rounded-lg border border-border bg-card shadow-xs"
    >
      <TooltipProvider>
        <table className="w-full border-collapse" aria-rowcount={tableWindow.ariaRowCount}>
          <thead>
            {/* Every other column is pinned as narrow as its content allows, because Task is the
                only one with NO width and therefore the only one that grows on what they give
                up. A cross-project list is scanned by title; everything else is the answer to a
                question you ask about a row you already found. */}
            <tr aria-rowindex={tableWindow.windowed ? 1 : undefined}>{headers}</tr>
          </thead>
          <tbody ref={tableWindow.anchorRef} className="[&>tr:last-child>td]:border-b-0">
            <RowSpacer height={tableWindow.padTop} colSpan={columnCount} />
            {rows.slice(tableWindow.start, tableWindow.end).map((node, index) => (
              <TaskRow
                key={`${node.run.task.run.projectId}/${node.run.task.run.id}`}
                ariaRowIndex={tableWindow.ariaRowIndex(tableWindow.start + index)}
                task={node.run.task}
                depth={node.depth}
                childCount={node.childCount}
                subtasksExpanded={isSubtasksExpanded(node.run.id)}
                onToggleSubtasks={onToggleSubtasks}
                sortBy={sortBy}
                showProject={showProject}
                onArchive={onArchive}
                onSetRead={onSetRead}
                busy={busy}
                showCost={showCost}
              />
            ))}
            <RowSpacer height={tableWindow.padBottom} colSpan={columnCount} />
          </tbody>
        </table>
      </TooltipProvider>
    </div>
  )
}

function Th({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <th
      scope="col"
      className={cn(
        'h-[38px] border-b border-border px-2.5 text-left eyebrow whitespace-nowrap text-soft-foreground first:pl-4 last:pr-4',
        className,
      )}
    >
      {children}
    </th>
  )
}

const TD_BASE = 'h-11 border-b border-border px-2.5 whitespace-nowrap first:pl-4 last:pr-4'

/**
 * The status grammar (redesign 2026-11, Proposal 7) — the per-project table's rule, applied to
 * the cross-project row: a word only where the state is still open. A finished, cancelled,
 * idle-closed or archived row shows its mark and no pill; the mark keeps the state's colour (green
 * done, grey cancelled, orange idle — owner review, 2026-11-12), the news is elsewhere.
 */
function isQuietStatus(run: RunIndexEntry): boolean {
  return run.archived || run.status === 'done' || run.status === 'cancelled' || isIdleClosed(run)
}

/** One canonical dot rule across both views; the Archived view also prints the word. */
function QuietStatus({ run, archived }: { run: RunIndexEntry; archived: boolean }) {
  return (
    // `px-2.5` is the pill's own padding, so the mark sits on one vertical line down the column.
    <span data-slot="status-quiet" className="inline-flex h-5 items-center px-2.5">
      <TaskStateDot run={run} showLabel={archived} />
    </span>
  )
}

/**
 * One cross-project run.
 *
 * The title is a real `<Link>` — a plain router one, explicitly scoped with `scopeTo`: this page
 * renders outside every `/p/:projectId`, so the scope-aware `Link` would have no project to
 * prefix with, and each row points at a DIFFERENT project anyway.
 */
interface TaskRowProps {
  ariaRowIndex?: number
  task: GlobalTask
  /** Nesting level under the task that dispatched this one; 0 for a top-level row. */
  depth: number
  /** How many tasks THIS one dispatched — the row's "N subtasks" note. */
  childCount: number
  /** Whether this row's dispatched children are unfolded beneath it (#1110). */
  subtasksExpanded: boolean
  onToggleSubtasks: (id: string) => void
  sortBy: SortBy
  showProject: boolean
  onArchive: (task: GlobalTask, archived: boolean) => void
  onSetRead: (task: GlobalTask, read: boolean) => void
  busy: boolean
  showCost: boolean
}

const TaskRow = React.memo(function TaskRow({
  ariaRowIndex,
  task,
  depth,
  childCount,
  subtasksExpanded,
  onToggleSubtasks,
  sortBy,
  showProject,
  onArchive,
  onSetRead,
  busy,
  showCost,
}: TaskRowProps) {
  const { run } = task
  const state = taskState(run)
  const to = scopeTo(run.projectId, `/tasks/${run.id}`)
  const linkState = React.useContext(RowLinkStateContext)
  const unread = isUnread(run)
  const readDone = isReadDoneItem(run)
  // The SAME rule every other surface applies (#407, #526) — the index carries the six inputs
  // rather than a pre-resolved chip precisely so this is one function, not two. Plural here
  // because a task genuinely has several: opened on an issue, about one PR, having created
  // another. The surfaces with one slot take the first; this one has room for the truth.
  //
  // The project's own repo root is what makes a reference known only by NUMBER clickable. A
  // project-scoped view can use the one repo it is standing in; this page has a different repo
  // per row, which is why the registry entry carries `repoUrl`.
  const references = taskReferences(run, task.project?.repoUrl)
  const subtasks = subtaskLabel(childCount)
  // The SAME live/peak rule the per-project table applies. The live sample rides the index row
  // itself (`run.usage`, attached server-side per poll) rather than the run event stream, which
  // is project-scoped and so cannot reach forty projects at once.
  const usage = usageCells(run, run.usage)
  const statusId = React.useId()
  const quiet = isQuietStatus(run)

  return (
    <tr
      data-slot="global-task-row"
      data-run-id={run.id}
      aria-rowindex={ariaRowIndex}
      data-project={run.projectId}
      data-depth={depth}
      className="group/row hover:bg-muted"
    >
      <td className={TD_BASE}>
        {quiet ? (
          <QuietStatus run={run} archived={Boolean(run.archived)} />
        ) : (
          <Pill leading={<TaskStateDot state={state} decorative />}>
            {taskStateMeta(state).label}
          </Pill>
        )}
      </td>
      {/* The one column with no fixed width, so every pixel the others give up lands here — and
          dropping Branch gave up 140 of them. A cross-project list is read by TITLE. */}
      <td className={cn(TD_BASE, 'min-w-[320px] max-w-0')}>
        {/* Inline padding, not a class: depth is unbounded, and Tailwind cannot generate a class
            per level. 14px a level — the same step the per-project table and the sidebar use. */}
        <span
          className="flex min-w-0 items-center gap-1.5"
          style={depth > 0 ? { paddingLeft: `${depth * 14}px` } : undefined}
        >
          {depth > 0 ? (
            <span
              aria-hidden="true"
              data-slot="subtask-tick"
              className="shrink-0 font-mono text-meta leading-none text-soft-foreground"
            >
              &#9492;
            </span>
          ) : null}
          <Link
            to={to}
            state={linkState}
            title={titleWithModel(runTitle(run), run)}
            aria-describedby={quiet ? statusId : undefined}
            className={cn(
              'min-w-0 truncate text-ui',
              unread

                ? 'font-semibold text-foreground'
                : readDone
                  ? 'font-medium text-muted-foreground'
                  : 'font-medium',
            )}
          >
            {runTitle(run)}
            {quiet ? <TaskStateDescription id={statusId} state={state} /> : null}
            {unread ? <UnreadMarker /> : null}
          </Link>
          {/* What a DISPATCHED row is for — `review` or `implement`. Null on every root. */}
          {dispatchKindLabel(run) ? (
            <span
              data-slot="dispatch-kind"
              className="shrink-0 rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground"
            >
              {dispatchKindLabel(run)}
            </span>
          ) : null}
          {/* The dispatched children are the indented rows underneath — counted, and since
              #1110 folded behind this handle until it is clicked open. */}
          {subtasks ? (
            <SubtaskToggle
              label={subtasks}
              expanded={subtasksExpanded}
              onToggle={() => onToggleSubtasks(run.id)}
            />
          ) : null}
        </span>
      </td>
      {showProject ? (
        <td className={cn(TD_BASE, 'text-label text-muted-foreground')}>
          <Link to={scopeTo(run.projectId, '/')} className="truncate hover:text-foreground">
            {task.projectName}
          </Link>
        </td>
      ) : null}
      <td className={cn(TD_BASE, 'hidden xl:table-cell')}>
        {task.tags.length > 0 ? (
          <span className="flex flex-wrap items-center gap-1">
            {task.tags.map((tag) => (
              <TagChip key={tag} tag={tag} />
            ))}
          </span>
        ) : (
          <Dash />
        )}
      </td>
      <td className={TD_BASE}>
        {references.length > 0 ? (
          <ReferenceChips references={references} run={run} />
        ) : (
          <Dash />
        )}
      </td>
      <td className={cn(TD_BASE, 'hidden text-label text-muted-foreground xl:table-cell')}>
        {run.workflow}
      </td>
      {showCost ? (
        <td
          title={runModelLine(run)}
          className={cn(
            TD_BASE,
            'hidden text-right font-mono text-xs text-muted-foreground tabular-nums lg:table-cell',
          )}
        >
          {formatCost(run.costUsd) || <Dash />}
        </td>
      ) : null}
      <UsageTd column="cpu" cell={usage.cpu} />
      <UsageTd column="memory" cell={usage.mem} />
      <td className={cn(TD_BASE, 'text-right text-label text-muted-foreground tabular-nums')}>
        <RelativeAge at={sortTimestamp(run, sortBy)} />
      </td>
      {/* Row actions show on hover or focus, never as a column of icons (the per-project table's
          `row-controls`). Always in the DOM, so the keyboard reaches them — focus reveals. */}
      <td className={cn(TD_BASE, 'text-right')}>
        <span
          data-slot="row-controls"
          className="inline-flex items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 no-hover:opacity-100"
        >
          <ReadToggle task={task} busy={busy} onSetRead={onSetRead} />
          <ArchiveToggle task={task} busy={busy} onArchive={onArchive} />
        </span>
      </td>
    </tr>
  )
}, sameTaskRow)

/**
 * `toGlobalTasks` wraps every index row in a fresh object on each index refetch, so identity of
 * the wrapper says nothing. The parts it wraps keep their identity through the query cache's
 * structural sharing, and those are what a row renders from.
 */
function sameTaskRow(previous: TaskRowProps, next: TaskRowProps): boolean {
  const { task: a, ...restA } = previous
  const { task: b, ...restB } = next
  if (a.run !== b.run || a.project !== b.project || a.projectName !== b.projectName || a.tags !== b.tags) return false
  return (Object.keys(restA) as Array<keyof typeof restA>).every((key) => restA[key] === restB[key])
}

/**
 * Mark one row read or unread — an open eye to stamp the receipt, a closed one to take it back.
 *
 * Offered only where a read state EXISTS: `canBeUnread` is the same decider behind the unread
 * weight itself, so the button appears on exactly the rows that can be unread — finished, not archived,
 * not a task merely waiting out a usage limit. A running task has nothing to have read yet, and a
 * button that did nothing would say otherwise.
 *
 * The icon shows the ACTION, not the state: unread rows offer the open eye ("mark read"), read
 * ones the closed eye ("mark unread"). The state is already visible a few columns left, as the
 * title's weight.
 */
function ReadToggle({
  task,
  busy,
  onSetRead,
}: {
  task: GlobalTask
  busy: boolean
  onSetRead: (task: GlobalTask, read: boolean) => void
}) {
  if (!canBeUnread(task.run)) return null
  const unread = isUnread(task.run)
  const title = runTitle(task.run)
  const label = unread ? `Mark ${title} read` : `Mark ${title} unread`
  const Icon = unread ? EyeIcon : EyeOffIcon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-action={unread ? 'mark-read' : 'mark-unread'}
          aria-label={label}
          disabled={busy}
          onClick={() => onSetRead(task, unread)}
          className={cn(
            'inline-flex size-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-wait disabled:opacity-50',
            unread ? 'text-violet' : 'text-soft-foreground',
          )}
        >
          <Icon className="size-3.5" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{unread ? 'Mark read' : 'Mark unread'}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Archive / restore one row, without leaving the page.
 *
 * Per-row rather than the per-project table's count-gated "Archive finished" broom: a sweep that
 * crossed project boundaries would be one click firing N writes into N repos, and "finished" is a
 * judgement each project's own page is better placed to make. One row, one deliberate click.
 *
 * The button only exists for a run that is actually FINISHED (or already archived). Archiving
 * something still running would be answered by the server anyway, but offering it invites the
 * question of whether it also cancels — which it does not.
 */
function ArchiveToggle({
  task,
  busy,
  onArchive,
}: {
  task: GlobalTask
  busy: boolean
  onArchive: (task: GlobalTask, archived: boolean) => void
}) {
  const archived = task.run.archived
  if (!archived && !ARCHIVABLE_STATUSES.has(task.run.status)) return null
  const label = archived
    ? `Restore ${runTitle(task.run)} to the active list`
    : `Archive ${runTitle(task.run)}`
  const Icon = archived ? ArchiveRestoreIcon : ArchiveIcon
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-action={archived ? 'unarchive-run' : 'archive-run'}
          aria-label={label}
          disabled={busy}
          onClick={() => onArchive(task, !archived)}
          className="inline-flex size-7 items-center justify-center rounded-md text-soft-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-wait disabled:opacity-50"
        >
          <Icon className="size-3.5" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{archived ? 'Restore' : 'Archive and free its worktree (branch kept)'}</TooltipContent>
    </Tooltip>
  )
}

/**
 * A task's tracker references — all of them.
 *
 * Bounded rather than unbounded: `taskReferences` reads only real fields (never the transcript
 * candidate lists, see #526) so three is already a lot, but a table cell must not be able to
 * grow without limit on one odd record. Past the cap the rest collapse into a `+N` that NAMES
 * them in its tooltip, so nothing becomes invisible — it only stops taking vertical space.
 */
function ReferenceChips({
  references,
  run,
}: {
  references: readonly TaskReference[]
  run: RunIndexEntry
}) {
  const shown = references.slice(0, MAX_VISIBLE_REFERENCES)
  const hidden = references.length - shown.length
  const title = runTitle(run)
  return (
    // `flex-nowrap` and `shrink-0`, both load-bearing: wrapping put the chips on two lines AND
    // broke `Issue #5119` across its own fixed-height pill, so the text sat outside the border.
    // A reference is one atom — it either fits on the row or it moves into the `+N` popover.
    <span className="flex flex-nowrap items-center gap-1">
      {shown.map((reference) => (
        <ReferenceChip
          key={`${reference.kind}#${reference.number}`}
          reference={reference}
          taskTitle={title}
          // Named per chip HERE and nowhere else: this page's rows come from different projects,
          // and two of them may each have a #42.
          projectId={run.projectId}
          // Same panel, same button, same prompt as the task's own page. The run record it needs
          // is fetched by the action itself, and only once the panel is open — this page's index
          // row is deliberately too slim to answer whether the task can be reopened.
          conflictAction={
            <ResolveConflictsForRun
              projectId={run.projectId}
              runId={run.id}
              prNumber={reference.number}
            />
          }
          className="shrink-0"
        />
      ))}
      {hidden > 0 ? (
        <ReferenceOverflow
          references={references}
          taskTitle={title}
          hidden={hidden}
          projectId={run.projectId}
        />
      ) : null}
    </span>
  )
}

/**
 * A project's tag, in a table cell.
 *
 * Deliberately QUIET — muted, like the branch chip beside it. Tags repeat on every row of a
 * project, so painting them in the accent turned a whole column into the loudest thing on the
 * page while saying the least: they are context for the row, not its status. The violet is spent
 * where it earns attention instead — the status dot, the reference chips, and a tag chip in the
 * FILTER bar, where being selected is a state worth seeing.
 */
export function TagChip({ tag, className }: { tag: string; className?: string }) {
  return (
    <span
      data-slot="project-tag"
      className={cn(
        'inline-flex max-w-full items-center truncate rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground',
        className,
      )}
    >
      {tag}
    </span>
  )
}

/**
 * One CPU or Mem cell — the per-project table's exact grammar, so the two read alike: a LIVE
 * sample is emphasized, a finished run's persisted peak is dimmed and says so, and anything
 * else is an honest em dash rather than an invented zero.
 */
function UsageTd({ column, cell }: { column: 'cpu' | 'memory'; cell: UsageCell }) {
  return (
    <td
      data-usage={column === 'memory' ? 'mem' : column}
      data-usage-kind={cell.kind}
      title={cell.title}
      className={cn(
        TD_BASE,
        'hidden text-right font-mono tabular-nums xl:table-cell',
        cell.kind === 'live' && 'bg-violet/5 text-xs font-medium text-foreground',
        cell.kind === 'peak' && 'text-meta text-soft-foreground',
        cell.kind === 'none' && 'text-label text-soft-foreground',
      )}
    >
      {cell.text || '—'}
    </td>
  )
}

/** An honest absence — tertiary, so `text-soft-foreground` is right here. */
function Dash() {
  return <span className="text-label text-soft-foreground">—</span>
}

/** What an empty global list honestly means, given how it got empty. */
function GlobalTasksEmptyState({
  view,
  filtered,
  origin = 'all',
  hiddenByOrigin = false,
  onShowAll = () => undefined,
}: {
  view: ListView
  filtered: boolean
  origin?: TaskOrigin
  /** The origin split is what emptied this view: switching to All would show rows. */
  hiddenByOrigin?: boolean
  onShowAll?: () => void
}) {
  if (hiddenByOrigin) {
    return (
      <div data-slot="global-tasks-empty" data-empty-kind="origin-hidden">
        <CenteredState
          heading="h2"
          icon={<LayersIcon />}
          tone="neutral"
          title={origin === 'regular' ? 'No regular tasks here' : 'No automation tasks here'}
          subtitle={
            origin === 'regular'
              ? 'Tasks started by automations are hidden.'
              : 'Only tasks started by automations are shown.'
          }
          actions={
            <Button type="button" variant="outline" onClick={onShowAll}>
              Show all tasks
            </Button>
          }
        />
      </div>
    )
  }
  if (filtered) {
    return (
      <CenteredState
        heading="h2"
        icon={<SearchXIcon />}
        tone="neutral"
        title="No matching tasks"
        subtitle="No task in any project matches these filters."
      />
    )
  }
  return view === 'archived' ? (
    <CenteredState
      heading="h2"
      icon={<ArchiveIcon />}
      tone="neutral"
      title="Nothing archived yet"
      subtitle="Finished tasks you archive land here, from every project."
    />
  ) : (
    <CenteredState
      heading="h2"
      icon={<ListChecksIcon />}
      tone="neutral"
      title="No tasks yet"
      subtitle="Start a task in any project and it shows up here."
    />
  )
}
