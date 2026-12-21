import { GitMergeIcon, GitPullRequestArrowIcon, WrenchIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { useGoalDetail } from '@/api/goals'
import { proposeManagerMerge } from '@/api/managers'
import { useReferenceStatus } from '@/components/reference-status'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { useAskAnswer } from '@/routes/task-thread/ask-answer'
import { fixChecksPrompt, resolveConflictsPrompt } from '@/routes/task-thread/run-actions'
import type { ApiRun, MergeProposalsMode, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { useBranchRun } from './goal-branch-menu'
import type { GoalTask } from './goal-data'

import { branchNeed, type BranchNeed } from '@open-mercato/cezar-api-client'

export { branchNeed, type BranchNeed }

/** What a branch WITH a PR can need: the button mounts only under its PR chip, so never Create PR. */
type PrNeed = Exclude<BranchNeed, 'create-pr'>

const NEED: Record<PrNeed, { label: string; icon: ReactNode }> = {
  'resolve-conflicts': { label: 'Resolve conflicts', icon: <GitMergeIcon aria-hidden="true" /> },
  'fix-checks': { label: 'Fix CI', icon: <WrenchIcon aria-hidden="true" /> },
}

/** A branch row's one primary action, sent to the task's own agent without opening the branch. */
export function GoalBranchAction({ task, status }: { task: GoalTask; status?: ReferenceStatus | undefined }) {
  const entry = useReferenceStatus('PR', task.prNumber, task.projectId)
  const need = branchNeed(task, { status: status ?? entry.status, conflicting: entry.conflicting })
  if (!need || need === 'create-pr') return null
  return <BranchActionButton task={task} need={need} />
}

function BranchActionButton({ task, need }: { task: GoalTask; need: PrNeed }) {
  const run = useBranchRun(task).data
  if (!run) return null
  return <SendButton run={run} task={task} need={need} />
}

function SendButton({ run, task, need }: { run: ApiRun; task: GoalTask; need: PrNeed }) {
  const agent = useAskAnswer(run, task.projectId, 'git_step')
  const { label, icon } = NEED[need]
  const blocked = !run.worktreePath ? 'This task has no worktree'
    : agent.blockedBy ? agent.reason ?? 'The agent cannot be reached'
    : undefined
  const prompt = need === 'resolve-conflicts' ? resolveConflictsPrompt(task.prNumber) : fixChecksPrompt(task.prNumber)
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-slot="goal-branch-action"
      data-need={need}
      disabled={Boolean(blocked) || agent.isPending || agent.providerPending}
      title={blocked}
      className="h-7 shrink-0 bg-background px-2 text-label"
      onClick={() => {
        void agent.send(prompt).then((failure) => {
          if (failure) toast(failure, { tone: 'danger' })
          else toast(`${label}: sent to the task.`)
        })
      }}
    >
      {icon}
      {label}
    </Button>
  )
}

const ENDED: ReadonlySet<ReferenceStatus> = new Set(['merged', 'closed', 'completed', 'not-planned'])

/** Propose merge shows for an open PR only (drafts too: the merge path decides), never where the goal's merges are off. */
export function canProposeMerge(status: ReferenceStatus | undefined, mergeProposals: MergeProposalsMode | undefined): boolean {
  return status !== undefined && !ENDED.has(status) && mergeProposals !== 'off'
}

/**
 * A branch row's Propose merge, beside its PR chip: files the PR's merge card under this goal through
 * `cez manager merge`'s route, where it docks by the reply box; the page never navigates. It never merges
 * and needs no signature or task computer; approving the card merges. A waiting card is reused (moved into
 * this goal), and Wait for checks still holds it back.
 */
export function GoalBranchProposeMerge({ task, status, workspaceId, goalId }: {
  task: GoalTask
  status?: ReferenceStatus | undefined
  workspaceId: string
  goalId: string
}) {
  const entry = useReferenceStatus('PR', task.prNumber, task.projectId)
  const goal = useGoalDetail(workspaceId, goalId).data?.goal
  const [sending, setSending] = useState(false)
  const number = task.prNumber
  // Hidden until the goal loads: its Merges setting decides whether the button may show at all.
  if (number === undefined || !goal || !canProposeMerge(status ?? entry.status ?? task.prStatus, goal.effectiveMergeProposals)) return null
  const propose = async () => {
    setSending(true)
    try {
      const result = await proposeManagerMerge(workspaceId, { projectId: task.projectId, number, goalId })
      if (result.waitingOnChecks) {
        toast(`Checks are still running on #${number}: its merge card comes once they finish.`)
        return
      }
      // Filed under this goal, the card docks by its reply box: the user stays where they clicked.
      toast(`Merge card for #${number} is waiting by this goal’s reply box.`)
    } catch (error) {
      toast(`Couldn’t propose merging #${number}: ${(error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, '')}.`, { tone: 'danger' })
    } finally {
      setSending(false)
    }
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-slot="goal-branch-propose-merge"
      disabled={sending}
      title="Adds a merge card to this goal"
      className="h-7 shrink-0 bg-background px-2 text-label"
      onClick={() => void propose()}
    >
      <GitPullRequestArrowIcon aria-hidden="true" />
      Propose merge
    </Button>
  )
}
