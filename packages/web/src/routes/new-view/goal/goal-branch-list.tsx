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
import { goalPrKey } from './goal-tasks'

/** A branch's one name in the new view: its task's title, else the git branch (item-879fef). */
export function branchTitle(task: { title?: string | undefined; branch?: string | undefined }): string {
  return task.title?.trim() || task.branch || ''
}

/**
 * The new view's goal panel (item-879fef): one row per task branch — its name, and its PR on a
 * line under it. A task with no branch (a read-only review) is not a branch, and an archived one
 * is put away, so neither is listed. A row opens the branch beside the goal chat; its ⋯ acts on
 * the task without opening it.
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
  const branches = useMemo(
    () => [...tasks].filter((task) => task.branch && !task.archived).sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt)),
    [tasks],
  )
  // A dot on a branch whose terminal is running something, even while it is closed (item-7bc3d4).
  const busy = useBusyTerminals(branches)

  return (
    <section aria-labelledby="goal-branches-heading" data-slot="goal-branches" className="flex min-w-0 flex-col gap-0.5">
      <h3 id="goal-branches-heading" className="sr-only">Branches</h3>
      {branches.length === 0 ? (
        <p data-slot="goal-branches-empty" className="px-3 py-1 text-meta text-muted-foreground">No branches yet. Tasks this goal starts show up here.</p>
      ) : null}
      {/* Every row, card or not, has the same insets; the gap keeps each card apart (item-4b5707). */}
      <ul className="flex min-w-0 flex-col gap-1.5">
        {branches.map((task) => {
          const key = `${task.projectId}/${task.runId}`
          const selected = open === key
          const status = task.prNumber ? prStatuses.get(goalPrKey(task)) : undefined
          // With no PR, the one urgent step is Create PR; its line shows only when it applies.
          const createPr = !task.prNumber && branchNeed(task, {}) !== undefined
          return (
            <li key={key} data-slot="goal-branch-row" data-selected={selected || undefined} className={cn('group/row relative rounded-lg hover:bg-muted/50', selected && 'bg-muted ring-1 ring-border hover:bg-muted')}>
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
