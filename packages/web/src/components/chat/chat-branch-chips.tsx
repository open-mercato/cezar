import { EyeIcon, GitBranchIcon, GitMergeIcon } from 'lucide-react'
import { createContext, Fragment, useContext, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { ReferenceStatus } from '@open-mercato/cezar-api-client'

import { useReferenceStatus } from '@/components/reference-status'
import { cn } from '@/lib/utils'
import type { GoalTaskEntry as GoalTask } from '@/api/goals'
import { groupGoalBranches } from '@/routes/new-view/goal/goal-branch-list'
import { isReviewTask } from '@/routes/new-view/goal/goal-panel'
import { goalTaskPath } from '@/routes/new-view/paths'
import { cancelBranchPrefetch, usePrefetchBranch } from '@/routes/new-view/goal/prefetch-branch'
import { queueWaitShort } from '@/lib/queue-wait-label'

/** The one quiet chip under a chat message: branch chips and goal task updates (item-f3b833). */
export const CHAT_CHIP_CLASS = 'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-border bg-background px-2 text-label text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

/** One chip per entry; three or more collapse behind the first and a "+N" that expands. */
export function ChatChipRow<T>({ items, keyOf, render, slot, moreLabel, moreText, lessText, align = 'end', className }: {
  items: readonly T[]
  keyOf: (item: T) => string
  render: (item: T) => ReactNode
  slot: string
  moreLabel: (hidden: number) => string
  /** The expander's words; `+N` when absent. */
  moreText?: (hidden: number, rest: readonly T[]) => ReactNode
  /** Once expanded, a chip with these words folds the row again. */
  lessText?: string
  align?: 'start' | 'end'
  className?: string
}) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const shown = all || items.length <= 2 ? items : items.slice(0, 1)
  const hidden = items.length - shown.length
  return (
    <div data-slot={slot} className={cn('mt-1.5 flex min-w-0 flex-wrap gap-1', align === 'end' ? 'justify-end' : 'justify-start', className)}>
      {shown.map((item) => <Fragment key={keyOf(item)}>{render(item)}</Fragment>)}
      {hidden > 0 ? (
        <button
          type="button"
          data-slot={`${slot}-more`}
          aria-label={moreLabel(hidden)}
          onClick={() => setAll(true)}
          className="inline-flex h-6 items-center gap-1 rounded-full border border-border bg-background px-2 text-label text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground"
        >
          {moreText ? moreText(hidden, items.slice(shown.length)) : `+${hidden}`}
        </button>
      ) : null}
      {all && lessText && items.length > 2 ? (
        <button
          type="button"
          data-slot={`${slot}-less`}
          onClick={() => setAll(false)}
          className="inline-flex h-6 items-center rounded-full border border-border bg-background px-2 text-label text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {lessText}
        </button>
      ) : null}
    </div>
  )
}

/**
 * One branch a user message started (spec 2026-12-17-goal-checklist-removal, R1): the panel row's
 * branch, a review task (which has no branch of its own), a task with no commits yet, or a task
 * that has left the goal since.
 */
export interface BranchChip {
  key: string
  kind: 'branch' | 'review' | 'task' | 'archived' | 'moved'
  /** The task the chip names and opens: the panel row's own task for a branch. */
  task: GoalTask
  /** Exactly the panel row's link for a branch (`goalTaskPath`). */
  href: string
  /** Every task folded into the chip, `projectId/runId`: it is current while any of them is open. */
  taskKeys: readonly string[]
  /** Where a moved task lives now. */
  movedTo?: string | undefined
}

export interface BranchChipScope {
  workspaceId: string
  goalId: string
  /** The goal chat, for tasks no longer in the goal (their message comes from the replies' `startedTasks`). */
  messages?: readonly ChatMessageLike[] | undefined
  /** The workspace's other goals and their tasks: a moved task's chip names its new goal. */
  otherGoals?: ReadonlyArray<{ id: string; title: string; tasks: readonly GoalTask[] }> | undefined
}

type ChatMessageLike = { id: string; kind: string; startedTasks?: ReadonlyArray<{ projectId: string; runId: string }> | undefined }

const taskKey = (task: Pick<GoalTask, 'projectId' | 'runId'>) => `${task.projectId}/${task.runId}`

/** A review that changed nothing opens the review itself, as the row's "Review ready" link does. */
export const isReviewOnly = (task: GoalTask) => isReviewTask(task) && task.hasBranchChanges !== true

/**
 * Chat message id → its branch chips. A task belongs to the LAST message of the turn that started
 * it (`fromMessageIds`), so a burst of messages gets one row. A dispatched child folds into its
 * lead's branch, and tasks sharing a branch or PR make one chip, as in `groupGoalBranches`.
 */
export function branchChipIndex(tasks: readonly GoalTask[], scope: BranchChipScope): Map<string, BranchChip[]> {
  const rowOf = new Map<string, ReturnType<typeof groupGoalBranches>[number]>()
  for (const row of groupGoalBranches(tasks)) for (const task of row.allTasks) rowOf.set(taskKey(task), row)
  const index = new Map<string, BranchChip[]>()
  const add = (messageId: string, chip: BranchChip) => {
    const chips = index.get(messageId) ?? []
    if (!chips.some((entry) => entry.key === chip.key)) index.set(messageId, [...chips, chip])
  }
  const path = (task: GoalTask) => goalTaskPath(scope.workspaceId, scope.goalId, task.projectId, task.runId)
  const chipOf = (task: GoalTask): BranchChip => {
    const own = { key: taskKey(task), task, taskKeys: [taskKey(task)], href: path(task) }
    if (task.archived) return { ...own, kind: 'archived' }
    if (isReviewOnly(task)) return { ...own, kind: 'review' }
    const row = rowOf.get(taskKey(task))
    if (row) return { key: row.key, kind: 'branch', task: row.task, taskKeys: row.allTasks.map(taskKey), href: path(row.task) }
    return { ...own, kind: 'task' }
  }
  const byCreated = [...tasks].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
  for (const task of byCreated) {
    if (task.leadRunId) continue
    const messageId = task.fromMessageIds?.at(-1)
    if (messageId) add(messageId, chipOf(task))
  }
  // A task moved to another goal keeps its chip under the message here that started it.
  const userIds = new Set((scope.messages ?? []).filter((message) => message.kind === 'user').map((message) => message.id))
  for (const other of scope.otherGoals ?? []) {
    for (const task of other.tasks) {
      const messageId = task.fromMessageIds?.at(-1)
      if (!messageId || task.leadRunId || !userIds.has(messageId)) continue
      const key = taskKey(task)
      add(messageId, { key, kind: 'moved', task, taskKeys: [key], movedTo: other.title, href: goalTaskPath(scope.workspaceId, other.id, task.projectId, task.runId) })
    }
  }
  // A task that left the goal keeps its chip: the replies after the message still name it. A task
  // with no recorded message (an opening brief) chips under the reply that started it.
  const here = new Map(tasks.map((task) => [taskKey(task), task]))
  const placed = new Set(tasks.filter((task) => task.fromMessageIds?.length).map(taskKey))
  let lastUser: string | undefined
  for (const message of scope.messages ?? []) {
    // A burst of user messages answered by one reply: the reply's tasks go under its last message.
    if (message.kind === 'user') lastUser = message.id
    if (message.kind !== 'assistant') continue
    const anchor = lastUser ?? message.id
    for (const started of message.startedTasks ?? []) {
      const key = taskKey(started)
      const own = here.get(key)
      if (own) {
        if (!placed.has(key) && !own.leadRunId) add(anchor, chipOf(own))
        continue
      }
      const moved = scope.otherGoals?.find((goal) => goal.tasks.some((task) => taskKey(task) === key))
      const task = moved?.tasks.find((entry) => taskKey(entry) === key)
      if (!moved || !task) continue
      add(anchor, { key, kind: 'moved', task, taskKeys: [key], movedTo: moved.title, href: goalTaskPath(scope.workspaceId, moved.id, task.projectId, task.runId) })
    }
  }
  return index
}

export type ChipTone = 'working' | 'need' | 'fail' | 'merged' | 'ok' | 'muted'
export interface ChipState { word: string; tone: ChipTone; shimmer?: boolean }

const queuedChip = (task: BranchChip['task']): ChipState => ({ word: `Queued · ${queueWaitShort(task.queueWaitReason)}`, tone: 'muted', shimmer: true })

/** The one status word a chip shows: the task's state before commits, the branch's or PR's after. */
export function branchChipState(chip: Pick<BranchChip, 'kind' | 'task' | 'movedTo'>, pr: { status?: ReferenceStatus | undefined; conflicting?: boolean | undefined } = {}): ChipState {
  const { task } = chip
  if (chip.kind === 'moved') return { word: `Moved to ${chip.movedTo ?? 'another goal'}`, tone: 'muted' }
  if (chip.kind === 'archived') return { word: 'Archived', tone: 'muted' }
  if (chip.kind === 'review') {
    if (task.taskState === 'waiting_on_you') return { word: 'Review ready', tone: 'need' }
    if (task.taskState === 'queued') return queuedChip(task)
    if (task.taskState === 'in_progress') return { word: 'Reviewing…', tone: 'working', shimmer: true }
    if (task.taskState === 'failed') return { word: 'Review failed', tone: 'fail' }
    return { word: 'Reviewed', tone: 'muted' }
  }
  if (task.taskState === 'failed') return { word: 'Failed', tone: 'fail' }
  const status = pr.status ?? task.prStatus
  const hasCommits = task.hasBranchChanges === true || task.prNumber !== undefined
  if (!hasCommits) {
    if (task.taskState === 'queued') return queuedChip(task)
    if (task.taskState === 'in_progress') return { word: 'Working…', tone: 'working', shimmer: true }
    if (task.taskState === 'waiting_on_you') return { word: 'Needs you', tone: 'need' }
    if (task.taskState === 'cancelled') return { word: 'Stopped', tone: 'muted' }
    if (chip.kind === 'branch' && task.hasWorktree === true) return { word: 'Ready', tone: 'muted' }
    return { word: 'No changes', tone: 'muted' }
  }
  // Continued after its PR ended: the running work speaks, not the old PR. A wait the merge
  // overtook still reads Merged (the server settles it as done).
  const live = task.taskState === 'in_progress' || task.taskState === 'queued'
  if (status === 'merged' && !live) return { word: 'Merged', tone: 'merged' }
  if (status === 'closed' && !live) return { word: 'Closed', tone: 'muted' }
  if (pr.conflicting) return { word: 'Conflicts', tone: 'need' }
  if (task.taskState === 'waiting_on_you') return { word: 'Needs you', tone: 'need' }
  // A queued continuation on a branch with commits waits too: same words as the row and the footer.
  if (task.taskState === 'queued') return queuedChip(task)
  if (task.taskState === 'in_progress') return { word: 'Working', tone: 'working' }
  if (status === 'checks-failing') return { word: 'Checks failing', tone: 'fail' }
  if (status === 'draft') return { word: 'Draft PR', tone: 'muted' }
  if (task.prNumber !== undefined) return { word: 'Open', tone: 'ok' }
  return { word: 'Ready', tone: 'muted' }
}

/** The chip's main text: the branch name once it has commits or a settled live worktree, the task's title before (R8). */
export function branchChipLabel(chip: Pick<BranchChip, 'kind' | 'task'>): { text: string; mono: boolean } {
  const { task } = chip
  if (chip.kind === 'review') return { text: task.prNumber !== undefined ? `Review of #${task.prNumber}` : task.title, mono: false }
  const hasBranch = task.hasBranchChanges === true
    || task.prNumber !== undefined
    || (chip.kind === 'branch' && task.hasWorktree === true && task.taskState !== 'in_progress' && task.taskState !== 'queued')
  if (chip.kind !== 'moved' && hasBranch && task.branch) return { text: task.branch, mono: true }
  return { text: task.title || task.branch || task.runId.slice(0, 8), mono: false }
}

const TONE: Record<ChipTone, string> = {
  working: 'text-foreground',
  need: 'text-warning',
  fail: 'text-destructive',
  merged: 'text-violet',
  ok: 'text-success-strong',
  muted: 'text-muted-foreground',
}

const needsYou = (state: ChipState) => state.tone === 'need' || state.tone === 'fail'

/** The goal page's chips per user message, and the branch open beside the chat (`projectId/runId`). */
export interface BranchChipsValue { index: ReadonlyMap<string, readonly BranchChip[]>; open?: string | undefined }
export const BranchChipsContext = createContext<BranchChipsValue | null>(null)

function usePrState(task: GoalTask) {
  const entry = useReferenceStatus('PR', task.prNumber, task.projectId)
  return { status: entry.status ?? task.prStatus, conflicting: entry.conflicting }
}

/** The chip's hover names every PR the branch produced, the earlier ones with their state. */
export function chipPrs(task: Pick<GoalTask, 'prNumber' | 'prStatus' | 'earlierPrs'>): string[] {
  const prs = [...(task.prNumber !== undefined ? [{ number: task.prNumber, status: task.prStatus }] : []), ...(task.earlierPrs ?? [])]
  return prs.length > 1 ? prs.map((pr) => `#${pr.number}${pr.status ? ` ${pr.status}` : ''}`) : []
}

function BranchChipLink({ chip, open }: { chip: BranchChip; open: string | undefined }) {
  const state = branchChipState(chip, usePrState(chip.task))
  const label = branchChipLabel(chip)
  const current = open !== undefined && chip.taskKeys.includes(open)
  const prefetch = usePrefetchBranch()
  const warm = () => prefetch(chip.task)
  const Icon = chip.kind === 'review' ? EyeIcon : label.mono ? state.tone === 'merged' ? GitMergeIcon : GitBranchIcon : null
  return (
    <Link
      to={chip.href}
      data-slot="chat-branch-chip"
      onPointerEnter={warm}
      onFocus={warm}
      onPointerLeave={(event) => { if (!event.currentTarget.matches(':focus-visible')) cancelBranchPrefetch(chip.task.runId) }}
      onBlur={() => cancelBranchPrefetch(chip.task.runId)}
      data-kind={chip.kind}
      data-tone={state.tone}
      aria-current={current ? 'page' : undefined}
      title={[chip.task.title, chip.task.branch, ...chipPrs(chip.task)].filter(Boolean).join(' · ')}
      aria-label={`${label.text}: ${state.word}`}
      className={cn(CHAT_CHIP_CLASS, 'max-w-[340px]', current && 'border-muted-foreground bg-muted text-foreground')}
    >
      {Icon ? <Icon aria-hidden="true" className="size-3 shrink-0 opacity-75" /> : null}
      <span className={cn('min-w-0 truncate', label.mono && 'font-mono text-foreground')}>{label.text}</span>
      <span aria-hidden="true" className="shrink-0 opacity-50">·</span>
      <span className={cn('shrink-0 whitespace-nowrap', TONE[state.tone])}>
        <span className={state.shimmer ? 'shimmer working-shimmer' : undefined}>{state.word}</span>
      </span>
    </Link>
  )
}

function MoreText({ hidden, rest }: { hidden: number; rest: readonly BranchChip[] }) {
  // Without each chip's live PR read: the stored PR state and task state say enough for a count.
  const needs = rest.filter((chip) => needsYou(branchChipState(chip))).length
  return (
    <>
      +{hidden} branches
      {needs ? <span data-slot="chat-branch-chips-needs" className="text-warning">· {needs} need{needs === 1 ? 's' : ''} you</span> : null}
    </>
  )
}

/** The branches a goal-chat user message started, under the message (R1, chip variant A). */
export function ChatBranchChips({ messageId, align = 'end' }: { messageId: string; align?: 'start' | 'end' }) {
  const value = useContext(BranchChipsContext)
  const chips = value?.index.get(messageId)
  if (!chips?.length) return null
  return (
    <ChatChipRow
      items={chips}
      keyOf={(chip) => chip.key}
      render={(chip) => <BranchChipLink chip={chip} open={value?.open} />}
      slot="chat-branch-chips"
      moreLabel={(hidden) => `Show ${hidden} more branches`}
      moreText={(hidden, rest) => <MoreText hidden={hidden} rest={rest} />}
      lessText="Show less"
      align={align}
      className={align === 'end' ? '-mt-1 max-w-[80%] md:max-w-[75%]' : undefined}
    />
  )
}
