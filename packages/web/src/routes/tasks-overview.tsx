import { ScheduledTasks } from '@/components/scheduled-tasks'
import { useScheduledTasksGate } from '@/lib/scheduled-tasks-gate'
import { useHasSendingMessage } from '@/routes/task-thread/pending-messages'
import { runModelLine, titleWithModel } from '@/lib/actual-model'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArchiveIcon,
  CheckCheckIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  Clock3Icon,
  CoinsIcon,
  Columns3Icon,
  CpuIcon,
  DollarSignIcon,
  FileDiffIcon,
  GaugeIcon,
  InfoIcon,
  GitBranchIcon,
  ListChecksIcon,
  LinkIcon,
  LoaderCircleIcon,
  MemoryStickIcon,
  PencilIcon,
  PlusIcon,
  ScaleIcon,
  SearchIcon,
  SearchXIcon,
  WorkflowIcon,
  XIcon,
} from 'lucide-react'
import * as React from 'react'
import { useLocation, useNavigate as useRouterNavigate } from 'react-router'
import { Virtualizer } from 'virtua'
import { Link, useNavigate } from '@/lib/project-router'

import { archiveFinished, archiveProjectRun, markAllRunsSeen, patchRun, setProjectRunRead } from '@/api/client'
import { useRunUsage } from '@/api/global-events'
import { CacheStatusChip } from '@/components/cache-status'
import { isCezarShell } from '@/lib/phone-app'
import { usePlanUsageConsumers } from '@/api/plan-usage'
import { queryKeys, useConfig, useHealth, usePinRun, useProjectRepoBase, useReferenceProjectId, useRepo, useRuns, workspaceQueryKeys, writePatchedRunToCaches } from '@/api/queries'
import type { PlanUsageConsumerWindow, RunRecord } from '@open-mercato/cezar-api-client'
import { queryScope, RUN_TAGS_MAX } from '@open-mercato/cezar-api-client'
import { TaskQuickActions, TaskSelectionCheckbox, TasksSelectionToolbar, useTasksOverviewSelection, type TasksOverviewActionHandler } from './tasks-overview-actions'
import { planLimitCell, planWindowsByRun, PlanLimitCellView } from './tasks-plan-limit'
import { CenteredState } from '@/components/centered-state'
import { FirstRun } from '@/components/first-run'
import { DiffStatLabel } from '@/components/diff-stat'
import { DirectionalUsage } from '@/components/directional-usage'
import { TitleEditInput, useTitleEditor } from '@/components/editable-title'
import { FacetFilter } from '@/components/facet-filter'
import { useOptionalTaskTags } from '@/api/task-tags'
import { RunTagChips } from '@/components/run-tags'
import { NO_TASK_TAG, resolveRunTags, type ResolvedRunTag } from '@/lib/task-tags'
import { useListView } from '@/components/list-view'
import { Pill } from '@/components/pill'
import { PinToggle } from '@/components/pin-toggle'
import { TaskReferenceChip } from '@/components/reference-conflict-action'
import { RepoBaseContext } from '@/components/task-quick-list'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { Segmented } from '@/components/segmented'
import { TaskStateDescription, TaskStateDot, TaskStateLegendButton } from '@/components/task-state-dot'
import { SubtaskToggle } from '@/components/subtask-toggle'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toaster'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { UnreadMarker } from '@/components/unread-marker'
import { isIdleClosed } from '@/lib/attention'
import { taskState, taskStateMeta } from '@/lib/task-state'
import { isReadDoneItem, isUnread, unreadDoneCount } from '@/lib/read-state'
import {
  CONTROLS_COLUMN_WIDTH_PX,
  FOLDED_COLUMN_WIDTH_PX,
  isColumnExpanded,
  normalizeExpandedColumns,
  tableMinWidth,
  taskColumnsForCapabilities,
  type NormalizedExpandedColumns,
  type TaskColumnDefinition,
  type TaskColumnIcon,
  type TaskColumnId,
} from '@/lib/task-columns'
import {
  activeTaskFacetCount,
  automationIndex,
  distinctValues,
  filterTaskTable,
  NO_TASK_FILTERS,
  originCounts,
  taskFacetCounts,
  type TaskFacetId,
  type TaskTableFilters,
} from '@/lib/task-filters'
import {
  SORT_OPTIONS,
  listCounts,
  queuePositions,
  runTitle,
  sortRuns,
  sortTableRuns,
  sortTimeLabel,
  sortTimestamp,
  taskSections,
  type ListView,
  type SortBy,
} from '@/lib/task-groups'
import {
  TASK_ORIGIN_OPTIONS,
  automationFacetLabel,
  recordedAutomationNames,
  useTaskOrigin,
  type TaskOrigin,
} from '@/lib/task-origin'
import { dispatchKindLabel, subtaskLabel, taskTreeRows } from '@/lib/task-tree'
import {
  compareGroups,
  filterRuns,
  finishedRunCount,
  formatCost,
  scheduledResume,
  taskCellMinWidth,
  taskReference,
  taskReferences,
  usageCells,
  workflowLabel,
  type UsageCell,
} from '@/lib/tasks-table'
import { usageMetricVisibility } from '@/lib/token-metrics'
import { useTaskTableColumns } from '@/lib/use-task-table-columns'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { RowSpacer, WINDOWED_ROWS_THRESHOLD, useWindowedRows } from '@/lib/use-windowed-rows'
import { cn } from '@/lib/utils'
import { useAutomationsGate, useAutomationsQuery } from '@/routes/automations/use-automations'

const NO_RUNS: RunRecord[] = []
const NO_PLAN_WINDOWS: PlanUsageConsumerWindow[] = []
const DEFAULT_EXPANDED_COLUMNS = normalizeExpandedColumns(undefined)
const noToggle = (): void => undefined
const AGE_TICK_MS = 30_000

/**
 * The Tasks overview — the table that IS the home at `/` (spec, "Task list & table", per PR
 * #392: the Tasks nav always lands here, there is no list/table presentation toggle, and the
 * Active/Archived tabs in this header are the *same state* as the sidebar quick-list's tabs).
 *
 * Presentational: sorting, search, queue numbers, usage-cell decisions and the compare strip
 * all come from the pure modules (`lib/task-groups.ts`, `lib/tasks-table.ts`,
 * `lib/attention.ts`). What lives here is markup, the router, and the local search text.
 *
 * Below `md` the table becomes a stacked card list plus a New-task FAB — same rows, same order,
 * same data, only the framing changes (mockup `tasks-home.html`, mobile section).
 */
export function TasksOverview({
  runs,
  view,
  onViewChange,
  onArchiveFinished,
  onMarkAllRead,
  onRename,
  onTogglePin,
  onTaskAction,
  now,
  showTokens = true,
  showCost = true,
  expandedColumns = DEFAULT_EXPANDED_COLUMNS,
  onToggleColumn = noToggle,
  columnsPending = false,
  origin = 'all',
  onOriginChange = () => undefined,
  automationNames,
  gitRepo = true,
  scheduledTasks,
  hasScheduledTasks = !!scheduledTasks,
  firstRun,
  initialQuery = '',
  initialStatuses,
  cacheStatus,
  managersAvailable = false,
  planUsage,
  defaultRunner,
}: {
  /** Plan-limit consumers (one query for the list); undefined until it answers or while folded. */
  planUsage?: PlanUsageConsumerWindow[]
  /** The project's default runner, for rows that did not pick one ("not reported" vs "not measured yet"). */
  defaultRunner?: string
  /** Manager owns task creation on mobile/app navigation when available. */
  managersAvailable?: boolean
  /** Undefined while `/api/runs` has not answered: the header renders, the body stays empty —
   *  an empty state before we know there are no runs would be a lie. */
  runs: RunRecord[] | undefined
  /** The search Now hands over (`/tasks?q=`); the box stays session-local after that. */
  initialQuery?: string
  /** The Status facet a link pre-selects (`/tasks?status=running`, the bottom bar's quick actions). */
  initialStatuses?: readonly string[]
  scheduledTasks?: React.ReactNode
  hasScheduledTasks?: boolean
  /** First-run onboarding (spec 2026-10-26-first-run-onboarding): replaces the plain
   *  "No tasks yet" state when the route supplies it. Absent, the old state renders. */
  firstRun?: React.ReactNode
  /** Says the rows are the saved copy while they refresh (query-persist.ts). */
  cacheStatus?: React.ReactNode
  view: ListView
  onViewChange: (view: ListView) => void
  onArchiveFinished: () => void
  /** "Mark all read" (#unread-done-items) — stamps every unread finished run. */
  onMarkAllRead: () => void
  /** Inline rename from the table's Task cell (spec step 15) — the route wires this to
   *  `PATCH /api/runs/:id`, the same flow as the run header's pencil. */
  onRename: (id: string, title: string) => void
  /** Pin/unpin one task (#935). Pinned rows sort to the top of the table — `sortRuns` does that
   *  for every surface at once — so the row's own control is also the only thing on this page
   *  that explains why one is up there. */
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  onTaskAction?: TasksOverviewActionHandler
  /** Injected so the ages are not racing the clock in tests. */
  now?: number
  /** Presentation capability; defaults visible for older health responses and direct renders. */
  showTokens?: boolean
  showCost?: boolean
  /** Whether this project is a git repository. In-place runs of a non-git project never get a
   *  branch, so the forking skeleton must not wait for one (review finding on
   *  spec 2026-10-11-branch-naming-instructions). Defaults to true for direct renders. */
  gitRepo?: boolean
  /** Workspace-global desktop column choices; absent ids use registry defaults. */
  expandedColumns?: NormalizedExpandedColumns
  onToggleColumn?: (id: TaskColumnId) => void
  /** Prevent a shallow write before the authoritative workspace state can preserve siblings. */
  columnsPending?: boolean
  /** Who started the rows shown: a person, an automation, or either. The route passes the
   *  remembered choice (`useTaskOrigin`, Regular by default); a direct render shows everything. */
  origin?: TaskOrigin
  onOriginChange?: (origin: TaskOrigin) => void
  /** Automation id → name, for the Automation facet. An id it does not know (a deleted
   *  automation, or automations off) is shown as itself. */
  automationNames?: ReadonlyMap<string, string>
}) {
  const [query, setQuery] = React.useState(initialQuery)
  // The subtask accordion (#1110): ids of the parents whose dispatched rows are unfolded.
  // Empty on arrival — collapsed is the default, and the chip on the parent row is the handle.
  // Session-local on purpose: "collapsed by default" is the contract, so a fresh visit folds
  // everything back.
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
  // The facets are session-local, like the search text; only the origin is remembered.
  const [filters, setFilters] = React.useState<TaskTableFilters>(() =>
    initialStatuses?.length ? { ...NO_TASK_FILTERS, statuses: [...initialStatuses] } : NO_TASK_FILTERS)
  // Session-local like the facets; Recent on every fresh visit.
  const [sortBy, setSortBy] = React.useState<SortBy>('recent')
  const all = runs ?? NO_RUNS
  const viewHasRuns = React.useMemo(() => all.some((run) => (view === 'archived') === run.archived), [all, view])
  const automations = React.useMemo(() => automationIndex(all), [all])
  const tagRegistry = useOptionalTaskTags()
  const hiddenTags = React.useMemo(() => new Set(tagRegistry?.deletedIds ?? []), [tagRegistry])
  // Origin and facets narrow BEFORE everything else, so the tab counts, the queue-free rows and
  // the compare strips all describe the same list the table shows.
  const narrowed = React.useMemo(
    () => filterTaskTable(all, origin, filters, automations, hiddenTags),
    [all, origin, filters, automations, hiddenTags],
  )
  const counts = React.useMemo(() => listCounts(narrowed), [narrowed])
  const planByRun = React.useMemo(() => (planUsage ? planWindowsByRun(planUsage) : undefined), [planUsage])
  const matching = React.useMemo(() => filterRuns(narrowed, query), [narrowed, query])
  const visible = React.useMemo(() => sortTableRuns(matching, view, sortBy), [matching, view, sortBy])
  // A live search overrides the fold wholesale: `filterRuns` keeps a child whose parent also
  // matched NESTED under it, and a match the accordion then hid would read as a search miss.
  const searching = query.trim() !== ''
  const isSubtasksExpanded = React.useCallback(
    (id: string) => searching || expandedSubtasks.has(id),
    [searching, expandedSubtasks],
  )
  // Dispatched children nest under the task that ordered them, in that task's own place in the
  // sort above (spec `.ai/specs/2026-09-10-dispatch.md`). One derivation, both layouts: the table
  // and the cards are the same rows at two widths, and a tree that disagreed between them would
  // be two trees — which is also why the accordion state feeds the derivation here rather than
  // either layout hiding rows on its own.
  // Pinned rows get their own section (#935), divided by a header row rather than a second table
  // so the columns stay one set. Each section builds its own tree — the sidebar's per-bucket rule:
  // a child pinned apart from its parent is a root of its section, not hidden under an unpinned one.
  const sections = React.useMemo(
    () =>
      taskSections(visible, view).map((section) => ({
        ...section,
        rows: taskTreeRows(section.runs, isSubtasksExpanded),
        // Tasks, not rows: a folded parent's subtasks are not on screen, so they are not counted.
        taskCount: taskTreeRows(section.runs, () => false).length,
      })),
    [visible, view, isSubtasksExpanded],
  )
  // Section headers and task rows as one flat list: the table window and the card list both count
  // and slice it, so a header scrolls out of the DOM with the rows around it.
  const items = React.useMemo(
    () =>
      sections.flatMap((section) => [
        ...(section.label ? [{ kind: 'section' as const, section }] : []),
        ...section.rows.map((node) => ({ kind: 'row' as const, node })),
      ]),
    [sections],
  )
  const displayed = React.useMemo(() => sections.flatMap((section) => section.rows.map((node) => node.run)), [sections])
  const selection = useTasksOverviewSelection(displayed, onTaskAction)
  // Selection mode (spec: attention-first cockpit (2026-11-11), Proposal 9): the row controls
  // stay out of the way until a row is hovered or the toolbar's Select is on — or a row is picked.
  const [selecting, setSelecting] = React.useState(false)
  const selectionMode = selecting || selection.ids.size > 0
  // Positions come from the full list, never the filtered one: a search must not renumber the
  // queue the engine is actually going to drain.
  const positions = React.useMemo(() => queuePositions(all), [all])
  const strips = React.useMemo(() => compareGroups(matching, view), [matching, view])
  const finished = React.useMemo(() => finishedRunCount(all), [all])
  // The time column is headed for what it prints, which follows the sort.
  const columns = React.useMemo(
    () =>
      taskColumnsForCapabilities({ tokens: showTokens, cost: showCost }).map((column) =>
        column.id === 'started' ? { ...column, label: sortTimeLabel(sortBy) } : column,
      ),
    [showTokens, showCost, sortBy],
  )
  const unread = React.useMemo(() => unreadDoneCount(all), [all])
  const tableWindow = useWindowedRows<HTMLTableSectionElement>(items.length)
  // The archived view withholds the pin, the same call `runActionFlags` makes for the thread
  // header (`pin: !run.archived`): `sortRuns` skips the pin comparator there and `bucketOf`
  // answers `Archived` before it ever reads `run.pinned`, so the button would be an action with
  // nowhere to show its result — and one that outlives the view, since un-archiving would then
  // drop the task at the top of the active list by a click that looked like it did nothing.
  const pinToggle = view === 'archived' ? undefined : onTogglePin

  return (
    <LiveNowProvider intervalMs={AGE_TICK_MS} now={now}>
    <div data-route="tasks" className="flex min-h-full flex-col">
      {/* Below `md` the shell's top bar already says "Tasks", so the header shrinks to the
          Active/Archived switch alone — the only way to reach (and restore) archived tasks there. */}
      <header
        data-slot="tasks-header"
        className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-background px-3 md:h-14 md:px-5"
      >
        <div className="flex items-center gap-1">
          <h1 className="hidden text-base font-semibold md:block">Tasks</h1>
          <TaskStateLegendButton />
        </div>
        {cacheStatus}
        <div className="inline-flex gap-0.5 rounded-md bg-muted p-[3px]">
          <OverviewTab view="active" current={view} onSelect={onViewChange} count={counts.active}>
            Active
          </OverviewTab>
          <OverviewTab view="archived" current={view} onSelect={onViewChange} count={counts.archived}>
            Archived
          </OverviewTab>
        </div>
        <div className="flex-1" />
        {/* Count-gated, like the broom beside it: offered only while there is unread history to
            clear (#unread-done-items). Archived runs are never unread, so this only ever lights
            on the Active tab in practice — no need to also gate on `view`. */}
        {unread > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-slot="mark-all-read"
            className="hidden md:inline-flex"
            onClick={onMarkAllRead}
          >
            <CheckCheckIcon className="size-3.5" aria-hidden="true" />
            Mark all read
          </Button>
        ) : null}
        {/* Only when there is something to sweep, like the legacy header's count-gated broom. */}
        {view === 'active' && finished > 0 ? (
          <IconTooltip label="Archive every finished task and free its worktree (branches kept; Continue restores one)">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-slot="archive-finished"
              className="hidden md:inline-flex"
              onClick={onArchiveFinished}
            >
              <ArchiveIcon className="size-3.5" aria-hidden="true" />
              Archive finished
            </Button>
          </IconTooltip>
        ) : null}
        <div className="relative hidden w-60 md:block">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-soft-foreground"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}

            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tasks…"
            aria-label="Search tasks"
            className="h-9 w-full rounded-md border border-input bg-card pr-3 pl-8 text-ui text-foreground outline-none placeholder:text-soft-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
        </div>
      </header>
      {scheduledTasks}

      <div className="flex flex-1 flex-col p-3 pb-[calc(90px+env(safe-area-inset-bottom))] md:p-5 md:pb-5">
        {/* No bar over the first-run hero: with nothing in this view to narrow, filters are noise —
            archived history alone must not bring the chrome back over the welcome page. The
            welcome-back card and setup pill live on Now, the landing page, so they show once. */}
        {viewHasRuns ? (
          <TasksFilterBar
            runs={all}
            view={view}
            origin={origin}
            onOriginChange={onOriginChange}
            filters={filters}
            onFiltersChange={setFilters}
            automations={automations}
            automationNames={automationNames}
            hiddenTags={hiddenTags}
            sortBy={sortBy}
            onSortByChange={setSortBy}
            columns={
              <TaskColumnsMenu
                columns={columns}
                expandedColumns={expandedColumns}
                onToggle={onToggleColumn}
                disabled={columnsPending}
              />
            }
          />
        ) : null}
        {onTaskAction ? (
          <TasksSelectionToolbar
            displayed={displayed}
            selection={selection}
            archived={view === 'archived'}
            selecting={selecting}
            onToggleSelecting={() => setSelecting((current) => !current)}
          />
        ) : null}
        {runs === undefined ? null : hasScheduledTasks && all.length === 0 ? <p className="text-sm text-muted-foreground">No tasks have started yet.</p> : visible.length === 0 ? (
          <TasksEmptyState
            managersAvailable={managersAvailable}
            view={view}
            query={query}
            filtered={activeTaskFacetCount(filters) > 0}
            onClearFilters={() => setFilters(NO_TASK_FILTERS)}
            origin={origin}
            hiddenByOrigin={
              origin !== 'all' &&
              filterTaskTable(sortRuns(all, view), 'all', filters, automations, hiddenTags).length > 0
            }
            onShowAll={() => onOriginChange('all')}
            firstRun={firstRun}
          />
        ) : (
          <>
            {/* ≥md: the table. */}
            <div
              data-slot="tasks-table"
              className="hidden overflow-x-auto rounded-lg border border-border bg-card shadow-xs md:block"
            >
              <TooltipProvider>
                {/* Fixed layout: the Task column takes whatever the fixed-width columns leave,
                    so a title stops truncating at thirty characters while Branch, Ref and Mem keep
                    their room (spec: attention-first cockpit (2026-11-11), Finding 1). */}
                {/* A fixed table ignores the Task cell's own floor: below the columns' sum it gave the
                    title 0px (iPad portrait), so the table keeps that floor and scrolls instead. */}
                <table
                  className="w-full table-fixed border-collapse"
                  style={{ minWidth: `${tableMinWidth(columns, expandedColumns, Boolean(onTaskAction))}px` }}
                  aria-rowcount={tableWindow.ariaRowCount}
                >
                  <colgroup>
                    {/* The checkbox is all the controls column reserves; the quick actions float over
                        the row on hover (owner review, 2026-11-12: "the left side fell apart"). */}
                    {onTaskAction ? <col data-column-id="controls" style={{ width: `${CONTROLS_COLUMN_WIDTH_PX}px` }} /> : null}
                    {columns.map((column) => {
                      const expanded = isColumnExpanded(column.id, expandedColumns)
                      return (
                        <col
                          key={column.id}
                          data-column-id={column.id}
                          data-expanded={expanded}
                          style={{ width: expanded ? column.width : `${FOLDED_COLUMN_WIDTH_PX}px` }}
                        />
                      )
                    })}
                  </colgroup>
                  <thead>
                    <tr aria-rowindex={tableWindow.windowed ? 1 : undefined}>
                      {onTaskAction ? (
                        <th scope="col" data-column-id="controls" className="h-[38px] border-b border-border px-2">
                          <span className="sr-only">Task controls</span>
                        </th>
                      ) : null}
                      {columns.map((column) => (
                        <TaskColumnHeader
                          key={column.id}
                          column={column}
                          expanded={isColumnExpanded(column.id, expandedColumns)}
                          onToggle={onToggleColumn}
                          disabled={columnsPending}
                        />
                      ))}
                    </tr>
                  </thead>
                  <tbody ref={tableWindow.anchorRef} className="[&>tr:last-child>td]:border-b-0">
                    <RowSpacer height={tableWindow.padTop} colSpan={columns.length + (onTaskAction ? 1 : 0)} />
                    {items.slice(tableWindow.start, tableWindow.end).map((item, index) =>
                      item.kind === 'section' ? (
                        <tr
                          key={`section-${item.section.key}`}
                          data-slot="tasks-section"
                          data-section={item.section.key}
                          data-row-unsampled=""
                          aria-rowindex={tableWindow.ariaRowIndex(tableWindow.start + index)}
                        >
                          <th
                            scope="rowgroup"
                            colSpan={columns.length + (onTaskAction ? 1 : 0)}
                            className={cn(SECTION_LABEL_CLASS, 'border-b border-border bg-muted/40 px-3.5 py-1.5 text-left')}
                          >
                            {item.section.label} · {item.section.taskCount}
                          </th>
                        </tr>
                      ) : (
                      <TableRow
                        key={item.node.run.id}
                        ariaRowIndex={tableWindow.ariaRowIndex(tableWindow.start + index)}
                        gitRepo={gitRepo}
                        run={item.node.run}
                        depth={item.node.depth}
                        childCount={item.node.childCount}
                        subtasksExpanded={isSubtasksExpanded(item.node.run.id)}
                        onToggleSubtasks={toggleSubtasks}
                        queuePosition={
                          item.node.run.status === 'queued' ? (positions.get(item.node.run.id) ?? null) : null
                        }
                        onRename={onRename}
                        onTogglePin={pinToggle}
                        selectable={!!onTaskAction}
                        selectionMode={selectionMode}
                        selected={selection.ids.has(item.node.run.id)}
                        onSelect={selection.toggle}
                        actionsBusy={selection.busy}
                        onAction={selection.apply}
                        sortBy={sortBy}
                        columns={columns}
                        expandedColumns={expandedColumns}
                        planWindows={planByRun ? (planByRun.get(item.node.run.id) ?? NO_PLAN_WINDOWS) : undefined}
                        defaultRunner={defaultRunner}
                      />
                    ))}
                    <RowSpacer height={tableWindow.padBottom} colSpan={columns.length + (onTaskAction ? 1 : 0)} />
                  </tbody>
                </table>
              </TooltipProvider>
            </div>

            {/* <md: the same runs as stacked cards. */}
            <TaskCardList
              cards={items.map((item) =>
                item.kind === 'section' ? (
                  <h2
                    key={`section-${item.section.key}`}
                    data-slot="tasks-section"
                    data-section={item.section.key}
                    className={cn(SECTION_LABEL_CLASS, 'px-1 pt-1')}
                  >
                    {item.section.label} · {item.section.taskCount}
                  </h2>
                ) : (
                <TaskCard
                  key={item.node.run.id}
                  run={item.node.run}
                  depth={item.node.depth}
                  childCount={item.node.childCount}
                  subtasksExpanded={isSubtasksExpanded(item.node.run.id)}
                  onToggleSubtasks={toggleSubtasks}
                  queuePosition={
                    item.node.run.status === 'queued' ? (positions.get(item.node.run.id) ?? null) : null
                  }
                  sortBy={sortBy}
                  showTokens={showTokens}
                  showCost={showCost}
                  onTogglePin={pinToggle}
                  selectable={!!onTaskAction}
                  selectionMode={selectionMode}
                  selected={selection.ids.has(item.node.run.id)}
                  onSelect={selection.toggle}
                  actionsBusy={selection.busy}
                  onAction={selection.apply}
                  gitRepo={gitRepo}
                />
              ))}
            />
          </>
        )}

        {strips.map((group) => (
          <div
            key={group.groupId}
            data-slot="compare-strip"
            data-group-id={group.groupId}
            className="mt-3.5 flex flex-wrap items-center gap-2.5 rounded-lg border border-border bg-card px-3.5 py-2.5 text-label text-muted-foreground shadow-xs"
          >
            <ScaleIcon className="size-[15px] shrink-0 text-soft-foreground" aria-hidden="true" />
            <span>
              <strong className="font-semibold text-foreground">{group.title}</strong> — {group.count} variants
              finished
            </span>
            <Button asChild variant="outline" size="sm" className="md:ml-auto">
              <Link to={`/compare/${group.groupId}`}>Compare</Link>
            </Button>
          </div>
        ))}
      </div>

      {!managersAvailable ? <ManualTaskFab /> : null}
    </div>
    </LiveNowProvider>
  )
}

/** The capability fallback stays available when Manager cannot create tasks. */
function ManualTaskFab() {
  return <Link to="/new" data-slot="new-task-fab" aria-label="New task"
    className="fixed right-4 bottom-[calc(16px+var(--phone-bar,0px)+env(safe-area-inset-bottom))] z-20 inline-flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-modal md:hidden">
    <PlusIcon className="size-[22px]" aria-hidden="true" />
  </Link>
}

/**
 * The `<md` card list. Cards differ in height (a subtask note, a wrapped title), which is the
 * case virtua measures for; the table's fixed-height rows window through `useWindowedRows`.
 */
function TaskCardList({ cards }: { cards: React.ReactElement[] }) {
  const virtual = cards.length > WINDOWED_ROWS_THRESHOLD
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const scrollElRef = React.useRef<HTMLElement | null>(null)
  const [startMargin, setStartMargin] = React.useState(0)
  React.useLayoutEffect(() => {
    if (!virtual) return
    const measure = () => {
      const container = containerRef.current
      const scroller = scrollElRef.current
      if (!container || !scroller) return
      setStartMargin(
        Math.max(
          0,
          Math.round(container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop),
        ),
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [virtual])

  return (
    <div
      ref={(el) => {
        containerRef.current = el
        if (el) scrollElRef.current = el.closest<HTMLElement>('[data-slot="main"]')
      }}
      data-slot="task-cards"
      data-virtualized={virtual}
      className={cn('flex flex-col md:hidden', virtual ? null : 'gap-2.5')}
    >
      {virtual ? (
        <Virtualizer scrollRef={scrollElRef} startMargin={startMargin}>
          {cards.map((card) => (
            <div key={card.key} className="pb-2.5">
              {card}
            </div>
          ))}
        </Virtualizer>
      ) : (
        cards
      )}
    </div>
  )
}

/**
 * What an empty list honestly means, given how it got empty — as a CenteredState, one variant
 * per cause. Only the no-tasks-at-all state is a hero moment and gets the twinkle backdrop
 * (spec: textures on hero/empty surfaces only); a missed search or an unswept archive is just
 * a fact, so those stay flat. `heading="h2"` because the page's h1 is the header's "Tasks".
 */
function TasksEmptyState({
  managersAvailable = false,
  view,
  query,
  filtered = false,
  onClearFilters = () => undefined,
  origin = 'all',
  hiddenByOrigin = false,
  onShowAll = () => undefined,
  firstRun,
}: {
  managersAvailable?: boolean
  view: ListView
  query: string
  /** A status/workflow/automation facet is narrowing the list. */
  filtered?: boolean
  onClearFilters?: () => void
  origin?: TaskOrigin
  /** The origin split is the only reason this view is empty: switching to All would show rows. */
  hiddenByOrigin?: boolean
  onShowAll?: () => void
  firstRun?: React.ReactNode
}) {
  const needle = query.trim()
  const kind = needle
    ? 'search-miss'
    : filtered
      ? 'filtered'
      : hiddenByOrigin
        ? 'origin-hidden'
        : view === 'archived'
          ? 'archive'
          : 'no-tasks'
  return (
    <div data-slot="tasks-empty" data-empty-kind={kind} className="flex flex-1 flex-col">
      {kind === 'filtered' ? (
        <CenteredState
          heading="h2"
          icon={<SearchXIcon />}
          tone="neutral"
          title="No tasks match these filters"
          actions={
            <Button type="button" variant="outline" onClick={onClearFilters}>
              Clear filters
            </Button>
          }
        />
      ) : kind === 'origin-hidden' ? (
        <CenteredState
          heading="h2"
          icon={<WorkflowIcon />}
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
      ) : kind === 'search-miss' ? (
        <CenteredState
          heading="h2"
          icon={<SearchXIcon />}
          tone="neutral"
          title="No matching tasks"
          subtitle={`No tasks match “${needle}”.`}
        />
      ) : kind === 'archive' ? (
        <CenteredState
          heading="h2"
          icon={<ArchiveIcon />}
          tone="neutral"
          title="Nothing archived yet"
          subtitle="Finished tasks you archive land here."
        />
      ) : firstRun ? (
        managersAvailable ? <>
          <div className={isCezarShell() ? 'p-4' : 'p-4 md:hidden'}><Button asChild><Link to="/manager">Ask a manager to start a task</Link></Button></div>
          <div className={isCezarShell() ? 'hidden' : 'hidden md:block'}>{firstRun}</div>
        </> : firstRun
      ) : (
        <CenteredState
          heading="h2"
          icon={<ListChecksIcon />}
          tone="primary"
          backdrop
          title="No tasks yet"
          subtitle="Describe a task to get started."
          actions={
            <>
              {managersAvailable ? <Button asChild className={isCezarShell() ? undefined : "md:hidden"}><Link to="/manager">Ask a manager</Link></Button> : null}
              <Button asChild className={managersAvailable ? (isCezarShell() ? 'hidden' : 'hidden md:inline-flex') : undefined}>
                <Link to="/new"><PlusIcon aria-hidden="true" />New task</Link>
              </Button>
            </>
          }
        />
      )}
    </div>
  )
}

/**
 * The filter row over the table: the remembered Regular | Automations | All split, then the
 * facets — the same pill grammar as the global page (`components/facet-filter.tsx`), with the
 * facets this page can actually answer. Options and counts come from the runs in the CURRENT
 * view (Active or Archived), each counted as the other facets narrow it.
 *
 * The Automation facet appears only while automation tasks are on screen: under Regular it
 * could only ever empty the table.
 */
function TasksFilterBar({
  runs,
  view,
  origin,
  onOriginChange,
  filters,
  onFiltersChange,
  automations,
  automationNames,
  hiddenTags,
  sortBy,
  onSortByChange,
  columns,
}: {
  runs: readonly RunRecord[]
  view: ListView
  origin: TaskOrigin
  onOriginChange: (origin: TaskOrigin) => void
  filters: TaskTableFilters
  onFiltersChange: (update: (current: TaskTableFilters) => TaskTableFilters) => void
  automations: ReadonlyMap<string, string | undefined>
  automationNames?: ReadonlyMap<string, string>
  /** Tombstoned task-tag ids (spec 2026-11-23-task-tags). */
  hiddenTags?: ReadonlySet<string>
  sortBy: SortBy
  onSortByChange: (next: SortBy) => void
  /** The desktop Columns menu, rendered at the bar's end. */
  columns?: React.ReactNode
}) {
  const inView = React.useMemo(
    () => runs.filter((run) => (view === 'archived' ? run.archived : !run.archived)),
    [runs, view],
  )
  const perOrigin = originCounts(inView, filters, automations)
  const countsOf = (facet: TaskFacetId) => taskFacetCounts(inView, origin, filters, automations, facet, hiddenTags)
  const tagRegistry = useOptionalTaskTags()
  const tagCounts = countsOf('tags')
  // Options are the resolved tags present on loaded runs; the facet shows only once one exists.
  const tagOptions = React.useMemo(() => {
    const byId = new Map<string, ResolvedRunTag>()
    for (const run of runs) for (const tag of resolveRunTags(run.tags, tagRegistry)) byId.set(tag.id, tag)
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  }, [runs, tagRegistry])
  const statusCounts = countsOf('statuses')
  const workflowCounts = countsOf('workflows')
  const automationCounts = countsOf('automations')
  const automationIds = distinctValues(inView.map((run) => automations.get(run.id)))
  const recordedNames = React.useMemo(() => recordedAutomationNames(runs), [runs])
  const toggle = (facet: TaskFacetId, value: string) =>
    onFiltersChange((current) => ({
      ...current,
      [facet]: current[facet].includes(value)
        ? current[facet].filter((picked) => picked !== value)
        : [...current[facet], value],
    }))
  const clear = (facet: TaskFacetId) => onFiltersChange((current) => ({ ...current, [facet]: [] }))
  const active = activeTaskFacetCount(filters)

  return (
    <div data-slot="tasks-filters" className="mb-3 flex flex-wrap items-center gap-1.5">
      <Segmented
        slot="task-origin"
        label="Show tasks started by"
        value={origin}
        options={TASK_ORIGIN_OPTIONS.map((option) => ({ ...option, count: perOrigin[option.value] }))}
        onChange={onOriginChange}
      />
      <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
      <FacetFilter
        slot="status"
        label="Status"
        selected={filters.statuses}
        onToggle={(value) => toggle('statuses', value)}
        onClear={() => clear('statuses')}
        options={distinctValues(inView.map((run) => run.status)).map((status) => ({
          value: status,
          label: status,
          count: statusCounts.get(status) ?? 0,
        }))}
        emptyLabel="No tasks to filter"
      />
      <FacetFilter
        slot="workflow"
        label="Workflow"
        selected={filters.workflows}
        onToggle={(value) => toggle('workflows', value)}
        onClear={() => clear('workflows')}
        options={distinctValues(inView.map((run) => workflowLabel(run))).map((workflow) => ({
          value: workflow,
          label: workflow,
          count: workflowCounts.get(workflow) ?? 0,
        }))}
        emptyLabel="No tasks to filter"
      />
      {tagOptions.length > 0 ? (
        <FacetFilter
          slot="task-tag"
          label="Tag"
          selected={filters.tags}
          onToggle={(value) => toggle('tags', value)}
          onClear={() => clear('tags')}
          options={[
            ...tagOptions.map((tag) => ({ value: tag.id, label: tag.name, count: tagCounts.get(tag.id) ?? 0 })),
            { value: NO_TASK_TAG, label: 'No tag', count: tagCounts.get(NO_TASK_TAG) ?? 0 },
          ]}
          emptyLabel="No tagged tasks"
        />
      ) : null}
      {origin !== 'regular' && automationIds.length > 0 ? (
        <FacetFilter
          slot="automation"
          label="Automation"
          selected={filters.automations}
          onToggle={(value) => toggle('automations', value)}
          onClear={() => clear('automations')}
          options={automationIds.map((id) => ({
            value: id,
            label: automationFacetLabel(id, automationNames, recordedNames),
            count: automationCounts.get(id) ?? 0,
          }))}
          emptyLabel="No automation tasks"
        />
      ) : null}
      {active > 0 ? (
        <button
          type="button"
          data-action="clear-filters"
          onClick={() => onFiltersChange(() => NO_TASK_FILTERS)}
          className="inline-flex h-7 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <XIcon className="size-3" aria-hidden="true" />
          Clear ({active})
        </button>
      ) : null}
      {/* The all-projects bar's labelled-segmented grammar (its Group by and Sort by). */}
      <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
      <span className="text-meta font-medium text-soft-foreground">Sort by</span>
      <Segmented slot="sort-by" label="Sort tasks by" value={sortBy} options={SORT_OPTIONS} onChange={onSortByChange} />
      {columns ? <span className="ml-auto">{columns}</span> : null}
    </div>
  )
}

function OverviewTab({
  view,
  current,
  onSelect,
  count,
  children,
}: {
  view: ListView
  current: ListView
  onSelect: (view: ListView) => void
  count: number
  children: React.ReactNode
}) {
  const isActive = view === current
  return (
    <button
      type="button"
      data-slot="overview-tab"
      data-view={view}
      // Same rationale as the sidebar's tabs: these filter one list in place, they do not switch
      // panels — `aria-pressed` is what that actually is.
      aria-pressed={isActive}
      onClick={() => onSelect(view)}
      className={cn(
        'flex h-7 items-center justify-center gap-1.5 rounded-[7px] px-3 text-label font-medium text-muted-foreground',
        isActive && 'bg-card font-semibold text-foreground shadow-xs'
      )}
    >
      {children}
      {count > 0 ? <span className="font-mono text-meta tabular-nums">{count}</span> : null}
    </button>
  )
}

function Th({
  children,
  right = false,
  columnId,
  folded = false,
}: {
  children: React.ReactNode
  right?: boolean
  columnId: TaskColumnId
  folded?: boolean
}) {
  return (
    <th
      scope="col"
      data-column-id={columnId}
      data-folded={folded || undefined}
      className={cn(
        'group/th h-[38px] border-b border-border px-2.5 text-left eyebrow whitespace-nowrap text-soft-foreground first:pl-4 last:pr-4',
        right && 'text-right',
        folded && 'px-0 first:pl-0 last:pr-0',
      )}
    >
      {children}
    </th>
  )
}

function TaskColumnHeader({
  column,
  expanded,
  onToggle,
  disabled,
}: {
  column: TaskColumnDefinition
  expanded: boolean
  onToggle: (id: TaskColumnId) => void
  disabled: boolean
}) {
  if (!column.canFold) {
    return (
      <Th columnId={column.id} right={column.align === 'right'}>
        {column.label}
      </Th>
    )
  }

  const action = expanded ? 'Fold' : 'Expand'
  const hint = expanded ? column.hint : undefined
  return (
    <Th columnId={column.id} right={column.align === 'right'} folded={!expanded}>
      <span className={cn('flex items-center gap-0.5', hint ? '' : 'contents')}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={`${action} ${column.label} column`}
            aria-pressed={expanded}
            disabled={disabled}
            onClick={() => onToggle(column.id)}
            className={cn(
              'inline-flex h-8 w-full items-center gap-1 rounded-sm px-0.5 text-inherit outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-60',
              column.align === 'right' ? 'justify-end' : 'justify-start',
              !expanded && 'justify-center px-0',
            )}
          >
            {/* The fold chevron is a hover/focus affordance, not a header glyph (Proposal 9). */}
            {expanded ? (
              <>
                <span>{column.label}</span>
                <ChevronsLeftIcon className={FOLD_CHEVRON_CLASS} aria-hidden="true" />
              </>
            ) : (
              <>
                <TaskColumnIconView icon={column.icon} />
                <ChevronsRightIcon className={FOLD_CHEVRON_CLASS} aria-hidden="true" />
              </>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{column.label} · {action} column</TooltipContent>
      </Tooltip>
      {hint ? (
        <IconTooltip label={hint} side="top">
          <span
            data-slot="column-hint"
            tabIndex={0}
            aria-label={`About ${column.label}: ${hint}`}
            className="inline-flex shrink-0 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <InfoIcon className="size-3" aria-hidden="true" />
          </span>
        </IconTooltip>
      ) : null}
      </span>
    </Th>
  )
}

function TaskColumnIconView({ icon }: { icon?: TaskColumnIcon }) {
  const className = 'size-3.5'
  switch (icon) {
    case 'workflow':
      return <WorkflowIcon className={className} aria-hidden="true" />
    case 'branch':
      return <GitBranchIcon className={className} aria-hidden="true" />
    case 'diff':
      return <FileDiffIcon className={className} aria-hidden="true" />
    case 'reference':
      return <LinkIcon className={className} aria-hidden="true" />
    case 'tokens':
      return <CoinsIcon className={className} aria-hidden="true" />
    case 'cost':
      return <DollarSignIcon className={className} aria-hidden="true" />
    case 'cpu':
      return <CpuIcon className={className} aria-hidden="true" />
    case 'memory':
      return <MemoryStickIcon className={className} aria-hidden="true" />
    case 'planLimit':
      return <GaugeIcon className={className} aria-hidden="true" />
    case 'started':
      return <Clock3Icon className={className} aria-hidden="true" />
    default:
      return null
  }
}

/** A section header's label — the sidebar's bucket header, so `Pinned` reads the same in both. */
const SECTION_LABEL_CLASS = 'eyebrow text-soft-foreground'

const FOLD_CHEVRON_CLASS =
  'size-3 opacity-0 transition-opacity group-hover/th:opacity-70 group-focus-within/th:opacity-70 no-hover:opacity-55'

/** `overflow-hidden` goes with the fixed table layout: a nowrap cell must clip, not spill. */
/** Controls that own their click: a row/card click on one must never also open the task. */
const CLICK_OWNER_SELECTOR = 'a, button, input, [data-slot="pr-chip"], [data-slot="issue-chip"]'
const TD_BASE = 'h-11 overflow-hidden border-b border-border px-2.5 whitespace-nowrap first:pl-4 last:pr-4'

/**
 * The status grammar (spec: attention-first cockpit (2026-11-11), Proposal 7): a word only where
 * the state is still open. A finished, cancelled, idle-closed or archived row shows its mark and no
 * pill — the mark keeps the state's colour (green done, grey queued/cancelled/idle: owner
 * review, 2026-11-12), the news is elsewhere.
 */
function isQuietStatus(run: RunRecord): boolean {
  return run.archived || run.status === 'done' || run.status === 'cancelled' || isIdleClosed(run)
}

/** A live run's state as a pill; the dot is decorative because the word beside it says the state. */
function StatePill({ run, scheduled, className }: { run: RunRecord; scheduled: ReturnType<typeof scheduledResume>; className?: string }) {
  const state = taskState(run)
  const label = run.status === 'running' && run.activity === 'starting' ? 'Starting…' : taskStateMeta(state).label
  return (
    <Pill leading={<TaskStateDot state={state} decorative />} className={className} title={scheduled?.title}>
      {label}
      {scheduled ? <span className="tabular-nums">{scheduled.label}</span> : null}
    </Pill>
  )
}

/** One canonical dot rule across both views; the Archived view, where outcomes mix, also prints the word. */
function QuietStatus({ run, archived, className }: { run: RunRecord; archived: boolean; className?: string }) {
  return (
    // `px-2.5` is the pill's own padding, so the mark sits on one vertical line down the column.
    <span data-slot="status-quiet" className={cn('inline-flex h-5 items-center px-2.5', className)}>
      <TaskStateDot run={run} showLabel={archived} />
    </span>
  )
}

/**
 * One "Columns" menu instead of a chevron in every header (Proposal 9): a checkbox per foldable
 * column, and a reset to the registry defaults. Folding and persistence are unchanged — this is
 * the same `onToggle` the headers fire.
 */
function TaskColumnsMenu({
  columns,
  expandedColumns,
  onToggle,
  disabled,
}: {
  columns: readonly TaskColumnDefinition[]
  expandedColumns: NormalizedExpandedColumns
  onToggle: (id: TaskColumnId) => void
  disabled: boolean
}) {
  const foldable = columns.filter((column) => column.canFold)
  const offDefault = foldable.filter((column) => isColumnExpanded(column.id, expandedColumns) !== column.defaultExpanded)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" data-slot="columns-menu" disabled={disabled} className="hidden md:inline-flex">
          <Columns3Icon className="size-3.5" aria-hidden="true" />
          Columns
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {foldable.map((column) => (
          <DropdownMenuCheckboxItem
            key={column.id}
            data-column-id={column.id}
            checked={isColumnExpanded(column.id, expandedColumns)}
            onCheckedChange={() => onToggle(column.id)}
          >
            {column.label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-action="reset-columns"
          disabled={offDefault.length === 0}
          onSelect={() => {
            for (const column of offDefault) onToggle(column.id)
          }}
        >
          Reset to defaults
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * One run, one row.
 *
 * The whole row is a click target for `/tasks/:id` — but a click that lands on any anchor,
 * button or input inside it (the PR chip, the title's real link, the rename pencil and its
 * input) belongs to that control and is not hijacked. The title is a true `<Link>` so the
 * row's destination exists for keyboards and middle-clicks too.
 */
const TableRow = React.memo(function TableRow({
  ariaRowIndex,
  gitRepo,
  run,
  depth,
  childCount,
  subtasksExpanded,
  onToggleSubtasks,
  queuePosition,
  onRename,
  onTogglePin,
  sortBy,
  columns,
  expandedColumns,
  planWindows,
  defaultRunner,
  selectable, selectionMode, selected, onSelect, actionsBusy, onAction,
}: {
  /** This run's 5-hour plan windows; undefined while the ledger has not answered. */
  planWindows?: PlanUsageConsumerWindow[]
  defaultRunner?: string
  ariaRowIndex?: number
  run: RunRecord
  /** Nesting level under the task that dispatched this one; 0 for a top-level row. */
  depth: number
  /** How many tasks THIS one dispatched — the row's "N subtasks" note. */
  childCount: number
  /** Whether this row's dispatched children are unfolded beneath it (#1110). */
  subtasksExpanded: boolean
  onToggleSubtasks: (id: string) => void
  queuePosition: number | null
  onRename: (id: string, title: string) => void
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  sortBy: SortBy
  columns: readonly TaskColumnDefinition[]
  expandedColumns: NormalizedExpandedColumns
  gitRepo: boolean
  selectable: boolean
  /** Selection mode is on (toolbar Select, or a row already picked): controls stay visible. */
  selectionMode: boolean
  selected: boolean
  onSelect: (id: string) => void
  actionsBusy: boolean
  onAction: ReturnType<typeof useTasksOverviewSelection>['apply']
}) {
  const navigate = useNavigate()
  const scheduled = scheduledResume(run)
  const to = `/tasks/${run.id}`
  const cost = formatCost(run.costUsd)
  const repoBase = React.useContext(RepoBaseContext)
  const reference = taskReference(run, repoBase)

  return (
    <tr
      data-slot="task-table-row"
      data-run-id={run.id}
      aria-rowindex={ariaRowIndex}
      // The nesting is carried on the ROW, not only in the Task cell's padding: a test (and a
      // stylesheet) should be able to ask how deep a row sits without parsing an indent.
      data-depth={depth}
      onClick={(event) => {
        if ((event.target as Element).closest(CLICK_OWNER_SELECTOR)) return
        // While selecting, a click that misses the checkbox toggles the row; navigating away
        // would drop the whole selection. The title link still opens the task.
        if (selectable && selectionMode) {
          if (!actionsBusy) onSelect(run.id)
          return
        }
        navigate(to)
      }}
      className="group/row cursor-pointer hover:bg-muted"
    >
      {/* The leading controls show on hover, focus, or in selection mode — never as a column of
          400 icons. Always in the DOM, so the keyboard reaches them (focus reveals). The column
          is the checkbox's width only; the quick actions float over the status cell beside it,
          so neither the hover nor Select shifts the row. No `no-hover:` reveal for the overlay —
          it would cover every status on a touch tablet; Select and the bulk bar serve there. So the
          hidden overlay takes no taps either: invisible-but-tappable fired actions on an iPad. */}
      {selectable ? (
        <td data-column-id="controls" className="border-b border-border px-2">
          <span
            data-slot="row-controls"
            data-selection-mode={selectionMode || undefined}
            className={cn(
              'relative inline-flex items-center',
              !selectionMode &&
                'opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 no-hover:opacity-100',
            )}
          >
            <TaskSelectionCheckbox label={`Select ${runTitle(run)}`} checked={selected} disabled={actionsBusy} onChange={() => onSelect(run.id)} />
            <span
              data-slot="row-quick-actions"
              className="pointer-events-none absolute top-1/2 left-full z-10 ml-1 -translate-y-1/2 rounded-md bg-muted opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100"

            >
              <TaskQuickActions run={run} busy={actionsBusy} onAction={onAction} />
            </span>
          </span>
        </td>
      ) : null}
      {columns.map((column) => {
        if (column.id === 'memory') return null
        if (column.id === 'cpu') {
          const cpuExpanded = isColumnExpanded('cpu', expandedColumns)
          const memoryExpanded = isColumnExpanded('memory', expandedColumns)
          // The queue note borrows the CPU/Mem pair, but only while there is room to borrow: the
          // table is auto-layout, so `#N in queue` under `whitespace-nowrap` would push both folded
          // columns back open (#821). Fold beats the note; one expanded column is enough to carry it.
          return queuePosition !== null && (cpuExpanded || memoryExpanded) ? (
            <td
              key={column.id}
              data-slot="queue-note"
              data-column-id="cpu-memory"
              colSpan={2}
              className={cn(TD_BASE, 'text-right font-mono text-meta text-soft-foreground')}
            >
              #{queuePosition} in queue
            </td>
          ) : (
            <UsageTds
              key={column.id}
              run={run}
              cpuExpanded={cpuExpanded}
              memoryExpanded={memoryExpanded}
            />
          )
        }
        return (
          <TaskTableCell
            key={column.id}
            gitRepo={gitRepo}
            column={column}
            expanded={isColumnExpanded(column.id, expandedColumns)}
            run={run}
            depth={depth}
            childCount={childCount}
            subtasksExpanded={subtasksExpanded}
            onToggleSubtasks={onToggleSubtasks}
            scheduled={scheduled}
            reference={reference}
            cost={cost}
            planWindows={planWindows}
            defaultRunner={defaultRunner}
            to={to}
            onRename={onRename}
            onTogglePin={onTogglePin}
            sortBy={sortBy}
          />
        )
      })}
    </tr>
  )
})

function TaskTableCell({
  gitRepo,
  column,
  expanded,
  run,
  depth,
  childCount,
  subtasksExpanded,
  onToggleSubtasks,
  scheduled,
  reference,
  cost,
  planWindows,
  defaultRunner,
  to,
  onRename,
  onTogglePin,
  sortBy,
}: {
  planWindows?: PlanUsageConsumerWindow[]
  defaultRunner?: string
  column: TaskColumnDefinition
  expanded: boolean
  run: RunRecord
  depth: number
  childCount: number
  subtasksExpanded: boolean
  onToggleSubtasks: (id: string) => void
  scheduled: ReturnType<typeof scheduledResume>
  reference: ReturnType<typeof taskReference>
  cost: string
  to: string
  onRename: (id: string, title: string) => void
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  sortBy: SortBy
  gitRepo: boolean
}) {
  const repoBase = React.useContext(RepoBaseContext)
  const sending = useHasSendingMessage(run.id) && run.status !== 'running'
  if (!expanded) return <FoldedTd column={column.id} />

  switch (column.id) {
    case 'status':
      return (
        <td data-column-id={column.id} className={TD_BASE}>
          {sending ? (
            <Pill data-slot="sending-pill">
              <LoaderCircleIcon aria-hidden="true" className="size-3 shrink-0 animate-spin text-muted-foreground" />
              Sending…
            </Pill>
          ) : isQuietStatus(run) ? (
            <QuietStatus run={run} archived={Boolean(run.archived)} />
          ) : (
            /* A scheduled run wears its appointment in the pill, the way a queued one wears its
               queue position — the row's whole answer to "what is this waiting for?". */
            <StatePill run={run} scheduled={scheduled} />
          )}
        </td>
      )
    case 'task':
      return (
        <td
          data-column-id={column.id}
          className={cn(TD_BASE, 'max-w-0')}
          style={{ minWidth: `${taskCellMinWidth(depth)}px` }}
        >
          <TitleCell
            run={run}
            depth={depth}
            childCount={childCount}
            subtasksExpanded={subtasksExpanded}
            onToggleSubtasks={onToggleSubtasks}
            to={to}
            onRename={onRename}
            onTogglePin={onTogglePin}
          />
        </td>
      )
    case 'workflow':
      return (
        <td data-column-id={column.id} className={cn(TD_BASE, 'text-label text-muted-foreground')}>
          {workflowLabel(run)}
        </td>
      )
    case 'branch':
      return (
        <td data-column-id={column.id} className={TD_BASE}>
          {run.branch ? <BranchChip branch={run.branch} /> : branchPending(run, gitRepo) ? <BranchSkeleton /> : <Dash />}
        </td>
      )
    case 'diff':
      return (
        <td data-column-id={column.id} className={TD_BASE}>
          {run.diffStat ? <DiffStatLabel stat={run.diffStat} /> : <Dash />}
        </td>
      )
    case 'reference':
      return (
        <td data-column-id={column.id} className={TD_BASE}>
          {reference ? <TaskReferenceChip run={run} reference={reference} repoBase={repoBase} /> : <Dash />}
        </td>
      )
    case 'tokens':
      return (
        <td data-column-id={column.id} className={cn(TD_BASE, 'text-right text-xs text-muted-foreground')}>
          <DirectionalUsage
            inputTokens={run.inputTokens}
            outputTokens={run.outputTokens}
            variant="table"
            omitWhenUnknown={false}
          />
        </td>
      )
    case 'cost':
      return (
        <td
          data-column-id={column.id}
          title={runModelLine(run)}
          className={cn(TD_BASE, 'text-right font-mono text-xs text-muted-foreground tabular-nums')}
        >
          {cost || <Dash />}
        </td>
      )
    case 'planLimit': {
      const cell = planLimitCell(run, planWindows, defaultRunner)
      return (
        <td data-column-id={column.id} title={cell.kind === 'share' ? cell.title : undefined} className={cn(TD_BASE, 'text-right')}>
          <PlanLimitCellView cell={cell} />
        </td>
      )
    }
    case 'started':
      return (
        <td data-column-id={column.id} className={cn(TD_BASE, 'text-right text-xs text-soft-foreground tabular-nums')}>
          <RelativeAge at={sortTimestamp(run, sortBy)} />
        </td>
      )
    case 'cpu':
    case 'memory':
      return null
  }
}

function FoldedTd({ column }: { column: TaskColumnId }) {
  return (
    <td
      role="presentation"
      aria-hidden="true"
      data-column-id={column}
      data-folded="true"
      className={cn(TD_BASE, 'px-0 first:pl-0 last:pr-0')}
    />
  )
}

/**
 * The Task cell: the title as a real link, with the mockup's hover pencil (`tasks-home.html`
 * `.task-title .pencil`) flipping it into the shared inline-rename input. Same machine as the
 * run header's title — one edit, one PATCH. The quick-list's rows stay read-only on purpose:
 * at 13px-in-a-260px-sidebar there is no room for an input worth typing into.
 */
function TitleCell({
  run,
  depth,
  childCount,
  subtasksExpanded,
  onToggleSubtasks,
  to,
  onRename,
  onTogglePin,
}: {
  run: RunRecord
  depth: number
  childCount: number
  subtasksExpanded: boolean
  onToggleSubtasks: (id: string) => void
  to: string
  onRename: (id: string, title: string) => void
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
}) {
  const title = runTitle(run)
  const editor = useTitleEditor(title, (next) => onRename(run.id, next))
  const statusId = React.useId()
  const sending = useHasSendingMessage(run.id) && run.status !== 'running'
  const quiet = isQuietStatus(run) && !sending
  // Read/unread (#unread-done-items): promote an unread done item (bright + semibold)
  // and dim a read one, matching the sidebar row exactly so the two surfaces read as one grammar.
  const unread = isUnread(run)
  const readDone = isReadDoneItem(run)

  const subtasks = subtaskLabel(childCount)
  // The indent, as inline style rather than a class: depth is unbounded (a task may dispatch a
  // task that dispatches a task), and Tailwind cannot generate a class per level. 14px a level is
  // the sidebar's own nesting step, so the two lists read as one grammar.
  const indent = depth > 0 ? { paddingLeft: `${depth * 14}px` } : undefined

  if (editor.editing) {
    return (
      <span className="flex min-w-0 items-center" style={indent}>
        <TitleEditInput editor={editor} className="text-ui font-medium" />
      </span>
    )
  }

  return (
    <span className="@container flex min-w-0 items-center gap-1.5" style={indent}>
      {/* The one mark that says this row was ORDERED by the row above it rather than by a
          person. Padding alone reads as an accident at 13px; the tick reads as a branch. */}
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
        title={titleWithModel(title, run)}
        aria-describedby={quiet ? statusId : undefined}
        className={cn(
          'min-w-0 truncate text-ui',
          unread ? 'font-semibold text-foreground' : readDone ? 'font-medium text-muted-foreground' : 'font-medium'
        )}
      >
        {title}
        {/* The status cell may be folded, and a quiet one is a glyph: the title says it too. */}
        {quiet ? <TaskStateDescription id={statusId} run={run} /> : null}
        {unread ? <UnreadMarker /> : null}
      </Link>
      {/* One chip plus `+N`: the title keeps the cell's width. */}
      <RunTagChips tags={run.tags} max={1} className="shrink-0" />
      {/* What a DISPATCHED row is for — `review` or `implement` — so a tester can tell a child
          from a task a person typed without opening it. Null on every root. */}
      {dispatchKindLabel(run) ? (
        <span
          data-slot="dispatch-kind"
          // The first thing to go when the title would be squeezed (#979): the tick still marks a child.
          className="shrink-0 rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground @max-[300px]:hidden"
        >
          {dispatchKindLabel(run)}
        </span>
      ) : null}
      {/* What this task dispatched, counted rather than listed — and, since #1110, the accordion
          handle for the rows the count stands for: collapsed by default, this click unfolds them. */}
      {subtasks ? (
        <SubtaskToggle
          label={subtasks}
          expanded={subtasksExpanded}
          onToggle={() => onToggleSubtasks(run.id)}
          wordClassName="@max-[260px]:hidden"
        />
      ) : null}
      {/* Revealed actions take no width until revealed: reserving it left a nested title 7px at
          1280 (#979). Still focusable while collapsed, so the keyboard reaches them. A pinned row
          keeps them laid out, because its pin stays lit. */}
      <span
        data-slot="row-actions"
        className={cn(
          'flex shrink-0 items-center gap-1.5',
          !run.pinned &&
            '-ml-1.5 w-0 overflow-hidden group-hover/row:ml-0 group-hover/row:w-auto group-hover/row:overflow-visible group-focus-within/row:ml-0 group-focus-within/row:w-auto group-focus-within/row:overflow-visible no-hover:ml-0 no-hover:w-auto no-hover:overflow-visible',
        )}
      >
        <button
          type="button"
          data-slot="row-rename"
          aria-label="Rename task"
          onClick={editor.begin}
          className="shrink-0 rounded-sm p-0.5 text-soft-foreground opacity-0 transition-opacity group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <PencilIcon className="size-3" aria-hidden="true" />
        </button>
        {/* The pin (#935), beside the pencil and revealed the same way — except when the row IS
            pinned, where it stays lit as the row's visible unpin handle under the `Pinned` header.

            `no-hover:` covers the device this table still reaches without a pointer: it is hidden
            below `md`, where the cards take over, but a tablet in landscape is ≥md and cannot
            hover, so without it the pin would be invisible AND unreachable there. */}
        {onTogglePin ? (
          <PinToggle
            pinned={Boolean(run.pinned)}
            onToggle={(pinned) => onTogglePin(run, pinned)}
            className="size-[19px] opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 no-hover:opacity-100 data-[pinned=true]:opacity-100"
          />
        ) : null}
      </span>
    </span>
  )
}

/**
 * The live CPU/Mem pair, read from the global usage stream (`useRunUsage`, never `run.usage` —
 * the REST snapshot goes stale between refetches; the stream ticks every ~2s). Selected per run,
 * so a tick that says nothing about this run re-renders nothing.
 */
function UsageTds({
  run,
  cpuExpanded,
  memoryExpanded,
}: {
  run: RunRecord
  cpuExpanded: boolean
  memoryExpanded: boolean
}) {
  const sample = useRunUsage(run.id)
  const cells = usageCells(run, sample)
  return (
    <>
      {cpuExpanded ? <UsageTd column="cpu" cell={cells.cpu} /> : <FoldedTd column="cpu" />}
      {memoryExpanded ? <UsageTd column="memory" cell={cells.mem} /> : <FoldedTd column="memory" />}
    </>
  )
}

function UsageTd({ column, cell }: { column: 'cpu' | 'memory'; cell: UsageCell }) {
  return (
    <td
      data-usage={column === 'memory' ? 'mem' : column}
      data-column-id={column}
      data-usage-kind={cell.kind}
      title={cell.title}
      className={cn(
        TD_BASE,
        'text-right font-mono tabular-nums',
        cell.kind === 'live' && 'bg-violet/5 text-xs font-medium text-foreground',
        cell.kind === 'peak' && 'text-meta text-soft-foreground',
        cell.kind === 'none' && 'text-xs text-soft-foreground'
      )}
    >
      {cell.text || '—'}
    </td>
  )
}

/** One run, one card — the `<md` framing of the same row. */
const TaskCard = React.memo(function TaskCard({
  run,
  depth,
  childCount,
  subtasksExpanded,
  onToggleSubtasks,
  queuePosition,
  sortBy,
  showTokens,
  showCost,
  onTogglePin,
  gitRepo,
  selectable, selectionMode, selected, onSelect, actionsBusy, onAction,
}: {
  run: RunRecord
  /** Nesting level under the task that dispatched this one; 0 for a top-level card. */
  depth: number
  childCount: number
  /** Whether this card's dispatched children are unfolded beneath it (#1110). */
  subtasksExpanded: boolean
  onToggleSubtasks: (id: string) => void
  queuePosition: number | null
  sortBy: SortBy
  showTokens: boolean
  showCost: boolean
  onTogglePin?: (run: RunRecord, pinned: boolean) => void
  gitRepo: boolean
  selectable: boolean
  /** Same as the row's: while selecting, a card-body click toggles instead of opening. */
  selectionMode: boolean
  selected: boolean
  onSelect: (id: string) => void
  actionsBusy: boolean
  onAction: ReturnType<typeof useTasksOverviewSelection>['apply']
}) {
  const navigate = useNavigate()
  const scheduled = scheduledResume(run)
  const to = `/tasks/${run.id}`
  const repoBase = React.useContext(RepoBaseContext)
  const reference = taskReference(run, repoBase)
  // Read/unread (#unread-done-items) — the same promote-unread / dim-read treatment as the row.
  const unread = isUnread(run)
  const readDone = isReadDoneItem(run)
  const cost = formatCost(run.costUsd)
  const subtasks = subtaskLabel(childCount)
  const hasDirectionalUsage = run.inputTokens !== undefined || run.outputTokens !== undefined
  const statusId = React.useId()
  const sending = useHasSendingMessage(run.id) && run.status !== 'running'
  const quiet = isQuietStatus(run) && !sending

  // Open cards put the title on its own line after the status, age and pin: rendered there in the
  // DOM too, so reading and focus order follow what the eye sees.
  const title = (
    <Link
      to={to}
      aria-describedby={quiet ? statusId : undefined}
      data-slot="task-card-title"
      className={cn(
        'min-w-0 flex-1 text-ui leading-[1.35] [overflow-wrap:anywhere]',
        !quiet && 'basis-full',
        unread ? 'font-semibold text-foreground' : readDone ? 'font-medium text-muted-foreground' : 'font-medium'
      )}
    >
      {runTitle(run)}
      {quiet ? <TaskStateDescription id={statusId} run={run} /> : null}
      {unread ? <UnreadMarker /> : null}
    </Link>
  )

  return (
    <div
      data-slot="task-card"
      data-run-id={run.id}
      data-depth={depth}
      // The card stack's nesting: the child card is inset from the left edge and keeps the whole
      // card width it had, rather than being squeezed — at phone width a shrinking card would
      // cost the title the room the indent was supposed to explain.
      style={depth > 0 ? { marginLeft: `${depth * 14}px` } : undefined}
      onClick={(event) => {
        // `button` as well as `a` since the card grew the pin (#935): a control inside the card
        // owns its own click, exactly as the desktop row has always had it.
        if ((event.target as Element).closest(CLICK_OWNER_SELECTOR)) return
        if (selectable && selectionMode) {
          if (!actionsBusy) onSelect(run.id)
          return
        }
        navigate(to)
      }}
      className="cursor-pointer rounded-lg border border-border bg-card px-3.5 py-3 shadow-xs"
    >
      {/* A status pill beside the title left a phone title one word wide, overlapping the age at
          large text: the title gets its own full-width line below the pill and age. */}
      <div data-slot="task-card-head" className={cn('flex items-start gap-2.5', !quiet && 'flex-wrap gap-y-1.5')}>
        {selectable ? <TaskSelectionCheckbox label={`Select ${runTitle(run)}`} checked={selected}
          disabled={actionsBusy} onChange={() => onSelect(run.id)} /> : null}
        {sending ? (
          <Pill data-slot="sending-pill" className="mt-px shrink-0">
            <LoaderCircleIcon aria-hidden="true" className="size-3 shrink-0 animate-spin text-muted-foreground" />
            Sending…
          </Pill>
        ) : quiet ? (
          <QuietStatus run={run} archived={Boolean(run.archived)} className="mt-1.5 px-1" />
        ) : (
          <StatePill run={run} scheduled={scheduled} className="mt-px shrink-0" />
        )}
        {quiet ? title : null}
        {/* Same kind chip as the table's Task cell — what this dispatched card is for. */}
        {dispatchKindLabel(run) ? (
          <span
            data-slot="dispatch-kind"
            className="mt-px shrink-0 rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground"
          >
            {dispatchKindLabel(run)}
          </span>
        ) : null}
        {/* Same handle as the table's Task cell (#1110) — the dispatched children are the cards
            this unfolds below. The card's own click already steps around `a, button`. */}
        {subtasks ? (
          <SubtaskToggle
            label={subtasks}
            expanded={subtasksExpanded}
            onToggle={() => onToggleSubtasks(run.id)}
            className="mt-px"
          />
        ) : null}
        <span className={cn('mt-0.5 shrink-0 text-meta text-soft-foreground tabular-nums', !quiet && 'ml-auto')}>
          <RelativeAge at={sortTimestamp(run, sortBy)} />
        </span>
        {/* Always visible here, not hover-revealed: a card has no hover to speak of on the
            device it exists for, and it is the only place a pin can be set or seen on mobile. */}
        {onTogglePin ? (
          <PinToggle
            pinned={Boolean(run.pinned)}
            onToggle={(pinned) => onTogglePin(run, pinned)}
            className="-mr-1 mt-px"
          />
        ) : null}
        {quiet ? null : title}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 font-mono text-meta font-medium text-muted-foreground tabular-nums">
        <span>{workflowLabel(run)}</span>
        {queuePosition !== null ? (
          <>
            <Sep />
            <span data-slot="queue-note">#{queuePosition} in queue</span>
          </>
        ) : (
          <>
            {run.branch ? (
              <>
                <Sep />
                <span>{run.branch}</span>
              </>
            ) : branchPending(run, gitRepo) ? (
              <>
                <Sep />
                <BranchSkeleton />
              </>
            ) : null}
            {/* Branch · ±diff · IN/OUT · cost — the compact card's meta order. */}
            {run.diffStat ? (
              <>
                <Sep />
                <DiffStatLabel stat={run.diffStat} className="text-meta" />
              </>
            ) : null}
            {showTokens && hasDirectionalUsage ? (
              <>
                <Sep />
                <DirectionalUsage inputTokens={run.inputTokens} outputTokens={run.outputTokens} />
              </>
            ) : null}
            {showCost && cost ? (
              <>
                <Sep />
                <span>{cost}</span>
              </>
            ) : null}
          </>
        )}
        {reference ? (
          <TaskReferenceChip run={run} reference={reference} repoBase={repoBase} className="h-5" />
        ) : null}
        {selectable ? <TaskQuickActions run={run} busy={actionsBusy} onAction={onAction} /> : null}
      </div>
      {/* Tags get the card's last line, all of them: beside the title they left it one word wide. */}
      <RunTagChips tags={run.tags} max={RUN_TAGS_MAX} className="mt-2 flex flex-wrap" />
    </div>
  )
})

/** An honest em dash: this cell has nothing true to show. */
function Dash() {
  return <span className="text-xs text-soft-foreground">—</span>
}

function Sep() {
  return (
    <span className="text-soft-foreground" aria-hidden="true">
      ·
    </span>
  )
}

function BranchChip({ branch }: { branch: string }) {
  return (
    <span className="rounded-[6px] bg-muted px-1.5 py-0.5 font-mono text-meta font-medium text-muted-foreground">
      {branch}
    </span>
  )
}

/** A started isolated run with no branch yet is forking — possibly waiting for its generated
 *  name (spec 2026-10-11-branch-naming-instructions). Queued runs, explicit in-place runs and
 *  every run of a non-git project (always in place, never flagged) keep the dash. */
function branchPending(run: RunRecord, gitRepo: boolean): boolean {
  return gitRepo && run.status === 'running' && !run.branch && run.worktree !== false
}

function BranchSkeleton() {
  return (
    <Skeleton
      data-slot="branch-skeleton"
      role="status"
      aria-label="naming branch"
      className="inline-block h-4 w-24 align-middle"
    />
  )
}

/**
 * `?status=` (the bottom bar's quick actions) seeds the Status facet once and leaves the URL, so
 * clearing the facet stays cleared on Back or a reload. A new seed remounts the table.
 */
function useStatusSeed(location: ReturnType<typeof useLocation>): { key: string; statuses: string[] } | null {
  // The router's own navigate: `location.pathname` is already project-prefixed.
  const navigate = useRouterNavigate()
  const param = new URLSearchParams(location.search).get('status')
  const [seed, setSeed] = React.useState<{ key: string; statuses: string[] } | null>(null)
  if (param !== null && seed?.key !== location.key) setSeed({ key: location.key, statuses: param.split(',').filter(Boolean) })
  React.useEffect(() => {
    if (param === null) return
    const rest = new URLSearchParams(location.search)
    rest.delete('status')
    const query = rest.toString()
    void navigate({ pathname: location.pathname, search: query ? `?${query}` : '', hash: location.hash }, { replace: true, state: location.state })
  }, [param, location, navigate])
  return seed
}

/**
 * The overview wired to live data: `useRuns()` (kept fresh by the global SSE stream), the shared
 * Active/Archived context (the sidebar's tabs and these are one state), and the archive-finished
 * mutation. The invalidate on success is the authoritative half of the doctrine — the stream will
 * likely have patched each archived run already, but the endpoint's answer is the truth.
 */
export function TasksOverviewRoute() {
  const runs = useRuns()
  const location = useLocation()
  const search = new URLSearchParams(location.search)
  const initialQuery = search.get('q') ?? ''
  const statusSeed = useStatusSeed(location)
  const health = useHealth()
  const metricVisibility = usageMetricVisibility(health.data)
  // Project-scoped, unlike health. Unknown (still loading) counts as git so a fresh task's
  // forking skeleton is not withheld; a known non-git project disables it.
  const repo = useRepo()
  const gitRepo = repo.data ? repo.data.info !== null : true
  const [view, setView] = useListView()
  const queryClient = useQueryClient()
  const actionScope = queryScope()
  const onTaskAction = React.useCallback<TasksOverviewActionHandler>(async (run, action) => {
    // Explicit scope stays pinned across project navigation during a selected-row batch (#1599).
    const updated = action === 'archive' || action === 'restore'
      ? await archiveProjectRun(actionScope, run.id, action === 'archive', 'tasks_table')
      : await setProjectRunRead(actionScope, run.id, action === 'read')
    if (queryScope() === actionScope) writePatchedRunToCaches(queryClient, updated)
    else void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.runsIndex })
    void queryClient.invalidateQueries({ queryKey: [actionScope, 'runs'] })
  }, [actionScope, queryClient])
  const archive = useMutation({
    mutationFn: () => archiveFinished(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
  })
  // "Mark all read" (#unread-done-items): one call stamps every unread finished run; the
  // invalidate is the authoritative half — each stamped run also rides the `run` SSE.
  const markAllRead = useMutation({
    mutationFn: markAllRunsSeen,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  // The table's inline rename — `usePatchRun` is per-run, so the any-row variant carries the id
  // in its variables. Same endpoint, same invalidation, same danger toast as the run header.
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => patchRun(id, { title }),
    onSuccess: (updated) => {
      writePatchedRunToCaches(queryClient, updated)
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  // Pinning (#935) — this page is the scoped project's own table, so no explicit project id.
  const pin = usePinRun('tasks_table')
  // Stable across renders so the memoized rows they reach only re-render for their own run.
  const renameMutate = rename.mutate
  const onRename = React.useCallback(
    (id: string, title: string) => renameMutate({ id, title }),
    [renameMutate],
  )
  const pinMutate = pin.mutate
  const onTogglePin = React.useCallback(
    (run: RunRecord, pinned: boolean) =>
      pinMutate({ id: run.id, pinned }, { onError: (error: Error) => toast(error.message, { tone: 'danger' }) }),
    [pinMutate],
  )
  const taskTableColumns = useTaskTableColumns()
  // One consumers query for the whole list, asked only while the Plan limit column is open.
  const planUsage = usePlanUsageConsumers(taskTableColumns.isExpanded('planLimit'))
  const defaultRunner = useConfig().data?.defaultRunner
  const [origin, setOrigin] = useTaskOrigin()
  // Names for the Automation facet and the Scheduled group. Only asked for while automations are
  // on AND automation rows are on screen or a schedule is known — a project that never ran or
  // scheduled one pays no request.
  const gate = useAutomationsGate()
  const scheduledGate = useScheduledTasksGate()
  const hasAutomationRuns = React.useMemo(
    () => (runs.data ?? []).some((run) => run.automation ?? run.automationTrigger ?? run.automationTracker),
    [runs.data],
  )
  const automationsQuery = useAutomationsQuery(
    gate.known && !gate.off && ((hasAutomationRuns && origin !== 'regular') || (scheduledGate && view === 'active')),
  )
  // Undefined until the definitions arrive, so a deleted automation is not guessed at (#2100).
  const automationNames = React.useMemo(
    () =>
      automationsQuery.data
        ? new Map(automationsQuery.data.automations.map((entry) => [entry.id, entry.name]))
        : undefined,
    [automationsQuery.data],
  )
  // Chip statuses are hydrated HERE rather than inside `TasksOverview`, which is a pure
  // presentational component rendered directly (and without a query client) by its tests. The
  // provider wraps it instead, so the chips deep in the table and the cards read their status
  // from context and nothing in between has to relay it.
  const projectId = useReferenceProjectId()
  // Same repo base the sidebar and All tasks pass, so a number-only chip links to GitHub (#2678).
  const repoBase = useProjectRepoBase()
  const referenceRequests = React.useMemo(
    () =>
      // `taskReference`, singular: this table paints exactly one chip per row (the strongest
      // reference), so asking about the others would be a request for something never shown.
      projectId === undefined
        ? []
        : (runs.data ?? []).flatMap((run) =>
            taskReferences(run, repoBase).map((reference) => ({
              projectId,
              kind: reference.kind,
              number: reference.number,
            })),
          ),
    [runs.data, projectId, repoBase],
  )

  return (
    <RepoBaseContext.Provider value={repoBase}>
    <ReferenceStatusProvider projectId={projectId} requests={referenceRequests}>
      <TasksOverview
        // A new `?status=` while already here (a quick action) re-seeds the facets.
        key={statusSeed?.key}
        initialStatuses={statusSeed?.statuses}
        managersAvailable={health.data?.capabilities?.managers === true}
        scheduledTasks={view === 'active' ? <ScheduledTasks enabled={scheduledGate} /> : undefined}
        hasScheduledTasks={view === 'active' && !!automationsQuery.data?.automations.some(a => a.deferredStart)}
        runs={runs.data}
        view={view}
        onViewChange={setView}
        onArchiveFinished={() => archive.mutate()}
        onMarkAllRead={() => markAllRead.mutate()}
        onRename={onRename}
        onTogglePin={onTogglePin}
        onTaskAction={onTaskAction}
        showTokens={metricVisibility.tokens}
        showCost={metricVisibility.cost}
        expandedColumns={taskTableColumns.expandedColumns}
        onToggleColumn={taskTableColumns.toggleColumn}
        columnsPending={taskTableColumns.isPending}
        origin={origin}
        onOriginChange={setOrigin}
        gitRepo={gitRepo}
        automationNames={automationNames}
        // The first run waits for the git answer (a failed read falls back to "git", like the
        // table does) instead of guessing, so it never shows the welcome page to a plain folder.
        firstRun={view === 'active' ? <FirstRun gitRepo={repo.data ? repo.data.info !== null : repo.isError ? true : undefined} /> : undefined}
        initialQuery={initialQuery}
        planUsage={planUsage.data?.entries}
        defaultRunner={defaultRunner}
        cacheStatus={<CacheStatusChip queryKey={queryKeys.runs.list()} isFetching={runs.isFetching} isError={runs.isError} />}
      />
    </ReferenceStatusProvider>
    </RepoBaseContext.Provider>
  )
}
