import { GitPullRequestCreateArrowIcon, GitMergeIcon, WrenchIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { useReferenceStatus } from '@/components/reference-status'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { isRunActive } from '@/lib/run-status'
import { useAskAnswer } from '@/routes/task-thread/ask-answer'
import { createPrPrompt, fixChecksPrompt, resolveConflictsPrompt } from '@/routes/task-thread/run-actions'
import type { ApiRun, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { useBranchRun } from './goal-branch-menu'
import type { GoalTask } from './goal-data'

export type BranchNeed = 'resolve-conflicts' | 'fix-checks' | 'create-pr'

const NEED: Record<BranchNeed, { label: string; icon: ReactNode }> = {
  'resolve-conflicts': { label: 'Resolve conflicts', icon: <GitMergeIcon aria-hidden="true" /> },
  'fix-checks': { label: 'Fix CI', icon: <WrenchIcon aria-hidden="true" /> },
  'create-pr': { label: 'Create PR', icon: <GitPullRequestCreateArrowIcon aria-hidden="true" /> },
}

/** The one thing a settled branch needs next, if any (item-5a5a86); a working task needs nothing. */
export function branchNeed(task: GoalTask, pr: { status?: ReferenceStatus | undefined; conflicting?: boolean | undefined }): BranchNeed | undefined {
  if (isRunActive(task.status) || task.landed || !task.branch) return undefined
  if (task.prNumber !== undefined) {
    const status = pr.status ?? task.prStatus
    if (status === 'merged' || status === 'closed') return undefined
    if (pr.conflicting === true) return 'resolve-conflicts'
    if (status === 'checks-failing') return 'fix-checks'
    return undefined
  }
  return task.status === 'review' || task.status === 'done' ? 'create-pr' : undefined
}

/** A branch row's one primary action, sent to the task's own agent without opening the branch. */
export function GoalBranchAction({ task, status }: { task: GoalTask; status?: ReferenceStatus | undefined }) {
  const entry = useReferenceStatus('PR', task.prNumber, task.projectId)
  const need = branchNeed(task, { status: status ?? entry.status, conflicting: entry.conflicting })
  if (!need) return null
  return <BranchActionButton task={task} need={need} />
}

function BranchActionButton({ task, need }: { task: GoalTask; need: BranchNeed }) {
  const run = useBranchRun(task).data
  if (!run) return null
  return <SendButton run={run} task={task} need={need} />
}

function SendButton({ run, task, need }: { run: ApiRun; task: GoalTask; need: BranchNeed }) {
  const agent = useAskAnswer(run, task.projectId, 'git_step')
  const { label, icon } = NEED[need]
  const blocked = !run.worktreePath ? 'This task has no worktree'
    : agent.blockedBy ? agent.reason ?? 'The agent cannot be reached'
    : undefined
  const prompt = need === 'resolve-conflicts' ? resolveConflictsPrompt(task.prNumber)
    : need === 'fix-checks' ? fixChecksPrompt(task.prNumber)
    : createPrPrompt(false, run.baseBranch)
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
