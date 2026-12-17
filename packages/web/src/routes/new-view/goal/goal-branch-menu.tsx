import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArchiveIcon, CopyIcon, EllipsisIcon, FolderInputIcon, GitPullRequestCreateArrowIcon, GitPullRequestDraftIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react'
import { useState } from 'react'

import { archiveProjectRun, getConfig, getRun } from '@/api/client'
import { goalQueryKeys } from '@/api/goals'
import { queryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { toast } from '@/components/ui/toaster'
import { isRunActive } from '@/lib/run-status'
import { cn } from '@/lib/utils'
import { useAskAnswer } from '@/routes/task-thread/ask-answer'
import { createPrPrompt, updateBranchPrompt } from '@/routes/task-thread/run-actions'
import { RunConfirmDialog } from '@/routes/task-thread/run-confirm-dialog'
import { deleteRunsCleanup, deleteTaskRun } from '@/routes/task-thread/use-run-actions'
import type { ApiRun } from '@open-mercato/cezar-api-client'

import type { GoalTask } from './goal-data'

/** A branch row's run, read by its own project: the goal view has no project scope (item-879fef). */
const branchRunKey = (projectId: string, runId: string) => ['new-view', 'branch-run', projectId, runId] as const

export interface BranchMenuProps {
  task: GoalTask
  workspaceId: string
  goalId: string
  /** The row is the branch open beside the chat: archiving or deleting it closes it. */
  open: boolean
  onClosed: () => void
  otherGoals: ReadonlyArray<{ id: string; title: string }>
  onMove: (task: GoalTask, targetGoalId: string) => void
}

/**
 * The new view's per-branch ⋯ (item-879fef): git steps, Archive, Delete and Move to another goal,
 * acting on that row's task. Every call names the task's project, so a row never borrows the
 * page's project scope, which the open branch holds.
 */
export function GoalBranchMenu(props: BranchMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <IconTooltip label="Branch actions">
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${props.task.title || props.task.branch}`}
              data-slot="goal-branch-menu"
              className={cn('size-6 text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100', props.open && 'opacity-100')}
            >
              <EllipsisIcon aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
        </IconTooltip>
        <DropdownMenuContent align="end" data-slot="goal-branch-menu-content" className="w-72 max-w-[calc(100vw-2rem)]">
          {menuOpen ? <BranchMenuItems {...props} onDelete={() => setDeleting(true)} /> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {deleting ? <BranchDeleteDialog {...props} onDone={() => setDeleting(false)} /> : null}
    </>
  )
}

export function useBranchRun(task: GoalTask) {
  return useQuery({
    queryKey: branchRunKey(task.projectId, task.runId),
    queryFn: ({ signal }) => getRun(task.runId, { signal }, task.projectId),
    staleTime: 5_000,
  })
}

function BranchMenuItems({ task, workspaceId, goalId, open, onClosed, otherGoals, onMove, onDelete }: BranchMenuProps & { onDelete: () => void }) {
  const queryClient = useQueryClient()
  const run = useBranchRun(task).data
  const live = isRunActive(task.status) ? 'Stop the task first' : undefined
  const [archiving, setArchiving] = useState(false)
  const archive = async () => {
    setArchiving(true)
    try {
      await archiveProjectRun(task.projectId, task.runId, true, 'sidebar')
      toast(`Archived “${task.title}”.`)
      if (open) onClosed()
      void queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(workspaceId, goalId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    } finally {
      setArchiving(false)
    }
  }
  return (
    <>
      <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">Git</DropdownMenuLabel>
      {run ? <GitItems run={run} task={task} /> : (
        <DropdownMenuItem disabled detail="Loading the task…">
          <GitPullRequestCreateArrowIcon aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">Create PR</span>
        </DropdownMenuItem>
      )}
      {task.branch ? (
        <DropdownMenuItem data-command="copy-branch" onSelect={() => void copyBranch(task.branch ?? '')}>
          <CopyIcon aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">Copy branch name</span>
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">Task</DropdownMenuLabel>
      <DropdownMenuItem data-command="archive" disabled={Boolean(live) || archiving} detail={live} onSelect={() => void archive()}>
        <ArchiveIcon aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Archive</span>
      </DropdownMenuItem>
      <DropdownMenuItem data-command="delete" variant="destructive" disabled={Boolean(live)} detail={live} onSelect={onDelete}>
        <Trash2Icon aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Delete…</span>
      </DropdownMenuItem>
      {otherGoals.length > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger data-command="move">
              <FolderInputIcon aria-hidden="true" />
              Move to another goal
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent aria-label="Move to another goal" className="max-w-[260px]">
              {otherGoals.map((other) => (
                <DropdownMenuItem key={other.id} data-slot={`goal-branch-move-${other.id}`} onSelect={() => onMove(task, other.id)}>
                  <span className="truncate">{other.title}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </>
      ) : null}
    </>
  )
}

async function copyBranch(branch: string) {
  try {
    await navigator.clipboard.writeText(branch)
    toast(`Copied ${branch}.`)
  } catch {
    toast('Could not copy the branch name.', { tone: 'danger' })
  }
}

/** The task's own agent takes each git step, as the strip's git button sends it (`run-git-step`). */
function GitItems({ run, task }: { run: ApiRun; task: GoalTask }) {
  const agent = useAskAnswer(run, task.projectId, 'git_step')
  const blocked = !run.worktreePath ? 'This task has no worktree'
    : agent.blockedBy ? agent.reason ?? 'The agent cannot be reached'
    : agent.providerPending ? 'Checking agent providers…'
    : undefined
  const prOpen = task.prNumber !== undefined && task.prStatus !== 'merged' && task.prStatus !== 'closed'
  const send = (label: string, prompt: string) => {
    void agent.send(prompt).then((failure) => {
      if (failure) toast(failure, { tone: 'danger' })
      else toast(`${label}: sent to the task.`)
    })
  }
  const createBlocked = blocked ?? (prOpen ? `PR #${task.prNumber} is open` : undefined)
  return (
    <>
      <DropdownMenuItem data-command="git:create-pr" disabled={Boolean(createBlocked) || agent.isPending} detail={createBlocked} onSelect={() => send('Create PR', createPrPrompt(false, run.baseBranch))}>
        <GitPullRequestCreateArrowIcon aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Create PR</span>
      </DropdownMenuItem>
      <DropdownMenuItem data-command="git:create-draft-pr" disabled={Boolean(createBlocked) || agent.isPending} detail={createBlocked} onSelect={() => send('Create draft PR', createPrPrompt(true, run.baseBranch))}>
        <GitPullRequestDraftIcon aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Create draft PR</span>
      </DropdownMenuItem>
      <DropdownMenuItem data-command="git:update-branch" disabled={Boolean(blocked) || agent.isPending} detail={blocked} onSelect={() => send('Update branch', updateBranchPrompt(run.baseBranch))}>
        <RefreshCwIcon aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">Update branch</span>
      </DropdownMenuItem>
    </>
  )
}

/** The task page's own delete confirmation and cleanup path, by the row's project. */
function BranchDeleteDialog({ task, workspaceId, goalId, open, onClosed, onDone }: BranchMenuProps & { onDone: () => void }) {
  const queryClient = useQueryClient()
  const run = useBranchRun(task).data
  const config = useQuery({ queryKey: ['new-view', 'branch-config', task.projectId], queryFn: ({ signal }) => getConfig({ signal }, task.projectId) })
  if (!run) return null
  return (
    <RunConfirmDialog
      run={run}
      confirming="delete"
      lifecycleDelete={deleteRunsCleanup(run, config.data?.worktreeLifecycle)}
      onOpenChange={(next) => { if (!next) onDone() }}
      onConfirm={() => {
        onDone()
        void deleteTaskRun(run, task.projectId).then((result) => {
          toast(result.kind === 'lifecycle' ? 'Cleanup requested. The task is kept until cleanup completes.' : `Deleted “${task.title}”.`)
          if (open && result.kind === 'deleted') onClosed()
          void queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(workspaceId, goalId) })
          void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
        }, (error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
      }}
    />
  )
}
