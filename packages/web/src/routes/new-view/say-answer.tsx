import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import type { ReactNode } from 'react'

import { useGoals } from '@/api/goals'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'

import { useMoveGoalTask } from './goal/goal-data'
import { goalTaskPath } from './paths'
import type { SayReceipt } from './say-send'
import { AnswerPrimary, GoalSwatch, WorkspaceHomeAnswer } from './workspace-home-answer'
import { WorkspaceHomeSuggestions } from './workspace-home-suggestions'
import { MAX_PREDICTIONS, useWorkspacePredictions } from './workspace-predictions'

/**
 * The V1 Stacked layout inside the ＋ composer (workspace-home/DECISIONS.md Round 2): a heading over
 * the input, the answer card after a send, predicted rows otherwise. Shared by the modal and the phone sheet.
 */

/** Visible heading over the input. One line, so a long name never pushes the input down. */
export function SayHeading({ workspaceName, className }: { workspaceName: string | undefined; className?: string }) {
  return (
    <p data-slot="say-heading" className={cn('m-0 truncate text-lead font-semibold text-foreground', className)}>
      {workspaceName ? `What should ${workspaceName} do next?` : 'What should happen next?'}
    </p>
  )
}

/** Predicted shortcuts for the destination workspace. Nothing at all while loading or empty. */
export function SaySuggestions({ workspace, exclude, onPrefill, onOpen, className }: {
  workspace: ManagerSummary | undefined
  exclude: readonly (string | undefined)[]
  onPrefill: (text: string) => void
  onOpen?: (() => void) | undefined
  className?: string
}) {
  const { predictions, loading } = useWorkspacePredictions(workspace, { exclude })
  if (loading || predictions.length === 0) return null
  return <WorkspaceHomeSuggestions predictions={predictions.slice(0, MAX_PREDICTIONS)} onPrefill={onPrefill} onOpen={onOpen} {...(className ? { className } : {})} />
}

/** The answer card after a send: request, headline, one line, Open, Move (a started task), Back to suggestions. */
export function SayAnswerCard({ receipt, onOpen, onMoved, onBack, children }: {
  receipt: SayReceipt
  onOpen?: (() => void) | undefined
  onMoved: (receipt: SayReceipt) => void
  onBack: () => void
  /** Extra lines under the explanation (the paused-workspace note). */
  children?: ReactNode
}) {
  const goals = useGoals(receipt.workspaceId).data?.goals ?? []
  const moveTask = useMoveGoalTask(receipt.workspaceId)
  const goal = receipt.goalId ? goals.find((entry) => entry.id === receipt.goalId) : undefined
  const task = receipt.task
  const targets = task && receipt.goalId ? goals.filter((entry) => entry.id !== receipt.goalId && entry.status !== 'done') : []
  const title = receipt.goalTitle
  const headline = title && receipt.headline.endsWith(title)
    ? <>{receipt.headline.slice(0, -title.length)}{goal?.color ? <GoalSwatch color={goal.color} className="mx-1 align-[-1px]" /> : null}{title}</>
    : receipt.headline
  const doMove = (targetId: string) => {
    const target = targets.find((entry) => entry.id === targetId)
    if (!task || !target) return
    moveTask.mutate({ targetGoalId: target.id, projectId: task.projectId, runId: task.runId }, {
      onSuccess: () => onMoved({
        ...receipt,
        headline: `Moved to ${target.title}`,
        goalTitle: target.title,
        goalId: target.id,
        text: 'The task now belongs to this goal.',
        to: goalTaskPath(receipt.workspaceId, target.id, task.projectId, task.runId),
      }),
      onError: (failure) => toast(failure instanceof Error ? failure.message : 'Could not move the task.', { tone: 'danger' }),
    })
  }
  return (
    <WorkspaceHomeAnswer slot="say-answer" request={receipt.request} headline={headline} onBack={onBack}>
      <p data-slot="say-answer-detail" className="m-0 text-ui text-muted-foreground wrap-anywhere">{receipt.text}</p>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <AnswerPrimary to={receipt.to} color={goal?.color ?? null} onClick={onOpen}>Open</AnswerPrimary>
        {targets.length > 0 ? (
          <Select value="" disabled={moveTask.isPending} onValueChange={doMove}>
            <SelectTrigger aria-label="Move to another goal" size="sm" className="w-auto"><SelectValue placeholder="Move" /></SelectTrigger>
            <SelectContent>
              {targets.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.title}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : null}
      </div>
    </WorkspaceHomeAnswer>
  )
}
