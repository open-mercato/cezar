import { useMemo } from 'react'
import { Link } from 'react-router'

import { ReferenceChip } from '@/components/reference-chip'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'
import { TASK_STATE_META } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { goalTaskPath } from '../paths'
import { useBusyTerminals } from '../task/branch-terminal'
import { branchNeed, GoalBranchAction } from './goal-branch-action'
import { GoalBranchMenu } from './goal-branch-menu'
import type { GoalTask } from './goal-data'
import { isReviewTask } from './goal-panel'
import { goalPrKey } from './goal-tasks'

const FIX_REVIEW_TITLE_RE = /^fix review\b/i

/** A branch's one name in the new view: its task's title, else the git branch (item-879fef). */
export function branchTitle(task: { title?: string | undefined; branch?: string | undefined }): string {
  return task.title?.trim() || task.branch || ''
}

export interface GoalBranchRow {
  /** Stable key: `${projectId}#${prNumber}` for PR-backed branches, else `${projectId}:${branch}`. */
  key: string
  /** Representative implementing task for this branch/PR. */
  task: GoalTask
  /** Folded review tasks on the same PR, newest first. */
  reviews: GoalTask[]
  /** Every non-archived task folded into this row, newest first. */
  allTasks: GoalTask[]
  /** Newest activity across folded tasks, used to sort rows newest first. */
  lastActivityAt: string
}

const byNewest = (a: GoalTask, b: GoalTask) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt)

function pickBranchMain(candidates: readonly GoalTask[]): GoalTask | undefined {
  return (
    candidates.find((t) => t.hasBranchChanges === true && !FIX_REVIEW_TITLE_RE.test(t.title.trim())) ??
    candidates.find((t) => t.hasBranchChanges === true) ??
    candidates.find((t) => t.hasBranchChanges !== false && !FIX_REVIEW_TITLE_RE.test(t.title.trim())) ??
    candidates.find((t) => t.hasBranchChanges !== false) ??
    candidates.find((t) => !FIX_REVIEW_TITLE_RE.test(t.title.trim())) ??
    candidates[0]
  )
}

/**
 * Collapses goal tasks into one row per real branch/PR:
 * - Tasks sharing a PR fold into one row led by the implementing task; review tasks fold under it.
 * - Review-only PRs (no implementing branch with changes) are omitted.
 * - Tasks without a PR appear only when they are non-review branches that are not known empty.
 */
export function groupGoalBranches(tasks: readonly GoalTask[]): GoalBranchRow[] {
  const byPr = new Map<string, GoalTask[]>()
  const byBranch = new Map<string, GoalTask[]>()
  for (const task of tasks) {
    if (task.archived) continue
    // Only tasks filed under this goal (or dispatched children of one) belong in its branch list.
    if (task.viaItem && !task.leadRunId) continue
    if (task.prNumber !== undefined) {
      const prKey = goalPrKey(task)
      const bucket = byPr.get(prKey)
      if (bucket) bucket.push(task)
      else byPr.set(prKey, [task])
    } else if (task.branch) {
      const branchKey = `${task.projectId}:${task.branch}`
      const bucket = byBranch.get(branchKey)
      if (bucket) bucket.push(task)
      else byBranch.set(branchKey, [task])
    }
  }

  const rows: GoalBranchRow[] = []
  for (const [prKey, bucket] of byPr) {
    const sorted = [...bucket].sort(byNewest)
    const nonReviewWithBranch = sorted.filter((t) => Boolean(t.branch) && !isReviewTask(t))
    const reviews = sorted.filter((t) => isReviewTask(t))
    const main =
      pickBranchMain(nonReviewWithBranch) ??
      reviews.find((t) => Boolean(t.branch) && t.hasBranchChanges === true)
    if (!main) continue
    rows.push({
      key: prKey,
      task: main,
      reviews: reviews.filter((t) => t.runId !== main.runId || t.projectId !== main.projectId),
      allTasks: sorted,
      lastActivityAt: sorted[0]!.lastActivityAt,
    })
  }

  for (const [branchKey, bucket] of byBranch) {
    const sorted = [...bucket].sort(byNewest)
    const eligible = sorted.filter((t) => {
      if (t.hasBranchChanges === false) return false
      if (isReviewTask(t) && t.hasBranchChanges !== true) return false
      return true
    })
    const main = pickBranchMain(eligible)
    if (!main) continue
    rows.push({
      key: branchKey,
      task: main,
      reviews: [],
      allTasks: sorted,
      lastActivityAt: sorted[0]!.lastActivityAt,
    })
  }

  return rows.sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))
}

function branchReviewSummary(reviews: readonly GoalTask[]): { task: GoalTask; label: string; tone: 'active' | 'attention' | 'danger' | 'muted' } | undefined {
  if (reviews.length === 0) return undefined
  const waiting = reviews.find((t) => t.taskState === 'waiting_on_you')
  if (waiting) return { task: waiting, label: 'Review ready', tone: 'attention' }
  const live = reviews.find((t) => t.taskState === 'in_progress' || t.taskState === 'queued')
  if (live) return { task: live, label: 'Reviewing', tone: 'active' }
  const latest = reviews[0]!
  if (latest.taskState === 'failed') return { task: latest, label: 'Review failed', tone: 'danger' }
  return { task: latest, label: reviews.length > 1 ? `${reviews.length} reviews` : 'Reviewed', tone: 'muted' }
}

/**
 * The new view's goal panel (item-879fef): one row per real branch/PR — its name, and its PR on a
 * line under it. Read-only review tasks fold under their PR's row instead of appearing as separate
 * empty branches, and tasks with no branch changes and no PR are omitted. A row opens the branch
 * beside the goal chat; its ⋯ acts on the task without opening it.
 */
export function GoalBranchList({ tasks, workspaceId, goalId, prStatuses, open, otherGoals = [], onMove, onClosed }: {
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
}) {
  const branches = useMemo(() => groupGoalBranches(tasks), [tasks])
  // A dot on a branch whose terminal is running something, even while it is closed (item-7bc3d4).
  const busy = useBusyTerminals(useMemo(() => branches.map((row) => row.task), [branches]))

  return (
    <section aria-labelledby="goal-branches-heading" data-slot="goal-branches" className="flex min-w-0 flex-col gap-0.5">
      <h3 id="goal-branches-heading" className="sr-only">Branches</h3>
      {branches.length === 0 ? (
        <p data-slot="goal-branches-empty" className="px-3 py-1 text-meta text-muted-foreground">No branches yet. Tasks this goal starts show up here.</p>
      ) : null}
      {/* Every row, card or not, has the same insets; the gap keeps each card apart (item-4b5707). */}
      <ul className="flex min-w-0 flex-col gap-1.5">
        {branches.map((row) => {
          const { task } = row
          const key = `${task.projectId}/${task.runId}`
          const selected = open === key || row.allTasks.some((t) => `${t.projectId}/${t.runId}` === open)
          const status = task.prNumber ? prStatuses.get(goalPrKey(task)) : undefined
          const review = branchReviewSummary(row.reviews)
          // With no PR, the one urgent step is Create PR; its line shows only when it applies.
          const createPr = !task.prNumber && branchNeed(task, {}) !== undefined
          return (
            <li key={row.key} data-slot="goal-branch-row" data-selected={selected || undefined} className={cn('group/row relative rounded-lg hover:bg-muted/50', selected && 'bg-muted ring-1 ring-border hover:bg-muted')}>
              <Link
                to={goalTaskPath(workspaceId, goalId, task.projectId, task.runId)}
                aria-current={selected ? 'page' : undefined}
                data-slot="goal-branch-link"
                title={`${branchTitle(task)} · ${TASK_STATE_META[task.taskState].label}`}
                className={cn('flex min-h-11 min-w-0 items-center rounded-lg py-2.5 pr-11 pl-3 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', (task.prNumber || createPr) && 'min-h-0 pb-0')}
              >
                <span data-slot="goal-branch-name" className="min-w-0 flex-1 truncate text-label text-foreground">{branchTitle(task)}</span>
                {busy.has(key) ? (
                  <span data-slot="goal-branch-terminal-dot" title="A command is running in its terminal" className="ml-2 size-1.5 shrink-0 rounded-full bg-success">
                    <span className="sr-only">Terminal running</span>
                  </span>
                ) : null}
              </Link>
              {task.prNumber ? (
                // Its own line under the title, outside the row's link: the chip is a link to the PR.
                <div data-slot="goal-branch-pr" className="flex min-w-0 flex-wrap items-center gap-2 px-3 pt-2 pb-3">
                  <ReferenceChip
                    reference={{ kind: 'PR', number: task.prNumber, ...(task.prUrl ? { url: task.prUrl } : {}) }}
                    projectId={task.projectId}
                    taskTitle={task.prTitle ?? task.title}
                    {...(status ? { status } : {})}
                    compact
                    className="bg-background text-label"
                  />
                  <GoalBranchAction task={task} status={status} />
                  {review ? (
                    <Link
                      to={goalTaskPath(workspaceId, goalId, review.task.projectId, review.task.runId)}
                      data-slot="goal-branch-review"
                      title={`${review.task.title} · ${TASK_STATE_META[review.task.taskState].label}`}
                      className={cn(
                        'inline-flex items-center rounded px-1.5 py-0.5 text-meta outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50',
                        review.tone === 'attention' ? 'text-warning hover:text-warning'
                          : review.tone === 'danger' ? 'text-destructive hover:text-destructive'
                          : review.tone === 'active' ? 'text-foreground'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {review.label}
                    </Link>
                  ) : null}
                </div>
              ) : createPr ? (
                <div data-slot="goal-branch-pr" className="flex min-w-0 px-3 pt-2 pb-3">
                  <GoalBranchAction task={task} />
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
                />
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
