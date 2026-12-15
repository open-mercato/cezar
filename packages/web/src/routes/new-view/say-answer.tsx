import type { ManagerGoalProposalChoice, ManagerSummary, SayRouteResponse } from '@open-mercato/cezar-api-client'
import { useMemo, type ReactNode } from 'react'

import { useGoals } from '@/api/goals'
import { useManagerChat } from '@/api/managers'
import { cn } from '@/lib/utils'

import { outcomesOf } from './chat-outcome'
import { MoveLanded } from './move-landed'
import { goalPath, goalTaskPath } from './paths'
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

/**
 * A send to the workspace chat, followed live (item-a7bf0f): once a proposal is picked or the manager
 * files the work, the card says where it landed and Open goes there.
 */
export function useLandedReceipt(receipt: SayReceipt): SayReceipt {
  const follow = receipt.follow
  const { messages } = useManagerChat(follow?.workspaceId ?? receipt.workspaceId, follow !== undefined)
  return useMemo(() => {
    const message = follow ? messages.find((candidate) => candidate.id === follow.messageId) : undefined
    if (!follow || message?.kind !== 'user') return receipt
    const outcome = outcomesOf(message, messages)[0]
    if (outcome?.state === 'ask') return { ...receipt, text: 'It waits for your answer in the workspace chat: pick where it goes there.' }
    if (outcome?.state !== 'done' || !outcome.goalId) return receipt
    const workspaceId = outcome.workspaceId ?? follow.workspaceId
    // A task the decided card started (item-7fb3fc), else one the manager's turn landed: Move re-files it.
    const task = outcome.task ?? (message.landed?.goalId === outcome.goalId ? message.landed.task : undefined)
    return {
      ...receipt,
      headline: outcome.text,
      goalTitle: undefined,
      text: 'Filed from the workspace chat.',
      to: task ? goalTaskPath(workspaceId, outcome.goalId, task.projectId, task.runId) : goalPath(workspaceId, outcome.goalId),
      workspaceId,
      goalId: outcome.goalId,
      task,
    }
  }, [follow, messages, receipt])
}

/** The answer card after a send: request, headline, one line, Open, Move (a started task), Back to suggestions. */
export function SayAnswerCard({ receipt: sent, onOpen, onMoved, onBack, children }: {
  receipt: SayReceipt
  onOpen?: (() => void) | undefined
  onMoved: (receipt: SayReceipt) => void
  onBack: () => void
  /** Extra lines under the explanation (the paused-workspace note). */
  children?: ReactNode
}) {
  const receipt = useLandedReceipt(sent)
  const goals = useGoals(receipt.workspaceId).data?.goals ?? []
  const goal = receipt.goalId ? goals.find((entry) => entry.id === receipt.goalId) : undefined
  const task = receipt.task
  const title = receipt.goalTitle
  const headline = title && receipt.headline.endsWith(title)
    ? <>{receipt.headline.slice(0, -title.length)}{goal?.color ? <GoalSwatch color={goal.color} className="mx-1 align-[-1px]" /> : null}{title}</>
    : receipt.headline
  return (
    <WorkspaceHomeAnswer slot="say-answer" request={receipt.request} headline={headline} onBack={onBack}>
      <p data-slot="say-answer-detail" className="m-0 text-ui text-muted-foreground wrap-anywhere">{receipt.text}</p>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <AnswerPrimary to={receipt.to} color={goal?.color ?? null} onClick={onOpen}>Open</AnswerPrimary>
        {task && receipt.goalId ? (
          <MoveLanded
            workspaceId={receipt.workspaceId}
            currentGoalId={receipt.goalId}
            task={task}
            request={receipt.request}
            className="text-ui"
            onMoved={(moved) => onMoved({
              ...receipt,
              follow: undefined,
              headline: `Moved to ${moved.title}`,
              goalTitle: moved.title,
              goalId: moved.goalId,
              text: 'The task now belongs to this goal.',
              to: goalTaskPath(receipt.workspaceId, moved.goalId, task.projectId, task.runId),
            })}
          />
        ) : null}
      </div>
    </WorkspaceHomeAnswer>
  )
}

/**
 * Where it goes was truly unclear (item-7fb3fc): the modal asks here, in place, and sends the pick.
 * Never a card in a chat.
 */
export function SayAskChoices({ ask, disabled, onPick, className }: {
  ask: NonNullable<SayRouteResponse['ask']>
  disabled?: boolean
  onPick: (choice: ManagerGoalProposalChoice) => void
  className?: string
}) {
  return (
    <div data-slot="say-ask" role="group" aria-label={ask.question} className={cn('flex flex-col gap-2', className)}>
      <p className="m-0 text-ui font-medium text-foreground">{ask.question}</p>
      <div className="flex flex-wrap gap-1.5">
        {ask.choices.map((choice, index) => (
          <button
            key={choice.choice}
            type="button"
            disabled={disabled}
            onClick={() => onPick(choice.choice)}
            className={cn(
              'inline-flex min-h-8 max-w-full items-center rounded-[8px] border px-2.5 text-label font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50',
              index === 0 ? 'border-primary/55 bg-primary/10 text-foreground hover:bg-primary/15' : 'border-border bg-card-2 text-muted-foreground hover:border-primary/55 hover:text-foreground',
            )}
          >
            <span className="truncate">{choice.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}
