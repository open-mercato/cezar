import { useQueries } from '@tanstack/react-query'
import { GitBranchIcon } from 'lucide-react'
import { useMemo } from 'react'
import { Link } from 'react-router'

import { runReferenceQuery } from '@/api/new-view-runs'
import { ReferenceChip } from '@/components/reference-chip'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'
import { TaskStateDot } from '@/components/task-state-dot'
import { compactTokens } from '@/lib/format'
import { TASK_STATE_META } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { goalTaskPath } from '../paths'
import type { GoalTask } from './goal-data'
import { goalPrKey } from './goal-tasks'

/**
 * The new view's goal panel (item-879fef): one row per task branch — the status dot, the branch,
 * the diff size and the PR. A task with no branch (a read-only review) is not a branch, so it is
 * not listed. A row opens the branch's tools beside the goal chat.
 */
export function GoalBranchList({ tasks, workspaceId, goalId, prStatuses, open }: {
  tasks: readonly GoalTask[]
  workspaceId: string
  goalId: string
  prStatuses: ReadonlyMap<string, ReferenceStatus>
  /** The branch shown beside the chat, `projectId/runId`. */
  open?: string | undefined
}) {
  const branches = useMemo(
    () => [...tasks].filter((task) => task.branch).sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt)),
    [tasks],
  )
  // The index row carries `diffStat` (as the checklist rows read it).
  const rows = useQueries({
    queries: branches.map((task) => ({ ...runReferenceQuery(task.projectId, { runId: task.runId }), staleTime: 60_000 })),
    combine: (queries) => queries.flatMap((query) => query.data?.runs ?? []),
  })
  const diffOf = (task: GoalTask) => rows.find((run) => run.projectId === task.projectId && run.id === task.runId)?.diffStat

  return (
    <section aria-labelledby="goal-branches-heading" data-slot="goal-branches" className="flex min-w-0 flex-col gap-0.5">
      <h3 id="goal-branches-heading" className="sr-only">Branches</h3>
      {branches.length === 0 ? (
        <p data-slot="goal-branches-empty" className="px-2 py-1 text-meta text-muted-foreground">No branches yet. Tasks this goal starts show up here.</p>
      ) : null}
      <ul className="flex min-w-0 flex-col gap-0.5">
        {branches.map((task) => {
          const key = `${task.projectId}/${task.runId}`
          const selected = open === key
          const stat = diffOf(task)
          const changed = stat && (stat.adds || stat.dels)
          const status = task.prNumber ? prStatuses.get(goalPrKey(task)) : undefined
          return (
            <li key={key} data-slot="goal-branch-row" data-selected={selected || undefined} className={cn('group/row relative rounded-lg hover:bg-muted/50', selected && 'bg-muted ring-1 ring-border hover:bg-muted')}>
              <Link
                to={goalTaskPath(workspaceId, goalId, task.projectId, task.runId, 'changes')}
                aria-current={selected ? 'page' : undefined}
                data-slot="goal-branch-link"
                title={`${task.title} · ${TASK_STATE_META[task.taskState].label}`}
                className={cn('flex min-w-0 flex-col gap-1 rounded-lg px-2 py-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', task.prNumber && 'pr-20')}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <TaskStateDot state={task.taskState} />
                  <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                  <span data-slot="goal-branch-name" className="min-w-0 truncate font-mono text-label text-foreground">{task.branch}</span>
                </span>
                <span className="flex min-w-0 items-center gap-2 pl-[26px]">
                  <span className="min-w-0 flex-1 truncate text-meta text-muted-foreground">{task.title}</span>
                  {changed && stat ? (
                    <span data-slot="goal-branch-diff" title={`+${stat.adds} −${stat.dels} in ${stat.files} ${stat.files === 1 ? 'file' : 'files'}`} className="shrink-0 font-mono text-meta tabular-nums">
                      <span className="text-success">+{compactTokens(stat.adds)}</span>
                      {stat.dels ? <span className="text-danger"> −{compactTokens(stat.dels)}</span> : null}
                    </span>
                  ) : null}
                </span>
              </Link>
              {task.prNumber ? (
                // Outside the row's link: the chip is its own link to the PR.
                <span className="absolute top-1.5 right-2 z-10 flex">
                  <ReferenceChip
                    reference={{ kind: 'PR', number: task.prNumber, ...(task.prUrl ? { url: task.prUrl } : {}) }}
                    projectId={task.projectId}
                    taskTitle={task.prTitle ?? task.title}
                    {...(status ? { status } : {})}
                    compact
                    className="bg-background text-label"
                  />
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
