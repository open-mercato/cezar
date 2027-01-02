import {
  ChevronDownIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  CopyIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  PencilIcon,
  SquareTerminalIcon,
  TextCursorInputIcon,
} from 'lucide-react'
import { hasWorkflowGraph } from '@/lib/has-workflow-graph'
import { ManagerBackLink } from '../manager/manager-back-link'
import { cloneElement, Fragment, isValidElement, memo, useEffect, useId, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react'
import { RunTagChips, RunTagsEditor } from '@/components/run-tags'
import { Link as RouterLink, useLocation, useNavigate as useRouterNavigate } from 'react-router'
import { Link, useActiveProjectId, useNavigate } from '@/lib/project-router'
import { useInNewViewShell } from '@/routes/new-view/new-view-shell'
import { isNewViewPathname, newViewTaskPath, runWorkflowChipTarget } from '@/routes/new-view/paths'
import { storedView } from '@/routes/new-view/view-preference'
import { TOOL_BAND } from '@/routes/new-view/layout-bands'

import {
  useConfig,
  useHealth,
  useWorkspaceUiState,
  usePatchRun,
  useProjectRepoBase,
  useProjects,
  useReferenceProjectId,
  useRuns,
} from '@/api/queries'
import { supersedingPrEnd, type ApiRun, type StepState } from '@open-mercato/cezar-api-client'
import { DiffStatLabel } from '@/components/diff-stat'
import { TitleEditInput, useTitleEditor, type TitleEditor } from '@/components/editable-title'
import { TOGGLE_ON_ICON_CLASS } from '@/components/pin-toggle'
import { Pill } from '@/components/pill'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceOverflow } from '@/components/reference-overflow'
import { ResolveConflictsButton } from '@/components/reference-conflict-action'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { StatusDot } from '@/components/status-dot'
import { TabLink } from '@/components/tab-link'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { OpenInMenu, type OpenInChoice } from '@/components/open-in-menu'
import { toast } from '@/components/ui/toaster'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { buildTaskCommands, PHONE_ONLY_MENU_COMMANDS, taskMenuGroups, type TaskCommand } from '@/components/task-palette/commands'
import { ATTENTION_RANK, budgetStop, deriveAttention, isAwaitingAnswer, isIdleClosed, runClosure, type AttentionTone } from '@/lib/attention'
import { formatChord } from '@/lib/keybindings'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { useKeybindings } from '@/lib/use-keybindings'
import { queuePositions, runTitle } from '@/lib/task-groups'
import { taskWorkspaceFor } from '@/lib/task-workspace-bridge'
import {
  formatCost,
  ownedTaskPr,
  prNumber,
  taskIssueUrl,
  taskPrUrl,
  taskReferences,
  workflowLabel,
} from '@/lib/tasks-table'
import { cn, isHttpUrl } from '@/lib/utils'
import { FIXED_VIEW_ORDER, VIEW_PATHS, viewLabel, type ViewId } from '../task-workspace/layout-state'
import { stripGroups, stripTabs } from '../task-workspace/strip'

import {
  PRIMARY_ACTION_LABELS,
  harnessReviewPending,
  primaryRunAction,
  secondaryRunAction,
} from './run-actions'
import { GitActions } from '../task-git/git-toolbar'
import { useHarnessPublishBlock, useRunGitStep } from '../task-git/run-git-step'
import { useHeaderGitSlot } from '../task-git/header-git-slot'
import { useRunHeaderChrome } from './run-header-chrome'
import { RunUsage } from './run-usage'
import { TaskDetailsCard } from './task-details-card'
import { ImpactChip } from '../task-assets/impact-chip'
import { RunConfirmDialog } from './run-confirm-dialog'
import { TaskWorktreeRemovalDialog } from './task-worktree-removal'
import { activeStepIndex, railWanted, stepTally, WorkflowSteps } from './step-rail'
import { runShellClass } from './run-shell'
import { useDraft } from './thread-draft'
import { copyToClipboard, useCanOpenTerminal, useRunActions, useRunOpenChoices, type RunActions } from './use-run-actions'
import { writeClipboard } from '@/lib/clipboard'
import { isClosedAfterInactivity, TASK_STATE_META, taskStateText } from '@/lib/task-state'

/**
 * The run header (design 2026-11, Proposal 3 "one header"): two lines above the view strip.
 *
 *  1. The task — status dot, editable title, a status word for the states still open — and, at
 *     the right, ONE contextual primary action (`primaryRunAction`), its companion (Continue or
 *     Stop), Open in… and a ⋯ menu that lists the ⌘P palette's actions with their shortcuts.
 *  2. The facts — workflow · k of n done · branch · ± · PR · issue. The usage chip (tokens, cost,
 *     the agent that ran) lives under the composer (`RunUsage`), so folding the header keeps it.
 *
 * The workflow rail stays, folded, only when it has something to add (more than one step, or a
 * step failing, in flight or retried); the takeover command is one menu item ("Copy take-over
 * command", the command shown under it) instead of a permanent mono line. On phones line 1 is the
 * dot, the title, a "Show run details" chevron and the ⋯; the status word moves down to line 2
 * with the tally, the diff and the PR, and the chevron reveals the rest of line 2 (#765).
 *
 * Hosted mode (spec §"Deployment modes"): Terminal disappears when `capabilities.localHandoff` is
 * false (`useCanOpenTerminal`); the takeover command still carries its `cd`.
 */
/** Which run-detail tab this header instance sits above — "Review changes" steps aside while a
 *  Changes view shows. A prop rather than a route match so the header stays testable bare. */
export type RunTab = 'session' | 'review' | 'changes' | 'commits' | 'files' | 'graph' | 'notes' | 'terminal' | 'preview'

interface RunHeaderProps {
  run: ApiRun
  planTally?: { done: number; total: number }
  tab?: RunTab
  /** Steps in EXECUTION order (harness pages derive it from the ledger) —
   *  older harness runs recorded their dynamic steps appended at the tail. */
  orderedSteps?: StepState[]
  /** A harness status bar in the view already owns progress and the expandable timeline. */
  hideWorkflowProgress?: boolean
  /** Fired the moment "Mark unread" is invoked, BEFORE the mutation — the Session tab uses it
   *  to suppress its auto-mark-read effect for the rest of the visit (#775). Optional because
   *  the three `task-git` tabs render this same header and run no such effect. */
  onMarkedUnread?: () => void
  /** Replaces the route tab links — the task workspace's layout strip (spec `2026-10-07-task-workspace` §5.2). */
  tabs?: ReactNode
  /** Icon controls in the title row, after the ⋯ menu — the workspace's full view. */
  headerActions?: ReactNode
  /** Span the whole window, like the workspace columns under it, instead of the reading measure. */
  wide?: boolean
  /** The new view's chat-first task page (spec 2026-12-11-chat-first-task-view): the title row
   *  alone, with the branch — no status word, meta line, tags, Subtasks or tab row. */
  simple?: boolean
  /** The goal view's open branch (item-879fef): one compact row under the goal's header — `start`
   *  (its tools), then `lead` (the terminal toggle), Open in… and `end` (the branch ⋯, close). Its git
   *  steps live on the branch list's rows (item-5a5a86). No title, crumb or status lines. */
  strip?: { start?: ReactNode; lead?: ReactNode; end?: ReactNode }
}

// Every prop must participate: adding one without a comparator is a compile error.
const headerPropComparators = {
  run: (before, after) => before.run === after.run,
  tab: (before, after) => before.tab === after.tab,
  orderedSteps: (before, after) => before.orderedSteps === after.orderedSteps,
  hideWorkflowProgress: (before, after) => before.hideWorkflowProgress === after.hideWorkflowProgress,
  onMarkedUnread: (before, after) => before.onMarkedUnread === after.onMarkedUnread,
  tabs: (before, after) => before.tabs === after.tabs,
  headerActions: (before, after) => before.headerActions === after.headerActions,
  wide: (before, after) => before.wide === after.wide,
  simple: (before, after) => before.simple === after.simple,
  strip: (before, after) => before.strip === after.strip,
  planTally: (before, after) => before.planTally?.done === after.planTally?.done &&
    before.planTally?.total === after.planTally?.total,
} satisfies Record<keyof RunHeaderProps, (before: RunHeaderProps, after: RunHeaderProps) => boolean>
const compareHeaderProps = Object.values(headerPropComparators)

export const RunHeader = memo(RunHeaderView, (before, after) =>
  compareHeaderProps.every((compare) => compare(before, after)),
)

function RunHeaderView({
  run,
  planTally,
  tab = 'session',
  orderedSteps,
  hideWorkflowProgress = false,
  onMarkedUnread,
  tabs,
  headerActions,
  wide = false,
  simple = false,
  strip,
}: RunHeaderProps) {
  const headerRef = useRef<HTMLElement>(null)
  const attention = headerAttention(run)
  const budget = budgetStop(run)
  const chrome = useRunHeaderChrome()
  const actions = useRunActions(run, { onMarkedUnread })
  // The ⋯ menu's Rename… opens the title's own editor.
  const beginRename = useRef<() => void>(() => {})
  const [tagsOpen, setTagsOpen] = useState(false)

  // The queue position a parked run shows in its chip ("Queued #2"). Reads the shared runs-list
  // query — already warm from the sidebar quick-list — because position is a property of the
  // whole queue, not of this record.
  const queuePosition = useRuns(
    useMemo(
      () => (runs: ApiRun[]) =>
        run.status === 'queued' ? queuePositions(runs).get(run.id) : undefined,
      [run.id, run.status],
    ),
    // The whole list is megabytes in a long-lived project: only a queued run needs it.
    run.status === 'queued',
  ).data
  const health = useHealth()
  const refs = useRunReferences(run)
  const statusLabel = statusChipLabel(run, queuePosition)
  const quietWord = statusLabel ? null : closedStatusWord(run)
  const newView = isNewViewPathname(useLocation().pathname)
  const [classicCollapsed, setCollapsed] = useHeaderCollapsed()
  const collapsed = !newView && classicCollapsed

  // Only the harness rail reads the header height; ordinary runs skip the observer.
  const harnessRun = Boolean(run.harness)
  useEffect(() => {
    const el = headerRef.current
    if (!el || !harnessRun) return
    const publish = () => {
      document.documentElement.style.setProperty(
        '--run-header-h',
        `${Math.round(el.getBoundingClientRect().height)}px`,
      )
    }
    publish()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', publish)
      return () => {
        window.removeEventListener('resize', publish)
        document.documentElement.style.removeProperty('--run-header-h')
      }
    }
    const observer = new ResizeObserver(publish)
    observer.observe(el)
    return () => {
      observer.disconnect()
      document.documentElement.style.removeProperty('--run-header-h')
    }
  }, [harnessRun])
  // The phone-width details disclosure (#765). The map is the state, so switching runs reads that
  // run's own answer instead of the last one's.
  const [, bumpDetails] = useReducer((n: number) => n + 1, 0)
  const detailsId = useId()
  const detailsOpen = newView || (detailsOpenByRun.get(run.id) ?? false)
  const toggleDetails = () => {
    detailsOpenByRun.set(run.id, !detailsOpen)
    bumpDetails()
  }

  return (
    <ReferenceStatusProvider projectId={refs.projectId} requests={refs.requests}>
      <header
        ref={headerRef}
        data-slot="run-header"
        data-tauri-drag-region={simple ? '' : undefined}
        data-strip={strip ? '' : undefined}
        className={strip
          ? cn('relative z-20 flex shrink-0 items-center gap-2 border-b border-border bg-background px-3', TOOL_BAND)
          : simple
          ? 'relative z-20 border-b border-border bg-background/95 px-3 py-3 backdrop-blur md:sticky md:top-0 md:px-6 md:py-4'
          : 'relative z-20 border-b border-border bg-background/95 px-3 pt-2 backdrop-blur md:sticky md:top-0 md:px-6 md:pt-3'}
      >
        {strip ? (
          <>
            {/* No title: the branch list's highlighted row names the open branch (item-879fef). The tools
                give way (scroll) on a narrow pane; the right end, Close included, never does (item-5a5a86). */}
            <span data-slot="strip-tools" className="flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none]">{strip.start}</span>
            <span data-slot="strip-end" className="flex shrink-0 items-center gap-1">
              {strip.lead}
              <HeaderActions run={run} actions={actions} newView={newView} tab={tab} menu={false} openInOnly onRename={() => beginRename.current()} onTags={() => setTagsOpen(true)} />
              {strip.end}
            </span>
            {tagsOpen ? <span className="text-xs text-muted-foreground"><RunTagsEditor run={run} open onOpenChange={setTagsOpen} /></span> : null}
          </>
        ) : <div className={wide ? 'mx-auto w-full' : runShellClass(harnessRun)}>
          <ManagerBackLink runId={run.id} />
          {/* `min-h-[30px]` is a `size="sm"` button's height: the row keeps it whether or not an
              action is on offer, so the header — and the work under it — never jumps. */}
          <div data-slot="run-title-row" className="flex min-h-[30px] min-w-0 items-center gap-2.5">
            {/* The new-view goal task drops the dot: the goal crumb leads the header instead. */}
            {simple && chrome?.lead ? null : <StatusDot
              tone={attention.tone}
              pulse={attention.pulse}
              role="img"
              aria-label={attention.label}
              data-slot="run-status-dot"
            />}
            {/* New-view goal task: the goal crumb sits on a small line above the title (one column). */}
            <span data-slot="run-identity-column" className="flex min-w-0 flex-1 flex-col">
            {simple && chrome?.lead ? chrome.lead : null}
            <span data-slot="run-identity" className="flex min-w-0 items-center gap-2.5">
              <EditableTitle run={run} beginRename={beginRename} details={simple} />
              {/* The status word, open states only (Proposal 7). On phones it leads line 2. */}
              {statusLabel && !simple ? <StatusChip label={statusLabel} className="max-md:hidden" /> : null}
              {/* A closed task keeps a word too — quiet text, not a pill (calm when done). */}
              {quietWord && !simple ? <QuietStatusWord word={quietWord} title={idleClosedDetail(run)} className="max-md:hidden" /> : null}
              {simple && run.branch && !chrome?.lead ? <span className="min-w-0 shrink text-xs text-muted-foreground"><CopyBranchChip branch={run.branch} /></span> : null}
              {/* No "+ Tag" in the simple header: the ⋯ menu's Tags… mounts the picker for as long as it is open. */}
              {simple && tagsOpen ? <span className="text-xs text-muted-foreground"><RunTagsEditor run={run} open onOpenChange={setTagsOpen} /></span> : null}
              {/* In the title row so a folded header still shows it (main had it here). */}
              <ImpactChip run={run} />
              {/* A folded desktop header hides the meta line that holds the tag editor: keep the tags in sight. */}
              {collapsed ? <RunTagChips tags={run.tags} max={3} className="max-md:hidden shrink-0" /> : null}
            </span>
            </span>
            <span className="ml-auto flex shrink-0 items-center gap-2">
              <HeaderActions run={run} actions={actions} newView={newView} tab={tab} onRename={() => beginRename.current()} onTags={() => {
                if (collapsed) setCollapsed(false)
                setTagsOpen(true)
              }} />
              {/* Desktop: fold the meta row and the step rail away, leaving the title and the
                  tabs — the minimalist view short of full screen. Phones keep every line. */}
              {!newView ? (
                <IconTooltip label={collapsed ? 'Expand header' : 'Collapse header'}>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    data-action="collapse-header"
                    className="hidden text-muted-foreground md:inline-flex"
                    aria-label={collapsed ? 'Expand header' : 'Collapse header'}
                    aria-expanded={!collapsed}
                    onClick={() => setCollapsed(!collapsed)}
                  >
                    {collapsed ? <ChevronsUpDownIcon aria-hidden="true" /> : <ChevronsDownUpIcon aria-hidden="true" />}
                  </Button>
                </IconTooltip>
              ) : null}
              {!newView ? headerActions : null}
              {simple && chrome?.trail ? chrome.trail : null}
              {/* On a Classic phone the chevron reveals the rest of the metadata (#765). */}
              {!newView ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  data-action="toggle-run-details"
                  className="text-muted-foreground md:hidden"
                  aria-label={detailsOpen ? 'Hide run details' : 'Show run details'}
                  aria-controls={detailsId}
                  aria-expanded={detailsOpen}
                  onClick={toggleDetails}
                >
                  <ChevronDownIcon aria-hidden="true" className={cn('transition-transform', detailsOpen && 'rotate-180')} />
                </Button>
              ) : null}
            </span>
          </div>

          {/* `md:hidden` rather than unmounting: the phone line is unaffected, and the folded rows
              leave the desktop accessibility tree instead of lingering as invisible chips. */}
          {simple ? null : <div id={detailsId} data-slot="run-header-details" className={collapsed ? 'md:hidden' : undefined}>
            <MetaRow
              run={run}
              references={refs.references}
              statusLabel={statusLabel}
              quietWord={quietWord}
              detailsOpen={detailsOpen}
              planTally={planTally}
              budget={budget}
              // `capabilities?.`: this header is rendered against minimal health payloads (a
              // `{defaultRunner}`-only answer is pinned by its own test), so every capability read
              // here tolerates an absent object. Absent stays fail-closed — the chip degrades to
              // text rather than linking into a disabled view.
              automationsAvailable={health.data?.capabilities?.automations === true}
              tags={<RunTagsEditor run={run} open={tagsOpen} onOpenChange={setTagsOpen} />}
            />
          </div>}
          {/* Status, not metadata: "this run wakes itself up at 14:20" belongs with the chip. */}
          <MonitoringSchedule run={run} />
          {/* Who ordered this task, and what it dispatched, are what the run IS doing right now. */}
          <DispatchParentLine run={run} />
          {simple ? null : <DispatchChildrenLine run={run} />}

          {simple ? null : <div data-slot="run-tabs" className="mt-1.5 flex items-end gap-1 overflow-x-auto md:mt-2.5 md:overflow-x-visible">
            {tabs ?? <FallbackTabs run={run} tab={tab} notesTab={!newView} terminalAvailable={health.data?.capabilities?.terminal === true} />}
            <HarnessTabs run={run} tab={tab} />
          </div>}

          {/* The rail earns its row only when it has more to say than "k of n done" (line 2). */}
          {!newView && !hideWorkflowProgress && (harnessRun ? run.steps.length > 0 : railWanted(run.steps)) ? (
            <div className={cn('border-t border-border pt-1 pb-0 md:pt-2 md:pb-1', collapsed && 'md:hidden')}>
              <WorkflowSteps runId={run.id} steps={orderedSteps ?? run.steps} overlay={harnessRun} closedAs={runClosure(run)} />
            </div>
          ) : null}
        </div>}

        <RunConfirmDialog
          run={run}
          confirming={actions.confirming}
          lifecycleDelete={actions.lifecycleDelete}
          onOpenChange={(open) => !open && actions.setConfirming(null)}
          onConfirm={(kind) => (kind === 'delete' ? actions.delete.mutate() : actions.cancel.mutate())}
        />
        {actions.worktreeRemovalOpen ? (
          <TaskWorktreeRemovalDialog key={run.id} run={run} pending={actions.removeWorktree.isPending}
            onClose={() => actions.setWorktreeRemovalOpen(false)} onConfirm={() => actions.removeWorktree.mutate()} />
        ) : null}
      </header>
    </ReferenceStatusProvider>
  )
}

/** The harness ledger page (spec 2026-07-23-harness-orchestration): Review for every harness run. */
function HarnessTabs({ run, tab }: { run: ApiRun; tab: RunTab }) {
  if (!run.harness) return null
  return (
    <TabLink to={`/tasks/${run.id}/review`} active={tab === 'review'}>
      Review
    </TabLink>
  )
}

/**
 * The status word beside the title — only while the state is still open (Proposal 7: "the word
 * appears only when the dot alone would be ambiguous"). A finished task has its neutral dot and
 * no word. Exported because it IS the grammar: a table test pins every status.
 */
export function statusChipLabel(run: ApiRun, queuePosition?: number): string | null {
  const attention = deriveAttention(run)
  const lifecycle = run.worktreeLifecycle
  // Closed after inactivity is a quiet word, never a chip (task-state rule, prototype `task-reopen`).
  if (isClosedAfterInactivity(run)) return null
  if (lifecycle?.needsAttention || lifecycle?.activeOperationId) return sentence(attention.label)
  // Its own PR merged or closed: done, the PR chip says how (`supersedingPrEnd`).
  if (supersedingPrEnd(run)) return null
  // Parked for a usage-limit reset: an appointment, not an outcome.
  if (run.status === 'failed' && run.autoResumeAt) return 'Scheduled'
  if (isAwaitingAnswer(run)) return 'Asked'
  if (isIdleClosed(run)) return null
  switch (run.status) {
    case 'review':
      return 'Needs review'
    case 'waiting':
      if (harnessReviewPending(run)) return 'Review needed'
      if (run.parked?.kind === 'auth') return 'Needs sign-in'
      return budgetStop(run) ? 'Budget reached' : 'Asked'
    case 'queued':
      return run.fallbackEpisode?.pending ? 'Switching agent' : `Queued${queuePosition !== undefined ? ` #${queuePosition}` : ''}`
    case 'running': {
      if (run.activity === 'monitoring') return 'Monitoring'
      // The step name only where there is more than one to tell apart.
      const step = run.steps.length > 1 ? run.steps[activeStepIndex(run.steps)]?.name : undefined
      return step ? `Running · ${step}` : 'Running'
    }
    case 'failed':
      return 'Failed'
    default:
      return null
  }
}

const sentence = (label: string) => label.charAt(0).toUpperCase() + label.slice(1)

/** The quiet word a CLOSED task shows where `statusChipLabel` has none: plain muted text, so the
 *  header still says how the task ended without a pill (calm when done). */
export function closedStatusWord(run: ApiRun): string | null {
  if (statusChipLabel(run) !== null) return null
  if (isClosedAfterInactivity(run)) return taskStateText('closed_after_inactivity', run)
  const prEnd = supersedingPrEnd(run)
  if (prEnd) return prEnd.state === 'merged' ? 'Merged' : 'PR closed'
  if (run.status === 'done') return 'Done'
  if (run.status === 'cancelled') return 'Cancelled'
  return null
}

/** The subtle, neutral detail an idle close may carry: a tooltip, never a status. */
export const idleClosedDetail = (run: ApiRun): string | undefined =>
  isClosedAfterInactivity(run) ? TASK_STATE_META.closed_after_inactivity.description : undefined

/** The header dot: an inactivity close is neutral and still, whatever rung `deriveAttention` gives the wait. */
export function headerAttention(run: ApiRun): ReturnType<typeof deriveAttention> {
  if (isClosedAfterInactivity(run)) return { bucket: 'none', tone: 'neutral', pulse: false, label: TASK_STATE_META.closed_after_inactivity.label.toLowerCase() }
  return deriveAttention(run)
}

function QuietStatusWord({ word, className, title }: { word: string; className?: string; title?: string }) {
  return (
    <span data-slot="run-status-word" title={title} className={cn('shrink-0 text-label text-muted-foreground', className)}>
      {word}
    </span>
  )
}

/** Which runs the reader opened the phone details for. Module-level and run-keyed, like
 *  `subtasksOpenByRun` below: a tab hop remounts the header, a run switch does not. */
const detailsOpenByRun = new Map<string, boolean>()

function StatusChip({ label, className }: { label: string; className?: string }) {
  return (
    <Pill data-status="" className={cn('shrink-0', className)}>
      {label}
    </Pill>
  )
}

/**
 * The title row's right side: the primary action, its companion, Open in… and the ⋯ menu — and
 * the git step's dialogs. A component of its own because the git step reads the PR's forge
 * status, which only a component rendered INSIDE the header's `ReferenceStatusProvider` can see.
 *
 * The ⋯ menu is rendered FROM the ⌘P palette's command list (`buildTaskCommands`, grouped by
 * `taskMenuGroups`), so the two cannot disagree about what a run offers or what it is called.
 * Unlike the old kebab it keeps what is unavailable, greyed with its reason as the hint.
 */
function HeaderActions({
  run,
  actions,
  newView,
  tab,
  onRename,
  onTags,
  menu = true,
  openInOnly = false,
}: {
  run: ApiRun
  actions: RunActions
  newView: boolean
  tab: RunTab
  /** The ⋯ menu; off in the goal view's branch strip. */
  menu?: boolean
  /** The branch strip: Open in… alone; the git steps sit on the branch list's rows (item-5a5a86). */
  openInOnly?: boolean
  onRename: () => void
  /** Opens the header's tag picker (spec 2026-11-23-task-tags § 7.3). */
  onTags: () => void
}) {
  const git = useRunGitStep(run)
  const chromeMenu = useRunHeaderChrome()?.menu
  const canTerminal = useCanOpenTerminal(run)
  const { choices, canResumeHere, open: openIn } = useRunOpenChoices(run, canTerminal)
  const terminalAvailable = useHealth().data?.capabilities?.terminal === true
  const archivedDeleteDays = useConfig().data?.archivedTaskDeleteDays
  const navigate = useNavigate()
  const routerNavigate = useRouterNavigate()
  const projectId = useActiveProjectId()
  const { state: taskLocationState } = useLocation()
  const { bindings } = useKeybindings()
  const owned = ownedTaskPr(run)
  const prUrl = owned?.url
  // Actions that send focus to another control retain that focus when the menu closes.
  const focusElsewhere = useRef(false)

  // Read at render: the bridge is published after the workspace commits, so the first paint has
  // no "Write to the agent" row and the next one does — menus are opened later than that.
  const workspace = taskWorkspaceFor(run.id)
  const acceptBlocked = useHarnessPublishBlock(run)
  const commands = buildTaskCommands(
    {
      run,
      acceptBlocked,
      canResume: canResumeHere,
      git: git.action,
      gitPending: git.pending,
      workspace,
      terminalAvailable,
      notesTab: !newView,
      openChoices: choices,
      ...(prUrl ? { prUrl } : {}),
      ...(archivedDeleteDays !== undefined ? { archivedDeleteDays } : {}),
      taskUrl: '',
    },
    {
      markRead: () => actions.markRead.mutate(),
      markUnread: () => actions.markUnread.mutate(),
      pin: () => actions.pin.mutate(),
      archive: () => actions.archive.mutate(undefined),
      rename: () => {
        focusElsewhere.current = true
        setTimeout(onRename, 0)
      },
      tags: () => {
        // Like rename: keep the menu's close from pulling focus back off the picker.
        focusElsewhere.current = true
        setTimeout(onTags, 0)
      },
      finish: () => actions.finish.mutate(),
      confirmStop: () => actions.setConfirming('cancel'),
      confirmDelete: () => actions.setConfirming('delete'),
      resumeInTerminal: () => actions.terminal.mutate(),
      removeWorktree: () => actions.setWorktreeRemovalOpen(true),
      gitAction: git.onAction,
      openIn,
      navigate: (to) => navigate(to),
      openNotes: newView && projectId
        ? () => routerNavigate(newViewTaskPath(projectId, run.id, 'notes'), { state: taskLocationState })
        : undefined,
      openUrl: (url) => window.open(url, '_blank', 'noopener,noreferrer'),
      copy: (text, what) => void copyToClipboard(text, `${what} copied`),
    },
  )
  // Resume-in-terminal is the Open in… button's on desktop; a phone has only this menu.
  const phone = useMediaQuery(PHONE_QUERY)
  const pending: Record<string, boolean> = {
    'toggle-read': actions.markRead.isPending || actions.markUnread.isPending,
    pin: actions.pin.isPending,
    archive: actions.archive.isPending,
    'remove-worktree': actions.removeWorktree.isPending,
  }

  // A surface that paints the git step itself (the new view's header button) takes it out of the
  // primary/secondary pair; unset, the header is unchanged.
  const GitSlot = useHeaderGitSlot()
  const headerGit = GitSlot ? null : git.action
  const primary = primaryRunAction(run, { git: headerGit, ...(prUrl ? { prUrl } : {}), changesShowing: tab === 'changes', harnessReviewShowing: tab === 'review' })
  const secondary = secondaryRunAction(run, primary, headerGit)
  // The composer when a Chat column shows one; else bring the chat up (the workspace) or go there.
  const toComposer = (fromMenu = false) => {
    const bridge = taskWorkspaceFor(run.id)
    if (bridge?.focusComposer) {
      if (fromMenu) focusElsewhere.current = true
      return bridge.focusComposer()
    }
    if (bridge) return bridge.openView('session')
    if (newView && projectId) return routerNavigate(newViewTaskPath(projectId, run.id, 'chat'), { state: taskLocationState })
    navigate(`/tasks/${run.id}`)
  }
  if (newView && secondary?.kind === 'continue') {
    commands.unshift({
      id: 'continue',
      group: 'actions',
      label: 'Continue',
      icon: <TextCursorInputIcon aria-hidden="true" />,
      perform: () => toComposer(true),
    })
  }
  const groups = taskMenuGroups(
    phone ? commands : commands.filter((command) => !PHONE_ONLY_MENU_COMMANDS.has(command.id)),
    newView,
  )
  const toChanges = () => {
    const bridge = taskWorkspaceFor(run.id)
    if (bridge) return bridge.openView('changes')
    navigate(`/tasks/${run.id}/changes`)
  }
  // Answer goes to the open question card; the composer only when there is no structured question (#2297).
  const toQuestion = () => {
    const bridge = taskWorkspaceFor(run.id)
    if (bridge?.focusQuestion) return bridge.focusQuestion()
    if (bridge) return toComposer()
    navigate(`/tasks/${run.id}#ask`)
  }
  const perform = (kind: Exclude<NonNullable<typeof primary>['kind'], 'git'>) => {
    switch (kind) {
      case 'answer':
        return toQuestion()
      case 'retry':
        return toComposer()
      case 'review':
        return toChanges()
      case 'harness-review':
        return navigate(`/tasks/${run.id}/review`)
      case 'open-pr':
        return primary?.kind === 'open-pr' ? window.open(primary.url, '_blank', 'noopener,noreferrer') : undefined
      case 'stop':
        return actions.setConfirming('cancel')
    }
  }

  return (
    <>
      {/* Desktop only: a phone's line 1 is the title and the ⋯, which carries all of this. */}
      {/* The new view stops from the chat composer's Stop, so the header has none; and it answers a
          question in the chat, so no Answer either (item-21aa1d). */}
      <span data-slot="run-primary-actions" className="hidden items-center gap-2 md:flex">
        {openInOnly ? null : <>
        {GitSlot ? <GitSlot run={run} git={git} /> : null}
        {primary?.kind === 'git' ? (
          <GitActions action={primary.action} pending={git.pending} variant="primary" onAction={git.onAction} />
        ) : primary && (!newView || (primary.kind !== 'open-pr' && primary.kind !== 'stop' && primary.kind !== 'answer')) ? (
          <Button
            size="sm"
            variant={primary.kind === 'stop' ? 'outline' : 'primary'}
            data-slot="run-primary"
            data-action={`primary:${primary.kind}`}
            className={cn(primary.kind === 'stop' && 'text-danger')}
            onClick={() => perform(primary.kind)}
          >
            {primary.kind === 'open-pr' ? <ExternalLinkIcon aria-hidden="true" /> : null}
            {PRIMARY_ACTION_LABELS[primary.kind]}
          </Button>
        ) : null}
        {secondary?.kind === 'git' ? (
          <GitActions action={secondary.action} pending={git.pending} onAction={git.onAction} />
        ) : secondary && (!newView || (secondary.kind !== 'continue' && secondary.kind !== 'stop')) ? (
          <Button
            size="sm"
            variant="outline"
            data-slot="run-secondary"
            data-action={`secondary:${secondary.kind}`}
            className={cn(secondary.kind === 'stop' && 'text-danger')}
            onClick={secondary.kind === 'stop' ? () => actions.setConfirming('cancel') : () => toComposer()}
          >
            {secondary.kind === 'stop' ? 'Stop' : 'Continue'}
          </Button>
        ) : null}
        </>}
        <OpenInMenuForRun run={run} choices={choices} canResume={canResumeHere} onPick={openIn} onResume={() => actions.terminal.mutate()} />
      </span>
      {/* The goal view's branch strip has no ⋯: the branch list's row menu acts on the task (item-879fef). */}
      {menu ? <DropdownMenu>
        <IconTooltip label="More actions">
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="More actions" data-slot="run-menu-trigger">
              <EllipsisIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
        </IconTooltip>
        <DropdownMenuContent
          align="end"
          data-slot="run-actions-menu"
          // Classic keeps its content-sized menu; the new view's fixed width lets prose details wrap.
          className={newView ? 'w-72 max-w-[calc(100vw-2rem)]' : 'min-w-56'}
          onCloseAutoFocus={(event) => {
            if (!focusElsewhere.current) return
            focusElsewhere.current = false
            event.preventDefault()
          }}
        >
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">{group.heading}</DropdownMenuLabel>
              {group.commands.map((command) => (
                <MenuCommand
                  key={command.id}
                  command={command}
                  wrapDetail={newView}
                  pending={pending[command.id] === true}
                  shortcut={shortcutOf(command, bindings)}
                />
              ))}
            </Fragment>
          ))}
          {chromeMenu ? (
            <>
              <DropdownMenuSeparator />
              {chromeMenu}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu> : null}
      {git.dialogs}
    </>
  )
}

/** The key printed beside a menu item: the user's own chord for it, else the palette's hint. */
function shortcutOf(command: TaskCommand, bindings: ReadonlyMap<string, string>): string | undefined {
  const chord = bindings.get(command.id)
  return chord ? formatChord(chord) : command.shortcut
}

/** One palette command as a menu row — its label, its icon (filled when the toggle is ON), its
 *  shortcut, and a second line: why a greyed row is unavailable (a `title` never shows on a
 *  disabled item), else the command's own detail. Git steps keep `data-action`. */
function MenuCommand({ command, pending, shortcut, wrapDetail = false }: { command: TaskCommand; pending: boolean; shortcut: string | undefined; wrapDetail?: boolean }) {
  const blocked = command.unavailable !== undefined
  const detail = command.unavailable ?? (command.detail ? (
    // A command line truncates (its `title` shows it whole); prose wraps in the new view's fixed-width menu.
    <span className={cn('block', command.detail.mono || !wrapDetail ? 'truncate' : 'text-pretty', command.detail.mono && 'font-mono')} title={command.detail.text}>
      {command.detail.text}
    </span>
  ) : undefined)
  return (
    <DropdownMenuItem
      data-command={command.id}
      data-action={command.id.startsWith('git:') ? command.id.slice('git:'.length) : undefined}
      variant={command.danger ? 'destructive' : 'default'}
      disabled={blocked || pending}
      detail={detail}
      aria-pressed={command.pressed !== undefined ? command.pressed : undefined}
      onSelect={() => command.perform()}
    >
      {command.pressed ? onIcon(command.icon) : command.icon}
      <span data-slot="menu-label" className="min-w-0 flex-1 truncate">{command.label}</span>
      {shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null}
    </DropdownMenuItem>
  )
}

/** The ON pattern on a toggle's icon — violet and filled, as the sidebar and the table paint it. */
function onIcon(icon: ReactNode): ReactNode {
  if (!isValidElement<{ className?: string }>(icon)) return icon
  return cloneElement(icon, { className: cn(icon.props.className, TOGGLE_ON_ICON_CLASS) })
}

/**
 * "Open in…" session takeover (#open-in): resume the session in a real terminal, open the run's
 * worktree in a local editor / Finder / terminal / agent CLI, or copy its path.
 *
 * The menu itself is the shared `OpenInMenu` (components/open-in-menu.tsx); what lives here is
 * everything run-SPECIFIC — the resume item, the `(resume)` labelling, and the copy-path row.
 * Renders when the session can be resumed OR the machine offers worktree targets (both empty in
 * hosted mode → nothing to show).
 */
function OpenInMenuForRun({
  run,
  choices,
  canResume,
  onPick,
  onResume,
}: {
  run: ApiRun
  choices: OpenInChoice[]
  canResume: boolean
  onPick: (targetId: string) => void
  onResume: () => void
}) {
  if (!canResume && choices.length === 0) return null

  const copyPath = () => {
    const path = run.worktreePath
    if (!path) return
    void writeClipboard(path)
      .then(() => toast('Worktree path copied'))
      .catch(() => toast(`Path: ${path}`))
  }

  return (
    <OpenInMenu
      choices={choices}
      onPick={onPick}
      title="Resume in a terminal, or open the worktree locally"
      leading={
        canResume ? (
          <DropdownMenuItem data-target="terminal-resume" onSelect={onResume}>
            <SquareTerminalIcon aria-hidden="true" />
            Terminal (resume session)
          </DropdownMenuItem>
        ) : null
      }
      trailing={
        run.worktreePath ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={copyPath}>
              <CopyIcon aria-hidden="true" />
              Copy worktree path
            </DropdownMenuItem>
          </>
        ) : null
      }
    />
  )
}

/** The tab row when no workspace strip is handed in: the same tabs, in the same groups
 *  (`stripGroups`), as links to each view's page. */
function FallbackTabs({ run, tab, notesTab, terminalAvailable }: { run: ApiRun; tab: RunTab; notesTab: boolean; terminalAvailable: boolean }) {
  const views = FIXED_VIEW_ORDER.filter(
    (view) => (view !== 'graph' || hasWorkflowGraph(run)) && (view !== 'terminal' || terminalAvailable),
  )
  const activeView: ViewId | 'notes' | 'review' = tab === 'preview' ? 'browser' : tab
  const groups = stripGroups(stripTabs(views, notesTab))
  return (
    <>
      {groups.map((group, index) => (
        <Fragment key={group[0]}>
          {index > 0 ? <span role="separator" aria-orientation="vertical" className="mx-1.5 mb-2.5 h-[18px] w-px shrink-0 bg-border" /> : null}
          {group.map((view) =>
            view === 'notes' ? (
              <TabLink key="notes" to={`/tasks/${run.id}/notes`} active={activeView === 'notes'}>
                Notes
              </TabLink>
            ) : (
              <TabLink key={view} to={view === 'session' ? `/tasks/${run.id}` : `/tasks/${run.id}/${VIEW_PATHS[view]}`} active={activeView === view}>
                {viewLabel(view)}
              </TabLink>
            ),
          )}
        </Fragment>
      ))}
    </>
  )
}

/**
 * The editable title (#389): a plain h1 with a pencil that only appears on hover (mockup
 * `.pencil-btn`), flipping into an inline input. Enter/blur commit through `usePatchRun`
 * (the server stores it as both `title` and `titleSummary`), Escape abandons the draft.
 * The rename machine itself is shared with the Tasks table (`components/editable-title.tsx`).
 */
function EditableTitle({ run, beginRename, details = false }: { run: ApiRun; beginRename: RefObject<() => void>; details?: boolean }) {
  const patch = usePatchRun(run.id)
  const title = runTitle(run)
  const draft = useDraft(run.id, 'title')
  const editor = useTitleEditor(title, (next) =>
    patch.mutate({ title: next }, { onError: (error) => toast(error.message, { tone: 'danger' }) }),
  )
  const drafted: TitleEditor = {
    ...editor,
    setDraft: (value) => {
      editor.setDraft(value)
      draft.setText(value)
    },
    commit: () => {
      editor.commit()
      draft.clear()
    },
    cancel: () => {
      editor.cancel()
      draft.clear()
    },
  }
  beginRename.current = editor.begin

  const begin = useRef(editor.beginWith)
  begin.current = editor.beginWith
  const editing = editor.editing
  useEffect(() => {
    if (editing || !draft.ready || !draft.hasDraft) return
    begin.current(draft.text)
  }, [draft.hasDraft, draft.ready, draft.text, editing])

  if (editor.editing) {
    return <TitleEditInput editor={drafted} className="flex-1 text-lead font-semibold" />
  }

  // New-view goal task: the title opens the task's details (branch, project, rename, usage).
  if (details) return <TaskDetailsCard run={run} title={title} onRename={editor.begin} />

  return (
    <span className="group flex min-w-0 items-center gap-1">
      <h1 className="min-w-0 truncate text-lead font-semibold" title={run.task}>
        {title}
      </h1>
      <button
        type="button"
        aria-label="Rename task"
        onClick={editor.begin}
        className="shrink-0 rounded-sm p-1 text-soft-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <PencilIcon className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  )
}

/** Copyable task branch with confirmation kept local so hovering it does not re-render MetaRow. */
function CopyBranchChip({ branch }: { branch: string }) {
  const [copied, setCopied] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (dismissTimer.current !== null) clearTimeout(dismissTimer.current)
    },
    [],
  )

  const copy = () => {
    void writeClipboard(branch)
      .then(() => {
        setCopied(true)
        setTooltipOpen(true)
        if (dismissTimer.current !== null) clearTimeout(dismissTimer.current)
        dismissTimer.current = setTimeout(() => {
          dismissTimer.current = null
          setTooltipOpen(false)
        }, 1_500)
      })
      .catch(() => toast(`Branch: ${branch}`))
  }

  return (
    <TooltipProvider>
      <Tooltip
          open={tooltipOpen}
          onOpenChange={(open) => {
            if (open && dismissTimer.current === null) setCopied(false)
            setTooltipOpen(open)
          }}
        >
          <TooltipTrigger asChild>
            <button
              type="button"
              data-slot="branch-chip"
              className="cursor-copy rounded-sm border border-border bg-card px-1.5 py-px font-mono text-meta font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              aria-label={`Copy branch name ${branch}`}
              onClick={copy}
            >
              {branch}
              <span className="sr-only" role="status">
                {copied ? 'Branch name copied' : ''}
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent>{copied ? 'Copied' : 'Copy branch name'}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

/** Line 2: workflow · k of n done · branch chip · ± · PR · issue (mockup `.l2`). Each part
 *  renders only when the record carries it — absence is absence, not a placeholder. On a phone
 *  the status word leads it, and the workflow, tally and branch step aside for the diff and the
 *  PR. The usage chip is not here: it sits under the composer (`RunUsage`). */
function MetaRow({
  run,
  references,
  statusLabel,
  quietWord,
  detailsOpen,
  planTally,
  budget,
  automationsAvailable,
  tags,
}: {
  run: ApiRun
  /** The header's resolved references (`useRunReferences`) — its PR chips are painted here. */
  references: ReturnType<typeof taskReferences>
  statusLabel: string | null
  /** A closed task's quiet word (`closedStatusWord`) — leads a phone's line 2 like the chip. */
  quietWord: string | null
  /** The phone disclosure is open: the desktop-only parts show on a phone too. */
  detailsOpen: boolean
  planTally?: { done: number; total: number }
  budget: ReturnType<typeof budgetStop>
  /** `capabilities.automations` (#801). A run launched while automations were on keeps its
   *  `run.automation` provenance forever, so the chip must survive the flag going off — as
   *  plain text, because the route it used to link to is disabled. */
  automationsAvailable: boolean
  /** The tag editor, last on the line: it wraps with the line instead of being clipped by the title. */
  tags: ReactNode
}) {
  // #526: the issue chip may be synthesized from the CEZ:ISSUE marker, and the only repository
  // such a link may name is the one on screen — never the transcript's.
  const repoBase = useProjectRepoBase()
  const activeProjectId = useActiveProjectId()
  const managersOn = useHealth().data?.capabilities?.managers === true
  // ui-state is the per-user truth; the localStorage mirror only answers until it loads.
  const servedView = useWorkspaceUiState().data?.view
  // A task shown inside the new view opens the new view's workflow page, whatever view is stored.
  const inNewView = useInNewViewShell() || isNewViewPathname(useLocation().pathname)
  const phoneOnly = 'md:hidden'
  // Behind the phone's "Show run details" until it is opened; always shown on desktop.
  const desktopOnly = detailsOpen ? undefined : 'max-md:hidden'
  const parts: ReactNode[] = []
  if (statusLabel) parts.push(<StatusChip key="status" label={statusLabel} className={phoneOnly} />)
  else if (quietWord) parts.push(<QuietStatusWord key="status" word={quietWord} title={idleClosedDetail(run)} className={phoneOnly} />)
  // `workflowLabel` so an inline chain shows its first step's name, not the bare "(planned)"
  // placeholder — which reads like a status next to the live status chip.
  // Classic opens its own workflow page; only the new view (managers on) opens `/w/workflows`.
  const chipTarget = runWorkflowChipTarget(run.workflow, {
    newView: managersOn && (inNewView || (servedView ?? storedView()) === 'new'),
    projectId: activeProjectId ?? undefined,
  })
  const ChipLink = chipTarget?.scoped ? Link : RouterLink
  parts.push(
    chipTarget ? (
      <ChipLink
        key="workflow"
        to={chipTarget.to}
        data-slot="run-workflow-chip"
        className={cn(desktopOnly, 'underline-offset-4 hover:text-foreground hover:underline')}
        title={`Open workflow ${run.workflow}`}
      >
        {workflowLabel(run)}
      </ChipLink>
    ) : (
      <span key="workflow" className={desktopOnly}>
        {workflowLabel(run)}
      </span>
    ),
  )
  if (run.steps.length > 0) {
    const tally = stepTally(run.steps)
    // On phones too: "how far along" is line 2's job on every width.
    parts.push(
      <span key="steps" data-slot="step-tally" className="tabular-nums">
        {tally.done} of {tally.total} done
      </span>,
    )
    if (tally.retries > 0) {
      parts.push(
        <span key="retries" data-slot="step-retries" className="tabular-nums">
          {tally.retries} {tally.retries === 1 ? 'retry' : 'retries'}
        </span>,
      )
    }
  }
  if (planTally) {
    // The plan dock's compact mirror (spec: "mirrored as a compact progress line in the run
    // header"). Desktop only since #764: on a phone the dock it mirrors is itself on screen.
    parts.push(
      <span key="plan" data-slot="plan-mirror" className="hidden shrink-0 tabular-nums md:inline">
        Plan {planTally.done}/{planTally.total}
      </span>,
    )
  }
  if (budget) {
    parts.push(
      <span key="budget" data-slot="budget-stop" className="shrink-0 tabular-nums">
        Spent {formatCost(budget.spent) || '$0.00'} of {formatCost(budget.ceiling) || '$0.00'}
      </span>,
    )
  }
  const branch = run.branch
  if (branch) {
    parts.push(
      <span key="branch" className={cn('contents', desktopOnly)}>
        <CopyBranchChip branch={branch} />
      </span>,
    )
  }
  // The diff, then EVERY PR the task points at, in `taskReferences` order — the same order, and
  // the same statuses, the global Tasks table paints (see `prChipNodes`).
  if (run.diffStat) parts.push(<DiffStatLabel key="diff" stat={run.diffStat} />)
  parts.push(...prChipNodes(run, references))
  const issueUrl = taskIssueUrl(run, repoBase)
  if (issueUrl && isHttpUrl(issueUrl)) {
    const number = prNumber(issueUrl)
    parts.push(
      <ReferenceChip
        key="issue"
        reference={{ kind: 'Issue', ...(number ? { number: Number(number) } : {}), url: issueUrl }}
        taskTitle={runTitle(run)}
        className={cn('h-5', desktopOnly)}
      />,
    )
  }
  if (run.automation) {
    // Provenance is history and is always shown; only the LINK is gated. Following it with the
    // capability off would land on the disabled `/automations` state, which says nothing about
    // this task.
    parts.push(
      automationsAvailable ? (
        <Link
          key="automation"
          to={`/automations/${encodeURIComponent(run.automation.automationId)}/log`}
          className={cn('rounded-sm border border-border bg-card px-1.5 py-px text-meta font-medium hover:text-foreground', desktopOnly)}
        >
          Automation
        </Link>
      ) : (
        <span
          key="automation"
          data-slot="automation-origin"
          title="Automations are off on this server (CEZ_AUTOMATIONS)"
          className={cn('rounded-sm border border-border bg-card px-1.5 py-px text-meta font-medium', desktopOnly)}
        >
          Automation
        </span>
      ),
    )
  }

  parts.push(tags)

  return (
    <div
      data-slot="run-meta"
      className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground md:mt-1.5 md:gap-y-1"
    >
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <span className={cn('text-soft-foreground', dotClass(parts, index))} aria-hidden="true">
              ·
            </span>
          ) : null}
          {part}
        </Fragment>
      ))}
    </div>
  )
}

/** Where a meta part shows: everywhere, or on one side of the `md` breakpoint only. */
type Breakpoint = 'phone' | 'desktop'
function visibleOn(part: ReactNode, breakpoint: Breakpoint): boolean {
  if (!isValidElement<{ className?: string }>(part)) return true
  const className = part.props.className ?? ''
  if (className.includes('max-md:hidden')) return breakpoint === 'desktop'
  if (/(^|\s)md:hidden/.test(className)) return breakpoint === 'phone'
  return true
}

/** The dot before `parts[index]` shows on a breakpoint only where that part AND something before
 *  it do — phone and desktop each read their own `a · b · c`, never a stray leading dot. */
function dotClass(parts: readonly ReactNode[], index: number): string | undefined {
  const shown = (breakpoint: Breakpoint) =>
    visibleOn(parts[index], breakpoint) && parts.slice(0, index).some((part) => visibleOn(part, breakpoint))
  const phone = shown('phone')
  const desktop = shown('desktop')
  if (phone && desktop) return undefined
  if (phone) return 'md:hidden'
  if (desktop) return 'max-md:hidden'
  return 'hidden'
}

/** The task's references, resolved once for the whole header so every chip — the PR chips by the
 *  git button, the issue chip in the details row — is answered by the same status batch. */
export function useRunReferences(run: ApiRun) {
  // #526: a chip may be synthesized from a CEZ:PR / CEZ:ISSUE marker, and the only repository
  // such a link may name is the one on screen — never the transcript's.
  const repoBase = useProjectRepoBase()
  // At most a handful of references here, so this is a small batch rather than a table's — but it
  // goes through the same seam, which is what keeps the header's chip and the table's chip
  // answering identically for the same PR.
  const projectId = useReferenceProjectId()
  const references = useMemo(() => taskReferences(run, repoBase), [run, repoBase])
  const requests = useMemo(
    () =>
      projectId === undefined
        ? []
        : references.map((reference) => ({
            projectId,
            kind: reference.kind,
            number: reference.number,
          })),
    [references, projectId],
  )
  return { projectId, references, requests }
}

/** The task's pull-request chips, one per PR, for the details row. */
function prChipNodes(run: ApiRun, references: ReturnType<typeof taskReferences>): ReactNode[] {
  const chips: ReactNode[] = []
  // EVERY PR the task points at, in `taskReferences` order — the same order, and the same
  // statuses, the global Tasks table paints. A task opened on someone else's PR that pushes a
  // follow-up of its own is about both; the first is on the row and all of them are one hover away.
  //
  // A reference with no URL still gets its chip, exactly as All tasks paints it: a number-only
  // reference is what a `CEZ:PR` declaration looks like before any link is scraped, and the two
  // pages read their repository from DIFFERENT places (this one from health's remote, All tasks
  // from the project registry's `repoUrl`) — so "no URL here" never means "nothing to show".
  // `ReferenceChip` degrades such a chip to inert text on its own.
  const prReferences: { kind: 'PR' | 'Issue'; number?: number; url?: string }[] = references.filter(
    (reference) => reference.kind === 'PR',
  )
  // The one PR `taskReferences` cannot express: a forge URL whose last segment is not a number
  // (`taskPrUrl`'s own tolerance — an unrecognized forge still gets a working link, just without
  // a number cezar would be inventing). Gated on that URL not being listed already, NOT on there
  // being no PRs at all: a forge whose PR URLs do not end in a number (#847's GitLab adapter)
  // would otherwise have a `prNumber` chip standing in front of a link that never rendered.
  const prUrl = taskPrUrl(run)
  if (prUrl && isHttpUrl(prUrl) && !prReferences.some((reference) => reference.url === prUrl)) {
    prReferences.push({ kind: 'PR', url: prUrl })
  }
  const [first] = prReferences
  if (!first) return chips
  // The strongest PR on the row, the rest behind a `+N` — the All tasks table's cell, with the
  // same component, so the two pages show a task's PRs the same way.
  chips.push(
    <span key="pr" data-slot="run-pr-refs" className="flex flex-nowrap items-center gap-1">
      <ReferenceChip
        reference={first}
        taskTitle={runTitle(run)}
        className="h-5 shrink-0"
        // Shown only on a chip that IS conflicting — the chip decides that, being the thing that
        // knows — and mounted only while its panel is open. The same component the Tasks table
        // hands its chips, so both send the same prompt on the same seam.
        conflictAction={<ResolveConflictsButton run={run} prNumber={first.number} />}
      />
      {prReferences.length > 1 ? (
        <ReferenceOverflow
          references={prReferences}
          taskTitle={runTitle(run)}
          hidden={prReferences.length - 1}
          conflictActionFor={(reference) => <ResolveConflictsButton run={run} prNumber={reference.number} />}
        />
      ) : null}
    </span>,
  )
  return chips
}

/**
 * "Dispatched by <parent>" — one row linking a dispatched task back to the task that ordered it
 * (spec `.ai/specs/2026-09-10-dispatch.md`).
 *
 * Provenance, so it renders whether or not `capabilities.dispatch` is still on: a run created by
 * a dispatch keeps its `dispatch.parentRunId` forever, and hiding the line on a server that later
 * turned the flag off would leave a thread that cannot explain who ordered it. The parent's TITLE
 * comes from the run list this page already holds; a parent outside that list (another project,
 * or pruned) still gets its link, labelled by its id.
 */
function DispatchParentLine({ run }: { run: ApiRun }) {
  const parentRunId = run.dispatch?.parentRunId
  const runs = useRuns(undefined, parentRunId !== undefined)
  if (parentRunId === undefined) return null
  const parent = (runs.data ?? []).find((candidate) => candidate.id === parentRunId)
  const attention = parent ? deriveAttention(parent) : null
  return (
    <div
      data-slot="dispatch-parent-line"
      className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden text-xs text-muted-foreground"
    >
      <span className="shrink-0">Dispatched by</span>
      <Link
        to={`/tasks/${parentRunId}`}
        data-slot="dispatch-parent"
        data-run-id={parentRunId}
        className="inline-flex min-w-0 items-center gap-1.5 truncate hover:text-foreground"
      >
        {attention ? <StatusDot tone={attention.tone} pulse={attention.pulse} /> : null}
        <span className="truncate">{parent ? runTitle(parent) : parentRunId}</span>
      </Link>
    </div>
  )
}

/** Above this many dispatched children the Subtasks list starts COLLAPSED. Four chips is roughly
 *  the one row the line was drawn as; a gauntlet parent with a hundred of them wrapped into a wall
 *  that owned the viewport and pushed the transcript off screen — the very thing the original
 *  "deliberately one row" note meant to prevent — so past that row the reader opts in instead. */
const SUBTASKS_OPEN_BY_DEFAULT_MAX = 4

/** Which runs the reader has opened (or closed) the Subtasks list for. Module-level and run-keyed:
 *  a Session → Changes hop remounts this header and plain `useState` would forget the choice,
 *  while run A → run B does NOT remount and `useState` would carry A's choice into B.
 *  Session-lifetime only; nothing persisted. */
const subtasksOpenByRun = new Map<string, boolean>()

/**
 * "Subtasks — <child> · <child> …" — the tasks this one dispatched, behind a disclosure.
 *
 * Derived from the run list this page already holds rather than fetched: a child's link is its
 * id and its dot is its status, both of which `useRuns()` carries and keeps live over the run
 * stream. Nothing renders for a run that dispatched nothing — which is every run on a server
 * that never turned dispatch on.
 *
 * Bounded three ways, because a dispatching parent's child count is unbounded:
 *  - past `SUBTASKS_OPEN_BY_DEFAULT_MAX` the list starts closed, and the summary row carries the
 *    count plus a per-status tally, so a collapsed list still answers "how is the fan-out going";
 *  - open, it scrolls at `max-h-28` (~5 wrapped rows) instead of growing without limit;
 *  - closed, the links leave the DOM rather than hiding visually — no invisible-but-focusable
 *    links in the tab order.
 */
function DispatchChildrenLine({ run }: { run: ApiRun }) {
  const runs = useRuns()
  const [, bumpSubtasks] = useReducer((n: number) => n + 1, 0)
  const listId = useId()
  const children = (runs.data ?? []).filter(
    (candidate) => candidate.dispatch?.parentRunId === run.id,
  )
  if (children.length === 0) return null
  const open = subtasksOpenByRun.get(run.id) ?? children.length <= SUBTASKS_OPEN_BY_DEFAULT_MAX
  const toggle = () => {
    subtasksOpenByRun.set(run.id, !open)
    bumpSubtasks()
  }
  return (
    <div data-slot="dispatch-children" className="mt-1 min-w-0 text-xs text-muted-foreground">
      <button
        type="button"
        data-slot="dispatch-children-toggle"
        aria-controls={listId}
        aria-expanded={open}
        onClick={toggle}
        className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden hover:text-foreground"
      >
        <ChevronDownIcon
          aria-hidden="true"
          className={cn('size-3 shrink-0 transition-transform', !open && '-rotate-90')}
        />
        <span className="shrink-0">Subtasks</span>
        <span data-slot="dispatch-children-count" className="shrink-0 tabular-nums">
          {children.length}
        </span>
        <SubtaskTally subtasks={children} />
      </button>
      {open ? (
        <div
          id={listId}
          data-slot="dispatch-children-list"
          className="mt-0.5 flex max-h-28 min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 overflow-y-auto overscroll-contain pl-[1.125rem]"
        >
          {children.map((child) => {
            const attention = deriveAttention(child)
            return (
              <Link
                key={child.id}
                to={`/tasks/${child.id}`}
                data-slot="dispatch-child"
                data-run-id={child.id}
                title={`${runTitle(child)} — ${attention.label}`}
                className="inline-flex max-w-52 items-center gap-1.5 truncate hover:text-foreground"
              >
                <StatusDot tone={attention.tone} pulse={attention.pulse} />
                <span className="truncate">{runTitle(child)}</span>
              </Link>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

/**
 * "3 running · 1 needs you · 20 done" — the children's statuses, counted, in attention order.
 *
 * What makes the collapsed state honest: the point of the row is the fan-out's health, and a bare
 * "Subtasks 100" hides precisely the child that stopped to ask something. Ordered by the canonical
 * `ATTENTION_RANK` (and grouped by `deriveAttention`'s own label) so the rung that wants a human
 * is read first, never buried behind the done pile.
 */
function SubtaskTally({ subtasks }: { subtasks: ApiRun[] }) {
  const byLabel = new Map<string, { tone: AttentionTone; pulse: boolean; rank: number; count: number }>()
  for (const child of subtasks) {
    const attention = deriveAttention(child)
    const seen = byLabel.get(attention.label)
    if (seen) {
      seen.count += 1
      continue
    }
    byLabel.set(attention.label, {
      tone: attention.tone,
      pulse: attention.pulse,
      rank: ATTENTION_RANK[attention.bucket],
      count: 1,
    })
  }
  const tally = [...byLabel.entries()].sort(([, a], [, b]) => a.rank - b.rank || b.count - a.count)
  return (
    <span data-slot="dispatch-children-tally" className="flex min-w-0 items-center gap-2 overflow-hidden">
      {tally.map(([label, group]) => (
        <span key={label} className="inline-flex shrink-0 items-center gap-1">
          <StatusDot tone={group.tone} pulse={group.pulse} />
          <span className="tabular-nums">{group.count}</span>
          <span>{label}</span>
        </span>
      ))}
    </span>
  )
}

function MonitoringSchedule({ run }: { run: ApiRun }) {
  if (run.status !== 'running' || run.activity !== 'monitoring') return null
  if (run.monitoringWakeCapReached) {
    return (
      <p data-slot="monitoring-schedule" role="status" className="mt-1 text-xs text-muted-foreground">
        Automatic checks paused — 40/40 reached
      </p>
    )
  }
  const wakeAt = run.monitoringWakeAt ? new Date(run.monitoringWakeAt) : null
  const validWakeAt = wakeAt && Number.isFinite(wakeAt.getTime()) ? wakeAt : null
  if (!validWakeAt) {
    return (
      <p data-slot="monitoring-schedule" role="status" className="mt-1 text-xs text-muted-foreground">
        Parked — no automatic check scheduled
      </p>
    )
  }
  const label = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'long',
  }).format(validWakeAt)
  return (
    <p data-slot="monitoring-schedule" role="status" className="mt-1 text-xs text-muted-foreground">
      Next automatic check{' '}
      <time dateTime={run.monitoringWakeAt} className="font-medium text-foreground">
        {label}
      </time>
    </p>
  )
}

const HEADER_COLLAPSED_KEY = 'cez:run-header-collapsed'

/** Whether the desktop header is folded — one answer for every task, kept in this browser. */
function useHeaderCollapsed(): [boolean, (next: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(HEADER_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const update = (next: boolean) => {
    setCollapsed(next)
    try {
      if (next) window.localStorage.setItem(HEADER_COLLAPSED_KEY, '1')
      else window.localStorage.removeItem(HEADER_COLLAPSED_KEY)
    } catch {
      // A browser without storage still folds for this visit.
    }
  }
  return [collapsed, update]
}
