import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArchiveIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, EllipsisIcon, FolderInputIcon, GitMergeIcon, GitPullRequestCreateArrowIcon, GitPullRequestDraftIcon, MessageSquareIcon, RefreshCwIcon, SquareIcon, Trash2Icon } from 'lucide-react'
import { Fragment, useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'

import { archiveProjectRun, cancelProjectRun, getConfig, getRun } from '@/api/client'
import { goalQueryKeys, useGoalDetail } from '@/api/goals'
import { proposeManagerMerge } from '@/api/managers'
import { queryKeys } from '@/api/queries'
import { useReferenceStatus } from '@/components/reference-status'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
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
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { toast } from '@/components/ui/toaster'
import { isRunActive } from '@/lib/run-status'
import { cn } from '@/lib/utils'
import { useAskAnswer } from '@/routes/task-thread/ask-answer'
import { createPrPrompt, updateBranchPrompt } from '@/routes/task-thread/run-actions'
import { deleteRunsCleanup, deleteTaskRun } from '@/routes/task-thread/use-run-actions'
import type { ApiRun, MergeProposalsMode, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from '../new-view-shell'
import type { GoalTask } from './goal-data'

/** A branch row's run, read by its own project: the goal view has no project scope (item-879fef). */
const branchRunKey = (projectId: string, runId: string) => ['new-view', 'branch-run', projectId, runId] as const
const taskKey = (task: Pick<GoalTask, 'projectId' | 'runId'>) => `${task.projectId}/${task.runId}`

// ---- "Opening PR…" -----------------------------------------------------------------------------

/** Branches whose Create PR was sent and whose PR has not shown up yet: the row says "Opening PR…". */
const opening = new Map<string, number>()
const listeners = new Set<() => void>()
const OPENING_MS = 3 * 60_000
const notify = () => { for (const listener of listeners) listener() }

export function markOpeningPr(task: Pick<GoalTask, 'projectId' | 'runId'>, at = Date.now()): void {
  const key = taskKey(task)
  opening.set(key, at)
  notify()
  // Expire on a timer too: an idle goal renders nothing that would notice the deadline.
  setTimeout(() => {
    if (opening.get(key) !== at) return
    opening.delete(key)
    notify()
  }, Math.max(0, at + OPENING_MS - Date.now()) + 1)
}

/** A Create PR that never reached the agent: its row offers Create PR again at once. */
export function clearOpeningPr(task: Pick<GoalTask, 'projectId' | 'runId'>): void {
  if (opening.delete(taskKey(task))) notify()
}

/** Whether a Create PR is in flight for this branch; it ends with the PR or after a few minutes. */
export function useOpeningPr(task: Pick<GoalTask, 'projectId' | 'runId' | 'prNumber'>): boolean {
  const key = taskKey(task)
  const since = useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => opening.get(key))
  const hasPr = task.prNumber !== undefined
  const { projectId, runId } = task
  // The PR showed up: clear the mark outside render, so every row reading it hears (the timer ends a stale one).
  useEffect(() => {
    if (hasPr && since !== undefined) clearOpeningPr({ projectId, runId })
  }, [hasPr, since, projectId, runId])
  return since !== undefined && !hasPr && Date.now() - since <= OPENING_MS
}

// ---- the menu's model ----------------------------------------------------------------------------

export type BranchMenuCommand = 'create-pr' | 'create-draft-pr' | 'propose-merge' | 'update-branch' | 'copy-branch' | 'stop' | 'go-to-message' | 'move' | 'archive' | 'delete'

export interface BranchMenuEntry {
  command: BranchMenuCommand
  group: 'git' | 'task'
  label: string
  /** Why it is off, or what it will do (shown under the label). */
  detail?: string | undefined
  disabled: boolean
  destructive?: boolean
}

/**
 * What the ⋯ offers and when each is off (audit R7, prototype `menuHtml`): Create PR only without a
 * PR, off while working or with no commits; Update branch off once the PR ended or while working;
 * Stop only while working; Archive and Delete wait for a stop. Propose merge only for an open PR
 * (drafts included: the merge path decides), off when the goal's Merges are off.
 */
export function branchMenuEntries(task: GoalTask, ctx: {
  /** The task's agent cannot take a git step (no worktree, offline…), or its run is still loading. */
  gitBlocked?: string | undefined
  prStatus?: ReferenceStatus | undefined
  conflicting?: boolean | undefined
  openingPr?: boolean
  hasMessage: boolean
  canMove: boolean
  /** The goal's effective Merges setting. */
  mergeProposals?: MergeProposalsMode | undefined
  proposingMerge?: boolean
}): BranchMenuEntry[] {
  const live = isRunActive(task.status)
  const status = ctx.prStatus ?? task.prStatus
  const ended = status === 'merged' ? 'Merged' : status === 'closed' ? 'Closed' : undefined
  const entries: BranchMenuEntry[] = []
  if (task.prNumber === undefined) {
    const blocked = ctx.openingPr ? 'Opening PR…' : live ? 'Still working' : task.hasBranchChanges !== true ? 'No commits' : ctx.gitBlocked
    entries.push(
      { command: 'create-pr', group: 'git', label: 'Create PR', detail: blocked, disabled: Boolean(blocked) },
      { command: 'create-draft-pr', group: 'git', label: 'Create draft PR', detail: blocked, disabled: Boolean(blocked) },
    )
  }
  if (task.prNumber !== undefined && status !== undefined && isOpenPr(status)) {
    const off = ctx.mergeProposals === 'off' ? 'Merges are off for this goal' : ctx.proposingMerge ? 'Sending…' : undefined
    const detail = off ?? (ctx.mergeProposals === 'auto' ? 'Merges automatically' : undefined)
    entries.push({ command: 'propose-merge', group: 'git', label: 'Propose merge', detail, disabled: Boolean(off) })
  }
  const updateOff = ended ?? (live ? 'Still working' : ctx.gitBlocked)
  entries.push({ command: 'update-branch', group: 'git', label: 'Update branch', detail: updateOff ?? (ctx.conflicting ? 'Fixes conflicts' : undefined), disabled: Boolean(updateOff) })
  if (task.branch) entries.push({ command: 'copy-branch', group: 'git', label: 'Copy branch name', detail: task.branch, disabled: false })
  if (live) entries.push({ command: 'stop', group: 'task', label: 'Stop', detail: 'Its commits stay on the branch', disabled: false })
  entries.push({ command: 'go-to-message', group: 'task', label: 'Go to the message', detail: ctx.hasMessage ? undefined : 'Not started from a message', disabled: !ctx.hasMessage })
  if (ctx.canMove) entries.push({ command: 'move', group: 'task', label: 'Move to another goal', disabled: false })
  const stopFirst = live ? 'Stop it first' : undefined
  entries.push(
    { command: 'archive', group: 'task', label: 'Archive', detail: stopFirst, disabled: live },
    { command: 'delete', group: 'task', label: 'Delete…', detail: stopFirst, disabled: live, destructive: true },
  )
  return entries
}

const ENDED: ReadonlySet<ReferenceStatus> = new Set(['merged', 'closed', 'completed', 'not-planned'])
const isOpenPr = (status: ReferenceStatus) => !ENDED.has(status)

const ICON: Record<BranchMenuCommand, ComponentType<{ className?: string; 'aria-hidden'?: 'true' }>> = {
  'create-pr': GitPullRequestCreateArrowIcon,
  'create-draft-pr': GitPullRequestDraftIcon,
  'propose-merge': GitMergeIcon,
  'update-branch': RefreshCwIcon,
  'copy-branch': CopyIcon,
  stop: SquareIcon,
  'go-to-message': MessageSquareIcon,
  move: FolderInputIcon,
  archive: ArchiveIcon,
  delete: Trash2Icon,
}

// ---- the component -------------------------------------------------------------------------------

export interface BranchMenuProps {
  task: GoalTask
  workspaceId: string
  goalId: string
  /** The row is the branch open beside the chat: archiving or deleting it closes it. */
  open: boolean
  onClosed: () => void
  otherGoals: ReadonlyArray<{ id: string; title: string }>
  onMove: (task: GoalTask, targetGoalId: string) => void
  /** Scrolls the goal chat to the task's starting message and highlights it. */
  onGoToMessage?: ((messageId: string) => void) | undefined
}

export function useBranchRun(task: GoalTask) {
  return useQuery({
    queryKey: branchRunKey(task.projectId, task.runId),
    queryFn: ({ signal }) => getRun(task.runId, { signal }, task.projectId),
    staleTime: 5_000,
  })
}

/**
 * The new view's per-branch ⋯ (item-879fef, audit R7): git steps, Stop, Go to the message, Move,
 * Archive and Delete, acting on that row's task. A dropdown on desktop, a bottom sheet on a phone.
 * Every call names the task's project, so a row never borrows the page's project scope.
 */
export function GoalBranchMenu(props: BranchMenuProps) {
  const phone = useNewViewPhone()
  const [menuOpen, setMenuOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const label = `Actions for ${props.task.title || props.task.branch}`
  const button = (
    <Button
      ref={trigger}
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      data-slot="goal-branch-menu"
      className={cn('size-6 text-muted-foreground', !phone && 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100', props.open && 'opacity-100')}
      {...(phone ? { onClick: () => setMenuOpen(true), 'aria-haspopup': 'dialog' as const, 'aria-expanded': menuOpen } : {})}
    >
      <EllipsisIcon aria-hidden="true" />
    </Button>
  )
  const body = menuOpen ? <BranchMenuBody {...props} phone={phone} close={() => setMenuOpen(false)} onDelete={() => setDeleting(true)} /> : null
  return (
    <>
      {phone ? (
        <>
          {button}
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetContent side="bottom" showCloseButton={false} data-slot="goal-branch-menu-content" className="gap-0 rounded-t-2xl px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" onCloseAutoFocus={(event) => {
              event.preventDefault()
              trigger.current?.focus({ preventScroll: true })
            }}>
              <SheetTitle className="truncate px-3 pt-2 pb-1.5 text-meta font-semibold text-foreground">{props.task.title || props.task.branch}</SheetTitle>
              <SheetDescription className="sr-only">{label}</SheetDescription>
              {body}
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <IconTooltip label="Branch actions">
            <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
          </IconTooltip>
          <DropdownMenuContent align="end" data-slot="goal-branch-menu-content" className="w-72 max-w-[calc(100vw-2rem)]">
            {body}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {deleting ? <BranchDeleteDialog {...props} onDone={() => setDeleting(false)} /> : null}
    </>
  )
}

export type GitAgent = { blocked?: string | undefined; pending: boolean; send: (label: string, prompt: string, onFailed?: () => void) => void; baseBranch?: string | undefined }

function BranchMenuBody(props: BranchMenuProps & { phone: boolean; close: () => void; onDelete: () => void }) {
  const run = useBranchRun(props.task).data
  // The agent hook needs the run: until it arrives the git steps wait.
  return run ? <WithAgent run={run} {...props} /> : <BranchMenuItems {...props} git={{ blocked: 'Loading the task…', pending: false, send: () => {} }} />
}

function WithAgent({ run, ...props }: BranchMenuProps & { run: ApiRun; phone: boolean; close: () => void; onDelete: () => void }) {
  const agent = useAskAnswer(run, props.task.projectId, 'git_step')
  const blocked = !run.worktreePath ? 'This task has no worktree'
    : agent.blockedBy ? agent.reason ?? 'The agent cannot be reached'
    : agent.providerPending ? 'Checking agent providers…'
    : undefined
  const git: GitAgent = {
    blocked,
    pending: agent.isPending,
    baseBranch: run.baseBranch,
    send: (label, prompt, onFailed) => {
      void agent.send(prompt).then((failure) => {
        if (!failure) return toast(`${label}: sent to the task.`)
        onFailed?.()
        toast(failure, { tone: 'danger' })
      }, (error: unknown) => {
        onFailed?.()
        toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
      })
    },
  }
  return <BranchMenuItems {...props} git={git} />
}

/** The menu's entries with the agent supplied (exported for its design scenarios). */
export function BranchMenuItems({ task, workspaceId, goalId, open, onClosed, otherGoals, onMove, onGoToMessage, phone, close, onDelete, git }: BranchMenuProps & { phone: boolean; close: () => void; onDelete: () => void; git: GitAgent }) {
  const queryClient = useQueryClient()
  const pr = useReferenceStatus('PR', task.prNumber, task.projectId)
  const openingPr = useOpeningPr(task)
  const [moveOpen, setMoveOpen] = useState(false)
  const [proposing, setProposing] = useState(false)
  const goal = useGoalDetail(workspaceId, goalId).data?.goal
  const messageId = task.fromMessageIds?.at(-1)
  const entries = branchMenuEntries(task, {
    gitBlocked: git.blocked ?? (git.pending ? 'Sending…' : undefined),
    prStatus: pr.status,
    conflicting: pr.conflicting,
    openingPr,
    hasMessage: Boolean(messageId && onGoToMessage),
    canMove: otherGoals.length > 0,
    mergeProposals: goal?.effectiveMergeProposals,
    proposingMerge: proposing,
  })
  const refresh = () => Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(workspaceId, goalId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.runs.all }),
    queryClient.invalidateQueries({ queryKey: branchRunKey(task.projectId, task.runId) }),
  ])
  const archive = async (archived: boolean) => {
    try {
      await archiveProjectRun(task.projectId, task.runId, archived, 'sidebar')
      if (archived) {
        toast(`Archived “${task.title}”.`, { durationMs: 8_000, action: { label: 'Undo', onClick: () => void archive(false) } })
        if (open) onClosed()
      } else toast('Undone.')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    } finally {
      void refresh()
    }
  }
  const proposeMerge = async (number: number) => {
    setProposing(true)
    try {
      const result = await proposeManagerMerge(workspaceId, { projectId: task.projectId, number, goalId })
      const show = onGoToMessage ? { label: 'Show', onClick: () => onGoToMessage(result.actionId) } : undefined
      if (result.waitingOnChecks) toast(`Checks are still running on #${number}: its merge card comes once they finish.`)
      else if (result.autoMerge && result.autoMerge.outcome !== 'fallback') toast(`${result.autoMerge.result.replace(/[.\s]+$/, '')}.`)
      else if (result.autoMerge) toast(`Couldn’t merge #${number} automatically: ${result.autoMerge.result}. Its merge card waits in the chat.`, show ? { action: show } : undefined)
      else toast(`Merge card for #${number} is in the chat.`, show ? { action: show } : undefined)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    } finally {
      setProposing(false)
    }
  }
  const run = (command: BranchMenuCommand) => {
    switch (command) {
      case 'propose-merge':
        if (task.prNumber !== undefined) void proposeMerge(task.prNumber)
        return
      case 'create-pr':
      case 'create-draft-pr':
        markOpeningPr(task)
        git.send(command === 'create-pr' ? 'Create PR' : 'Create draft PR', createPrPrompt(command === 'create-draft-pr', git.baseBranch), () => clearOpeningPr(task))
        return
      case 'update-branch':
        git.send('Update branch', updateBranchPrompt(git.baseBranch))
        return
      case 'copy-branch':
        void copyBranch(task.branch ?? '')
        return
      case 'stop':
        void cancelProjectRun(task.projectId, task.runId).then(
          () => toast('Stopped. Its commits stay on the branch.'),
          (error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }),
        ).finally(() => void refresh())
        return
      case 'go-to-message':
        if (messageId) onGoToMessage?.(messageId)
        return
      case 'move':
        setMoveOpen(!moveOpen)
        return
      case 'archive':
        void archive(true)
        return
      case 'delete':
        onDelete()
    }
  }

  if (phone) {
    // The sheet lists the same entries; Move unfolds its goals in place.
    return (
      <div data-slot="goal-branch-menu-sheet" className="flex flex-col">
        {entries.map((entry, index) => {
          const Icon = ICON[entry.command]
          const groupStart = index === 0 || entries[index - 1]!.group !== entry.group
          return (
            <Fragment key={entry.command}>
              {groupStart ? <p className={cn('px-3 pt-2 pb-1 text-meta text-muted-foreground', index > 0 && 'mt-1 border-t border-border pt-3')}>{entry.group === 'git' ? 'Git' : 'Task'}</p> : null}
              <button
                type="button"
                data-command={entry.command}
                disabled={entry.disabled}
                aria-expanded={entry.command === 'move' ? moveOpen : undefined}
                onClick={() => {
                  if (entry.command !== 'move') close()
                  run(entry.command)
                }}
                className={cn(
                  'flex min-h-12 items-center gap-3 rounded-lg px-3 text-left text-body outline-none hover:bg-muted focus-visible:bg-muted disabled:opacity-50 [&_svg]:size-[18px] [&_svg]:shrink-0',
                  entry.destructive ? 'text-destructive' : 'text-foreground',
                )}
              >
                <Icon aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.command === 'move' ? (moveOpen ? <ChevronDownIcon aria-hidden="true" /> : <ChevronRightIcon aria-hidden="true" />)
                  : entry.detail ? <span className={cn('max-w-[45%] shrink-0 truncate text-meta text-muted-foreground', entry.command === 'copy-branch' && 'font-mono')}>{entry.detail}</span> : null}
              </button>
              {entry.command === 'move' && moveOpen ? otherGoals.map((other) => (
                <button key={other.id} type="button" data-slot={`goal-branch-move-${other.id}`} onClick={() => { close(); onMove(task, other.id) }} className="flex min-h-11 items-center rounded-lg pr-3 pl-12 text-left text-body text-foreground outline-none hover:bg-muted focus-visible:bg-muted">
                  <span className="truncate">{other.title}</span>
                </button>
              )) : null}
            </Fragment>
          )
        })}
        <button type="button" onClick={close} className="mt-1 flex min-h-12 items-center justify-center rounded-lg text-body font-medium text-muted-foreground outline-none hover:bg-muted focus-visible:bg-muted">
          Cancel
        </button>
      </div>
    )
  }

  return (
    <>
      {entries.map((entry, index) => {
        const Icon = ICON[entry.command]
        const groupStart = index === 0 || entries[index - 1]!.group !== entry.group
        const heading = groupStart ? (
          <>
            {index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-meta font-normal text-muted-foreground">{entry.group === 'git' ? 'Git' : 'Task'}</DropdownMenuLabel>
          </>
        ) : null
        if (entry.command === 'move') {
          return (
            <Fragment key={entry.command}>
              {heading}
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-command="move">
                  <Icon aria-hidden="true" />
                  {entry.label}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent aria-label="Move to another goal" className="max-w-[260px]">
                  {otherGoals.map((other) => (
                    <DropdownMenuItem key={other.id} data-slot={`goal-branch-move-${other.id}`} onSelect={() => onMove(task, other.id)}>
                      <span className="truncate">{other.title}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </Fragment>
          )
        }
        return (
          <Fragment key={entry.command}>
            {heading}
            <DropdownMenuItem
              data-command={entry.command}
              disabled={entry.disabled}
              variant={entry.destructive ? 'destructive' : 'default'}
              detail={entry.detail ? <span className={entry.command === 'copy-branch' ? 'font-mono' : undefined}>{entry.detail}</span> : undefined}
              onSelect={() => run(entry.command)}
            >
              <Icon aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            </DropdownMenuItem>
          </Fragment>
        )
      })}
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

/** Names the branch and says what stays: an open PR is GitHub's, not cezar's to delete. */
export function branchDeleteText(task: Pick<GoalTask, 'branch' | 'prNumber' | 'prStatus'>, status?: ReferenceStatus): string {
  const ended = (status ?? task.prStatus) === 'merged' || (status ?? task.prStatus) === 'closed'
  const pr = task.prNumber !== undefined && !ended ? ` PR #${task.prNumber} stays open on GitHub.` : ''
  return `Removes the task, its worktree and ${task.branch ? `the branch ${task.branch}` : 'its branch'}.${pr} This can’t be undone.`
}

/** Delete, by the row's project: the task page's cleanup path behind a confirm that names the branch. */
function BranchDeleteDialog({ task, workspaceId, goalId, open, onClosed, onDone }: BranchMenuProps & { onDone: () => void }) {
  const queryClient = useQueryClient()
  const runQuery = useBranchRun(task)
  const run = runQuery.data
  const pr = useReferenceStatus('PR', task.prNumber, task.projectId)
  const config = useQuery({ queryKey: ['new-view', 'branch-config', task.projectId], queryFn: ({ signal }) => getConfig({ signal }, task.projectId) })
  // Without the run there is nothing to delete: say so and let Delete… open again.
  // Not while a retry is in flight: the error state lingers until it settles.
  const failed = !run && runQuery.isError && !runQuery.isFetching
  useEffect(() => {
    if (!failed) return
    toast(runQuery.error instanceof Error ? `Could not load the task: ${runQuery.error.message}` : 'Could not load the task.', { tone: 'danger' })
    onDone()
  }, [failed]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!run) return null
  const lifecycle = deleteRunsCleanup(run, config.data?.worktreeLifecycle)
  return (
    <AlertDialog open onOpenChange={(next) => { if (!next) onDone() }}>
      <AlertDialogContent data-slot="goal-branch-delete">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Delete “{task.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {lifecycle ? 'Cleanup runs first; if it needs attention, the task and worktree are kept. ' : ''}
            {branchDeleteText(task, pr.status)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              onDone()
              void deleteTaskRun(run, task.projectId).then((result) => {
                toast(result.kind === 'lifecycle' ? 'Cleanup requested. The task is kept until cleanup completes.' : `Deleted “${task.title}”.`)
                if (open && result.kind === 'deleted') onClosed()
                void queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(workspaceId, goalId) })
                void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
              }, (error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
