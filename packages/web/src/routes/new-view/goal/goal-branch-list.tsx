import { ChevronDownIcon, ChevronUpIcon, GitBranchIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'

import { ReferenceChip } from '@/components/reference-chip'
import { groupGoalBranches, liveAfterPrEnd, type GoalBranchRow, type ReferenceStatus } from '@open-mercato/cezar-api-client'
import { TASK_STATE_META } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { goalTaskPath } from '../paths'
import { cancelBranchPrefetch, usePrefetchBranch, usePreloadBranchPane } from './prefetch-branch'
import { useBusyTerminals } from '../task/branch-terminal'
import { GoalBranchAction, GoalBranchProposeMerge } from './goal-branch-action'
import { GoalBranchMenu, useOpeningPr } from './goal-branch-menu'
import type { GoalTask } from './goal-data'
import { goalPrKey } from './goal-tasks'
import { queueWaitAction, queueWaitLabel, queueWaitShort } from '@/lib/queue-wait-label'
import { useStartRunNow } from '@/routes/task-thread/use-start-run-now'

/** A branch's one name in the new view: its task's title, else the git branch (item-879fef). */
export function branchTitle(task: { title?: string | undefined; branch?: string | undefined }): string {
  return task.title?.trim() || task.branch || ''
}

export { groupGoalBranches, type GoalBranchRow }

const LIVE_STATES = new Set<GoalTask['taskState']>(['queued', 'in_progress', 'waiting_on_you'])

/**
 * What keeps a goal from being done (R5), one name per branch: a PR not merged or closed, a live or
 * waiting task, a branch with commits and no PR. A task with no commits yet is named by its title.
 */
export function openGoalBranches(tasks: readonly GoalTask[], prStatuses: ReadonlyMap<string, ReferenceStatus> = new Map()): string[] {
  const names: string[] = []
  const inRow = new Set<string>()
  for (const row of groupGoalBranches(tasks)) {
    for (const task of row.allTasks) inRow.add(`${task.projectId}/${task.runId}`)
    const { task } = row
    const status = task.prNumber !== undefined ? prStatuses.get(goalPrKey(task)) ?? task.prStatus : undefined
    const ended = status === 'merged' || status === 'closed' || (task.prNumber === undefined && task.landed === true)
    const live = row.allTasks.some((entry) => !entry.archived && LIVE_STATES.has(entry.taskState))
    if (!ended || live) names.push(task.branch || branchTitle(task))
  }
  for (const task of tasks) {
    if (task.archived || task.leadRunId || inRow.has(`${task.projectId}/${task.runId}`) || !LIVE_STATES.has(task.taskState)) continue
    names.push(branchTitle(task))
  }
  return names
}

/** The row's own task works again after its PR ended (the chat chip reads the same rule). */
const isLiveRow = (row: GoalBranchRow) => liveAfterPrEnd(row.task)

/**
 * A row's work is over (merged/closed PR, or landed without a PR): it folds into Closed. A task
 * continued after its PR merged is live again and stays open.
 */
export function isClosedBranch(row: GoalBranchRow, prStatuses: ReadonlyMap<string, ReferenceStatus>): boolean {
  const { task } = row
  if (isLiveRow(row)) return false
  if (task.prNumber === undefined) return task.landed === true
  const status = prStatuses.get(goalPrKey(task)) ?? task.prStatus
  return status === 'merged' || status === 'closed'
}

/**
 * The panel's two parts (panel variant A): live branches, newest first, then the folded Closed
 * group. Folded, Closed still shows the branch open beside the chat, alone and selected.
 */
export function splitClosedBranches(rows: readonly GoalBranchRow[], prStatuses: ReadonlyMap<string, ReferenceStatus>, open: string | undefined) {
  const live = rows.filter((row) => !isClosedBranch(row, prStatuses))
  const closed = rows.filter((row) => isClosedBranch(row, prStatuses))
  const openClosed = open === undefined ? undefined : closed.find((row) => rowHas(row, open))
  return { live, closed, openClosed }
}

// Above the card's stretched link: only PR chips, links and buttons take clicks; the rest (branch
// name, Opening PR…, Queued text) falls through to the link.
const LINE = 'pointer-events-none relative z-10 flex min-w-0 flex-wrap items-center gap-2 px-3 pt-2 pb-3 [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_[data-slot=pr-chip]]:pointer-events-auto'

const rowHas = (row: GoalBranchRow, key: string) => row.allTasks.some((t) => `${t.projectId}/${t.runId}` === key)

type ListProps = {
  tasks: readonly GoalTask[]
  workspaceId: string
  goalId: string
  prStatuses: ReadonlyMap<string, ReferenceStatus>
  /** The branch shown beside the chat, `projectId/runId`. */
  open?: string | undefined
  otherGoals?: ReadonlyArray<{ id: string; title: string }>
  onMove?: (task: GoalTask, targetGoalId: string) => void
  /** The open branch was archived or deleted from its menu. */
  onClosed?: () => void
  /** The ⋯'s Go to the message. */
  onGoToMessage?: ((messageId: string) => void) | undefined
}

/**
 * The new view's goal panel (item-879fef, panel variant A): one row per real branch/PR — its name,
 * and its PR (or, before one, its branch) on a line under it. Read-only review tasks fold under
 * their PR's row, tasks with no branch changes and no PR are omitted, and merged or closed PRs
 * fold into Closed at the bottom. A row opens the branch beside the goal chat; its ⋯ acts on the
 * task without opening it.
 */
export function GoalBranchList(props: ListProps) {
  const { tasks, prStatuses, open } = props
  const branches = useMemo(() => groupGoalBranches(tasks), [tasks])
  const { live, closed, openClosed } = useMemo(() => splitClosedBranches(branches, prStatuses, open), [branches, prStatuses, open])
  const [closedOpen, setClosedOpen] = useState(false)
  usePreloadBranchPane(branches.length > 0)
  // A dot on a branch whose terminal is running something, even while it is closed (item-7bc3d4).
  // Only rows on show ask: each read is a request polled every 10 s, and Closed can hold dozens.
  const shown = closedOpen ? branches : openClosed ? [...live, openClosed] : live
  const busy = useBusyTerminals(useMemo(() => shown.map((row) => row.task), [shown]))
  const row = (entry: GoalBranchRow) => <BranchRow key={entry.key} row={entry} busy={busy} {...props} />

  return (
    <section aria-labelledby="goal-branches-heading" data-slot="goal-branches" className="flex min-w-0 flex-col gap-0.5">
      <h3 id="goal-branches-heading" className="sr-only">Branches</h3>
      {branches.length === 0 ? (
        <p data-slot="goal-branches-empty" className="px-3 py-1 text-meta text-muted-foreground">No branches yet. Tasks this goal starts show up here.</p>
      ) : null}
      {/* Every row, card or not, has the same insets; the gap keeps each card apart (item-4b5707). */}
      <ul className="flex min-w-0 flex-col gap-1.5">{live.map(row)}</ul>
      {closed.length > 0 ? (
        <div data-slot="goal-branches-closed" className="mt-2 flex min-w-0 flex-col gap-1.5">
          <button
            type="button"
            data-slot="goal-branches-closed-toggle"
            aria-expanded={closedOpen}
            title="Merged or closed pull requests"
            onClick={() => setClosedOpen(!closedOpen)}
            className="flex items-center justify-between rounded-md px-3 py-1 text-meta font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            Closed
            <span className="flex items-center gap-1 font-normal tabular-nums">
              {closed.length}
              {closedOpen ? <ChevronUpIcon aria-hidden="true" className="size-3.5" /> : <ChevronDownIcon aria-hidden="true" className="size-3.5" />}
            </span>
          </button>
          {closedOpen ? <ul className="flex min-w-0 flex-col gap-1.5">{closed.map(row)}</ul>
            : openClosed ? <ul data-slot="goal-branches-closed-open" className="flex min-w-0 flex-col gap-1.5">{row(openClosed)}</ul> : null}
        </div>
      ) : null}
    </section>
  )
}

function BranchRow({ row, busy, workspaceId, goalId, prStatuses, open, otherGoals = [], onMove, onClosed, onGoToMessage }: ListProps & { row: GoalBranchRow; busy: ReadonlySet<string> }) {
  const { task } = row
  const key = `${task.projectId}/${task.runId}`
  const selected = open !== undefined && rowHas(row, open)
  const status = task.prNumber ? prStatuses.get(goalPrKey(task)) : undefined
  const openingPr = useOpeningPr(task)
  const working = row.allTasks.some((entry) => !entry.archived && (entry.status === 'running' || entry.status === 'queued'))
  // The shimmering title already says it works; only a queued wait gets a line saying why.
  const progress = task.status === 'queued' ? <QueuedWord task={task} /> : null
  // Continued after its PR merged or closed: new work on the branch, the ended PR kept beside it.
  const currentStatus = status ?? task.prStatus
  const resumed = task.prNumber !== undefined && (currentStatus === 'merged' || currentStatus === 'closed') && isLiveRow(row)
  const history = [
    ...(resumed ? [{ number: task.prNumber!, url: task.prUrl, status: currentStatus, title: task.prTitle }] : []),
    ...(task.earlierPrs ?? []),
  ]
  const prNumber = resumed ? undefined : task.prNumber
  // No PR yet: the line under the title names the branch; Create PR sits in the ⋯ menu (R7).
  const branchLine = !prNumber && (openingPr || resumed || (task.branch && (task.hasBranchChanges === true || task.hasWorktree === true)))
  const earlier = history.map((pr) => (
    <span key={pr.number} data-slot="goal-branch-earlier-pr" className="inline-flex opacity-75">
      <ReferenceChip
        reference={{ kind: 'PR', number: pr.number, ...(pr.url ? { url: pr.url } : {}) }}
        projectId={task.projectId}
        taskTitle={pr.title ?? task.title}
        {...(pr.status ? { status: pr.status } : {})}
        compact
        className="bg-background text-label"
      />
    </span>
  ))
  const prefetch = usePrefetchBranch()
  const warm = () => prefetch(task)
  return (
    <li data-slot="goal-branch-row" data-selected={selected || undefined} className={cn('group/row relative rounded-lg hover:bg-muted/50', selected && 'bg-muted ring-1 ring-border hover:bg-muted')}>
      <Link
        to={goalTaskPath(workspaceId, goalId, task.projectId, task.runId)}
        aria-current={selected ? 'page' : undefined}
        data-slot="goal-branch-link"
        onPointerEnter={warm}
        onFocus={warm}
        onPointerLeave={(event) => { if (!event.currentTarget.matches(':focus-visible')) cancelBranchPrefetch(task.runId) }}
        onBlur={() => cancelBranchPrefetch(task.runId)}
        title={`${branchTitle(task)} · ${TASK_STATE_META[task.taskState].label}`}
        // Its ::after stretches over the whole card, so a click anywhere opens the task (one focus stop).
        className={cn("flex min-h-11 min-w-0 items-center rounded-lg py-2.5 pr-11 pl-3 outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50", (prNumber || branchLine) && 'min-h-0 pb-0')}
      >
        <span data-slot="goal-branch-name" className={cn('min-w-0 flex-1 truncate text-label text-foreground', working && 'shimmer working-shimmer')}>{branchTitle(task)}</span>
        {working ? <span data-slot="goal-branch-working" className="sr-only">, working</span> : null}
        {busy.has(key) ? (
          <span data-slot="goal-branch-terminal-dot" title="A command is running in its terminal" className="ml-2 size-1.5 shrink-0 rounded-full bg-success">
            <span className="sr-only">Terminal running</span>
          </span>
        ) : null}
      </Link>
      {prNumber && !openingPr ? (
        // Its own line under the title, outside the row's link: the chip is a link to the PR.
        <div data-slot="goal-branch-pr" className={LINE}>
          <ReferenceChip
            reference={{ kind: 'PR', number: prNumber, ...(task.prUrl ? { url: task.prUrl } : {}) }}
            projectId={task.projectId}
            taskTitle={task.prTitle ?? task.title}
            {...(status ? { status } : {})}
            compact
            className="bg-background text-label"
          />
          <GoalBranchProposeMerge task={task} status={status} workspaceId={workspaceId} goalId={goalId} onGoToMessage={onGoToMessage} />
          <GoalBranchAction task={task} status={status} />
          {working ? progress : null}
          {earlier}
        </div>
      ) : branchLine ? (
        <div data-slot="goal-branch-pr" className={LINE}>
          {openingPr ? (
            <span data-slot="goal-branch-opening-pr" className="text-meta text-foreground"><span className="shimmer working-shimmer">Opening PR…</span></span>
          ) : (
            <span data-slot="goal-branch-ref" title="No pull request yet" className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 font-mono text-meta text-foreground">
              <GitBranchIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
              <span className="truncate">{task.branch}</span>
            </span>
          )}
          {working && !openingPr ? progress : null}
          {earlier}
        </div>
      ) : null}
      {/* Beside the link, never inside it: opening the menu does not open the branch. */}
      <span className="absolute top-2.5 right-2.5 z-10 flex">
        <GoalBranchMenu
          task={task}
          workspaceId={workspaceId}
          goalId={goalId}
          open={selected}
          onClosed={() => onClosed?.()}
          otherGoals={otherGoals}
          onMove={(moved, target) => onMove?.(moved, target)}
          onGoToMessage={onGoToMessage}
        />
      </span>
    </li>
  )
}

function QueuedWord({ task }: { task: GoalTask }) {
  const startNow = useStartRunNow(task.runId, task.projectId)
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-meta text-muted-foreground">
      <span data-slot="goal-branch-queued" title={queueWaitLabel(task.queueWaitReason)} className="inline-flex min-w-0 items-center gap-1">
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_var(--color-soft-foreground)]" />
        <span className="truncate">Queued · {queueWaitShort(task.queueWaitReason)}</span>
      </span>
      {queueWaitAction(task.queueWaitReason) === 'start-now' ? (
        <button
          type="button"
          data-slot="goal-branch-start-now"
          title="Start this task now, over the parallel-task limit"
          // Stays disabled after success until the run leaves `queued` (a re-click would 409).
          disabled={startNow.isPending || startNow.isSuccess}
          onClick={() => startNow.mutate()}
          className="shrink-0 rounded-sm text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          Start now
        </button>
      ) : null}
    </span>
  )
}
